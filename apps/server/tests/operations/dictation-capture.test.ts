import { existsSync, readFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { decodeDevlogRecord } from '@deepflywheel/devlog';
import type { LlmRuntime } from '@deepflywheel/llm';
import type { VocabularyTerm } from '@pressay/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Capture the production hard no-read running mode signal; this document defaults to the development machine mode, with explicit switching for individual test cases.
process.env['NODE_ENV'] = 'development';

import { resetServerEnvForTests } from '../../src/config/env.js';
import {
  captureDictationExchange,
  isDictationCaptureEnabled,
  resolveDictationCaptureDir,
} from '../../src/platform/capture.js';
import { formatDraftRevision } from '../../src/modules/speech-runs/draft-engine.js';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';

let temporaryDirectory: string | null = null;

function makeTemporaryDirectory(): string {
  temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-capture-'));
  return temporaryDirectory;
}

function runtime(outputs: readonly string[]): LlmRuntime {
  let index = 0;
  return createFakeLlmRuntime({
    respond: () => ({
      text: outputs[index++] ?? '[]',
      usage: { inputTokens: 100, outputTokens: 12 },
    }),
  });
}

const common = {
  baseRevision: 3,
  rawHistory: '嗯我们周三发布',
  formattedSnapshot: '我们周三发布。',
  newRaw: '不对改成周四',
  outputLanguage: 'auto',
  vocabulary: [] as VocabularyTerm[],
  operationId: 'run-test-capture',
};

afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = null;
});

describe('开发机本机正文捕获（capture）', () => {
  it('未设 PRESSAY_CAPTURE 时完全关闭，零文件产生', () => {
    const dir = makeTemporaryDirectory();
    vi.stubEnv('PRESSAY_CAPTURE_DIR', path.join(dir, 'captures'));

    expect(isDictationCaptureEnabled()).toBe(false);
    captureDictationExchange({ event: 'draft.model_call', base: '不应出现的正文' });

    expect(existsSync(path.join(dir, 'captures'))).toBe(false);
  });

  it('开启后逐行记录完整正文，目录 0700、文件 0600', () => {
    const dir = makeTemporaryDirectory();
    const captureDir = path.join(dir, 'captures');
    vi.stubEnv('PRESSAY_CAPTURE', '1');
    vi.stubEnv('PRESSAY_CAPTURE_DIR', captureDir);
    captureDictationExchange({
      event: 'draft.model_call',
      base: '我们周三发布。',
      completion: '["replace","周三","周四"]',
    });
    const file = path.join(captureDir, 'dictation.ndjson');
    const line = JSON.parse(readFileSync(file, 'utf8').trim()) as Record<string, unknown>;

    expect(line.base).toBe('我们周三发布。');
    expect(typeof line.ts).toBe('string');
    expect(statSync(captureDir).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('生产硬否决：NODE_ENV=production 时即使 PRESSAY_CAPTURE=1 也完全关闭', () => {
    const dir = makeTemporaryDirectory();
    const captureDir = path.join(dir, 'captures');
    vi.stubEnv('PRESSAY_CAPTURE', '1');
    vi.stubEnv('PRESSAY_CAPTURE_DIR', captureDir);
    vi.stubEnv('NODE_ENV', 'production');
    resetServerEnvForTests();

    expect(isDictationCaptureEnabled()).toBe(false);
    captureDictationExchange({ event: 'draft.model_call', base: '不应出现的正文' });

    expect(existsSync(captureDir)).toBe(false);
  });

  it('信号冲突即否决：development 下带 staging 信号同样不 capture', () => {
    const dir = makeTemporaryDirectory();
    const captureDir = path.join(dir, 'captures');
    vi.stubEnv('PRESSAY_CAPTURE', '1');
    vi.stubEnv('PRESSAY_CAPTURE_DIR', captureDir);
    vi.stubEnv('DF_ENVIRONMENT', 'staging');
    resetServerEnvForTests();

    expect(isDictationCaptureEnabled()).toBe(false);
    captureDictationExchange({ event: 'draft.model_call', base: '不应出现的正文' });

    expect(existsSync(captureDir)).toBe(false);
  });

  it('capture 记录不是 DiagnosticsRecord：strict decoder 整条拒绝', () => {
    const dir = makeTemporaryDirectory();
    const captureDir = path.join(dir, 'captures');
    vi.stubEnv('PRESSAY_CAPTURE', '1');
    vi.stubEnv('PRESSAY_CAPTURE_DIR', captureDir);
    captureDictationExchange({ event: 'draft.model_call', base: '正文' });
    const line = readFileSync(path.join(captureDir, 'dictation.ndjson'), 'utf8').trim();

    expect(decodeDevlogRecord(JSON.parse(line) as unknown).ok).toBe(false);
  });

  it('默认目录是 devlogs 的同级 captures，绝不落 DEV_LOG_DIR 内', () => {
    vi.stubEnv('DEV_LOG_DIR', undefined);
    vi.stubEnv('PRESSAY_CAPTURE_DIR', undefined);
    const resolved = resolveDictationCaptureDir();

    expect(resolved).toBe(path.resolve(import.meta.dirname, '../../../../artifacts/captures'));
    expect(resolved.includes('devlogs')).toBe(false);
  });

  it('沿用入口显式传入的 Devlog 目录，不反查仓库布局', () => {
    const dir = makeTemporaryDirectory();
    vi.stubEnv('DEV_LOG_DIR', path.join(dir, 'devlogs'));

    expect(resolveDictationCaptureDir()).toBe(path.join(dir, 'captures'));
  });

  it('revision 全链路：每次模型调用记 base/raw/prompt/completion 与结果，可复现拒绝与修复', async () => {
    const dir = makeTemporaryDirectory();
    const captureDir = path.join(dir, 'captures');
    vi.stubEnv('PRESSAY_CAPTURE', '1');
    vi.stubEnv('PRESSAY_CAPTURE_DIR', captureDir);
    const result = await formatDraftRevision(
      common,
      runtime(['["replace","不存在","周四"]', '["replace","周三","周四"]']),
    );

    expect(result.formattedText).toBe('我们周四发布。');

    const lines = readFileSync(path.join(captureDir, 'dictation.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((entry) => JSON.parse(entry) as Record<string, unknown>);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      event: 'draft.model_call',
      tier: 'full',
      operation_id: 'run-test-capture',
      base_revision: 3,
      attempt: 1,
      outcome: 'rejected',
      rejection: 'missing_target',
      base: '我们周三发布。',
      raw_history: '嗯我们周三发布',
      new_raw: '不对改成周四',
      completion: '["replace","不存在","周四"]',
    });
    expect(lines[1]).toMatchObject({
      attempt: 2,
      outcome: 'applied',
      applied_text: '我们周四发布。',
      patch: [['replace', '周三', '周四']],
    });
    expect(Array.isArray(lines[1]!.prompt)).toBe(true);
  });
});
