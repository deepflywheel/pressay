import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { decodeDevlogRecord } from '@deepflywheel/devlog';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createDesktopDevlog,
  desktopDevlogEnvironment,
} from '../../src/main/diagnostics/logger.js';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Pressay Desktop Devlog', () => {
  it('开发环境写 canonical NDJSON，且自由文本不会落盘', async () => {
    const directory = temporaryDirectory();
    const logger = createDesktopDevlog({
      NODE_ENV: 'development',
      DEV_LOG_ENABLED: '1',
      DEV_LOG_LEVEL: 'debug',
      DEV_LOG_DIR: directory,
    });

    logger.log('native-helper', 'secret@example.com /Users/alice/private.txt');
    logger.event('info', {
      eventName: 'voice.run.completed',
      operationId: 'run-1',
      durationMs: 120,
      attrs: {
        'voice.outcome': 'succeeded',
        'voice.product_mode': 'translation',
        'voice.command_delivery_kind': 'insert',
        transcript: '不得记录的正文',
      },
    });
    await logger.flush();

    const contents = readFileSync(path.join(directory, 'desktop.ndjson'), 'utf8');

    expect(contents).not.toContain('secret@example.com');
    expect(contents).not.toContain('/Users/alice');
    expect(contents).not.toContain('不得记录的正文');
    expect(contents).toContain('"voice.product_mode":"translation"');
    expect(contents).toContain('"voice.command_delivery_kind":"insert"');
    const records = contents
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);

    expect(records.every((record) => decodeDevlogRecord(record).ok)).toBe(true);
    expect(records.map((record) => (record as Record<string, unknown>)['event.name'])).toEqual([
      'desktop.native-helper.observed',
      'voice.run.completed',
    ]);
  });

  it('生产 Profile 默认关闭，不看 NODE_ENV（打包后的 Electron 不设它）', async () => {
    expect(desktopDevlogEnvironment({}, 'production')).toEqual({ DEV_LOG_ENABLED: '0' });
    expect(desktopDevlogEnvironment({ DEV_LOG_ENABLED: '1' }, 'production')).toEqual({
      DEV_LOG_ENABLED: '1',
    });
    expect(desktopDevlogEnvironment({ NODE_ENV: 'development' }, 'development')).toEqual({
      NODE_ENV: 'development',
    });

    const directory = temporaryDirectory();
    const logger = createDesktopDevlog(
      desktopDevlogEnvironment({ DEV_LOG_DIR: directory }, 'production'),
    );
    logger.start();
    await logger.flush();

    expect(() => readFileSync(path.join(directory, 'desktop.ndjson'))).toThrow();
  });

  it('生产环境默认关闭且不创建文件', async () => {
    const directory = temporaryDirectory();
    const logger = createDesktopDevlog({ NODE_ENV: 'production', DEV_LOG_DIR: directory });
    logger.start();
    await logger.flush();

    expect(() => readFileSync(path.join(directory, 'desktop.ndjson'))).toThrow();
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-devlog-'));
  temporaryDirectories.push(directory);
  return directory;
}
