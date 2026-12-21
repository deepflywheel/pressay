import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { runTerminalBody } from '../../harmony/entry/src/main/ets/ime/RunEvents';
import type { z } from 'zod';

import { hasContractDocuments } from '../../../../packages/contracts/testing/documentation.mjs';

import * as contracts from '@pressay/contracts';
import {
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
  SPEECH_RUN_CHANNEL_ROUTE,
  deepStrict,
} from '@pressay/contracts';

import {
  loadDocumentedSurface,
  PRESSAY_IMPL_ROOT,
  sorted,
} from '../../../../packages/contracts/testing/client-projection.js';

/**
 * Record sample reconciliation (the contract verification rules "Projection Registration", "Change Verification").
 *
 * Android IME (Kotlin) and iOS keyboard extensions (Swift) cannot reference `@pressay/contracts`.
 * The production serializer and native testing read the same batch of JSON golden data; Android JVM and iOS XCTest
 * The real constructor will be executed, and the bidirectional collection equality will be checked. The output is then verified against the strict schema of the contract package.
 *
 * Sample Form:
 * - HTTP:`{ client, endpoint: "METHOD /v1/...", body }`, `body: null` indicates no sending of request body.
 * - WS：`{ client, channel: "/ws/speech/runs/:runId", direction: "upstream", message }`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(HERE, '../../../../packages/contracts/fixtures/recorded-samples');
const API_PREFIX = '/api';

interface HttpSample {
  readonly client: string;
  readonly endpoint: string;
  readonly body: unknown;
  readonly recordedFrom: string;
}

interface ChannelSample {
  readonly client: string;
  readonly channel: string;
  readonly direction: 'upstream' | 'downstream';
  readonly message: unknown;
  readonly recordedFrom: string;
}

type Sample = HttpSample | ChannelSample;

interface Fixture {
  /** Relative to the root path of fixtures, used to locate in the failure message. */
  readonly file: string;
  readonly sample: Sample;
}

function loadFixtures(): Fixture[] {
  const fixtures: Fixture[] = [];
  for (const client of readdirSync(FIXTURES_DIR).sort()) {
    for (const file of readdirSync(join(FIXTURES_DIR, client)).sort()) {
      if (!file.endsWith('.json')) continue;
      const sample = JSON.parse(readFileSync(join(FIXTURES_DIR, client, file), 'utf8')) as Sample;
      fixtures.push({ file: `${client}/${file}`, sample });
    }
  }
  return fixtures;
}

const isChannelSample = (sample: Sample): sample is ChannelSample => 'channel' in sample;

function recordedSourceExcerpt(sample: Sample): string {
  const match = /^(.*):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/u.exec(sample.recordedFrom);
  if (!match) throw new Error(`recordedFrom 形态错误：${sample.recordedFrom}`);
  const relativePath = match[1] as string;
  const absolute = resolve(PRESSAY_IMPL_ROOT, relativePath);
  const nativeRoots = [
    resolve(PRESSAY_IMPL_ROOT, 'apps/mobile/android'),
    resolve(PRESSAY_IMPL_ROOT, 'apps/mobile/ios'),
    resolve(PRESSAY_IMPL_ROOT, 'apps/mobile/harmony'),
  ];
  if (!nativeRoots.some((root) => absolute.startsWith(`${root}${sep}`))) {
    throw new Error(`recordedFrom 必须指向 mobile 原生源码：${relativePath}`);
  }
  const lines = readFileSync(absolute, 'utf8').split(/\r?\n/u);
  return (match[2] as string)
    .split(',')
    .map((range) => {
      const [startText, endText = startText] = range.split('-') as [string, string?];
      const start = Number(startText);
      const end = Number(endText);
      if (start < 1 || end < start || end > lines.length) {
        throw new Error(
          `recordedFrom 行范围越界：${sample.recordedFrom}（文件共 ${lines.length} 行）`,
        );
      }
      return lines.slice(start - 1, end).join('\n');
    })
    .join('\n');
}

/* Contract Package Side Parsing */

type EndpointContract = { meta: contracts.EndpointMeta; request: z.ZodTypeAny };

/** `METHOD /v1/...` → Contract Object; Only recognized with exports containing `meta` and `request`. */
function contractEndpoints(): Map<string, EndpointContract> {
  const map = new Map<string, EndpointContract>();
  for (const value of Object.values(contracts)) {
    if (!value || typeof value !== 'object') continue;
    const candidate = value as Partial<EndpointContract>;
    const meta = candidate.meta;
    if (!meta || typeof meta.method !== 'string' || typeof meta.path !== 'string') continue;
    if (!candidate.request) continue;
    map.set(`${meta.method} ${meta.path}`, candidate as EndpointContract);
  }
  return map;
}

/** The contract package path does not contain the `/api` prefix; the document anchors should use the full path used in implementation. */
const documentedKey = (endpoint: string): string => {
  const [method, path] = endpoint.split(' ') as [string, string];
  return `${method} ${path.startsWith('/v1') ? `${API_PREFIX}${path}` : path}`;
};

function formatIssues(issues: z.ZodIssue[]): string {
  return issues
    .map(
      (issue) =>
        `  - ${issue.path.length > 0 ? issue.path.join('.') : '<root>'}: ${issue.message} (${issue.code})`,
    )
    .join('\n');
}

/* ------------------------------- Native Code Processing Downstream Types ------------------------------- */

interface NativeFinding {
  readonly file: string;
  readonly line: number;
  readonly value: string;
}

/** WS downstream types processed in Kotlin `when (message.optString("type")) { "ready" -> … }`. */
function androidHandledWsTypes(): NativeFinding[] {
  const file =
    'apps/mobile/android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt';
  const lines = readFileSync(join(PRESSAY_IMPL_ROOT, file), 'utf8').split(/\r?\n/u);
  const findings: NativeFinding[] = [];
  let inside = false;
  let depth = 0;
  lines.forEach((text, index) => {
    if (!inside) {
      if (/when \(message\.optString\("type"\)\)/u.test(text)) {
        inside = true;
        depth = 0;
      } else {
        return;
      }
    }
    for (const character of text) {
      if (character === '{') depth += 1;
      if (character === '}') depth -= 1;
    }
    const match = /^\s*"([a-z_]+)"\s*->/u.exec(text);
    if (match) findings.push({ file, line: index + 1, value: match[1] as string });
    if (depth <= 0 && index > 0 && inside && text.includes('}')) inside = false;
  });
  return findings;
}

/** Swift SSE distributes the types of events handled within `switch type { case "delta": … }`. */
const formatNative = (finding: NativeFinding): string =>
  `${finding.file}:${finding.line}  ${finding.value}`;

/* ------------------------------- Testing ------------------------------- */

const fixtures = loadFixtures();
const endpoints = contractEndpoints();
let cachedSurface: ReturnType<typeof loadDocumentedSurface> | null = null;
const surface = (): ReturnType<typeof loadDocumentedSurface> => {
  cachedSurface ??= loadDocumentedSurface();
  return cachedSurface;
};

/**
 * Endpoints that contain only meta data and no EndpointContract (such as SSE streaming endpoints) cannot directly retrieve the request schema.
 * At this point, only the facts provided in the documentation are accepted: the Body containers of the two endpoints use the same named reference signature, thereby borrowing the schema of the other endpoint.
 */
function resolveRequestContract(endpoint: string): {
  contract: EndpointContract | undefined;
  via: string | null;
} {
  const direct = endpoints.get(endpoint);
  if (direct || !hasContractDocuments) return { contract: direct, via: null };
  const { requestBodyRefs } = surface();
  const signature = requestBodyRefs.get(documentedKey(endpoint));
  if (!signature) return { contract: undefined, via: null };
  for (const [key, candidate] of endpoints) {
    if (key !== endpoint && requestBodyRefs.get(documentedKey(key)) === signature)
      return { contract: candidate, via: key };
  }
  return { contract: undefined, via: null };
}

describe('录制样本对账：原生客户端 → 契约包严格 schema', () => {
  it('样本集合非空，且每个原生客户端至少有一份', () => {
    const clients = new Set(fixtures.map((fixture) => fixture.sample.client));

    expect(sorted(clients)).toEqual(['android-ime', 'harmony-ime', 'ios-keyboard']);
  });

  it('两端都有执行生产 serializer 并穷尽 fixture 集合的原生门禁', () => {
    const android = readFileSync(
      resolve(
        PRESSAY_IMPL_ROOT,
        'apps/mobile/android/app/src/test/java/com/deepflywheel/pressay/PressayWireGoldenTest.kt',
      ),
      'utf8',
    );
    const ios = readFileSync(
      resolve(
        PRESSAY_IMPL_ROOT,
        'apps/mobile/ios/PressayMobileTests/PressayNativeSemanticsTests.swift',
      ),
      'utf8',
    );

    expect(android).toContain('fixture 与原生 serializer case 必须双向穷尽');
    expect(android).toContain('PressayWirePayloads.');
    expect(ios).toContain('fixture 与 iOS serializer case 必须双向穷尽');
    expect(ios).toContain('PressayWirePayloads.');
  });

  it('每个鸿蒙键盘录制样本均与实际生产编码器输出逐字段相等', () => {
    const cases = new Map([
      [
        'harmony-ime/events-translation.json',
        runTerminalBody({
          eventId: '7d2f4b8a-1c3e-4a5f-9b6d-0e1f2a3b4c5d',
          mode: 'translation',
          name: 'run_editable_inserted',
          clientVersion: '1.6.0',
        }),
      ],
      [
        'harmony-ime/events-failed.json',
        runTerminalBody({
          eventId: '3f1c8a52-6d0b-4e7a-9c1d-2b5e7f9a0c34',
          mode: 'command',
          name: 'run_failed',
          reason: 'capture_failed',
          clientVersion: '1.6.0',
        }),
      ],
    ]);
    const actual = fixtures.filter(({ sample }) => sample.client === 'harmony-ime');
    expect(actual.map(({ file }) => file)).toEqual([...cases.keys()].sort());
    for (const { file, sample } of actual) {
      expect(sample).toMatchObject({ endpoint: 'POST /v1/events', body: cases.get(file) });
      if (isChannelSample(sample)) throw new Error(file);
      expect(sample.body).toStrictEqual(cases.get(file));
      expect(recordedSourceExcerpt(sample)).toContain('function runTerminalBody(');
    }
  });

  it.each(fixtures)('$file：生产 serializer 样本符合契约', ({ file, sample }) => {
    const serializer =
      sample.client === 'harmony-ime'
        ? '/harmony/entry/src/main/ets/ime/RunEvents.ts:'
        : 'PressayWirePayloads';
    expect(sample.recordedFrom, `${file} 必须指向唯一 serializer`).toContain(serializer);
    expect(recordedSourceExcerpt(sample).trim(), `${file} 的 serializer 切片为空`).not.toBe('');

    const documented = hasContractDocuments ? surface() : undefined;
    if (isChannelSample(sample)) {
      expect(sample.channel, `${file}：channel 必须是 ${SPEECH_RUN_CHANNEL_ROUTE}`).toBe(
        SPEECH_RUN_CHANNEL_ROUTE,
      );
      expect(sample.direction, `${file}：录制样本只覆盖客户端上行`).toBe('upstream');
      const result = deepStrict(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA).safeParse(sample.message);
      expect(
        result.success,
        `${file}（录自 ${sample.recordedFrom ?? '未标注'}）的消息不符合契约：\n${result.success ? '' : formatIssues(result.error.issues)}\n消息：${JSON.stringify(sample.message)}`,
      ).toBe(true);
      if (!documented) return;

      expect(
        documented.wsPaths.has(sample.channel),
        `${file}：文档没有交付形态为 WS 的 ${sample.channel}；已登记：${sorted(documented.wsPaths).join(', ') || '（无）'}`,
      ).toBe(true);
      const type = (sample.message as { type?: unknown }).type;
      expect(
        typeof type === 'string' && documented.wsUpstreamTypes.has(type),
        `${file}：消息类型 ${String(type)} 不在文档上行集合 ${sorted(documented.wsUpstreamTypes).join(', ')} 内`,
      ).toBe(true);
      return;
    }

    const { contract, via } = resolveRequestContract(sample.endpoint);

    expect(
      contract,
      `${file}：契约包没有导出 ${sample.endpoint} 的 EndpointContract，文档也没有声明它与别的端点共用请求体；已知端点：\n  ${sorted(endpoints.keys()).join('\n  ')}`,
    ).toBeDefined();
    // Verify the complete request, retaining the invariants across fields; ZodEffects is not "without a body".
    const result = deepStrict(contract!.request).safeParse(
      sample.body === null ? {} : { body: sample.body },
    );

    expect(
      result.success,
      `${file}（录自 ${sample.recordedFrom ?? '未标注'}）的请求体不符合契约${via ? `（经文档声明与 ${via} 共用请求体）` : ''}：\n${result.success ? '' : formatIssues(result.error.issues)}\n请求体：${JSON.stringify(sample.body)}`,
    ).toBe(true);
    if (!documented) return;

    const key = documentedKey(sample.endpoint);

    expect(
      documented.endpoints.has(key),
      `${file}：文档没有 ${key}；已登记：\n  ${sorted(documented.endpoints).join('\n  ')}`,
    ).toBe(true);
  });
});

describe.skipIf(!hasContractDocuments)('录制样本对账：原生客户端处理的下行类型 ⊆ 文档集合', () => {
  it('Android IME 处理的 WS 下行类型 ⊆ 文档下行集合', () => {
    const { wsDownstreamTypes } = surface();
    const handled = androidHandledWsTypes();

    expect(handled.length, '没有在 PressayVoiceClient.kt 里找到 WS 下行分发块').toBeGreaterThan(0);
    const unknown = handled.filter((finding) => !wsDownstreamTypes.has(finding.value));

    expect(
      unknown.map(formatNative),
      `Android IME 处理了文档未定义的下行类型：\n  ${unknown.map(formatNative).join('\n  ')}\n文档集合：${sorted(wsDownstreamTypes).join(', ')}`,
    ).toEqual([]);
  });
});
