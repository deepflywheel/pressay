import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ProviderEvent } from '../src/providers/protocol.js';
import { createProviderSession } from '../src/providers/factory.js';
import { isProviderHost } from '../src/profile.js';
import type { SpeechProvider } from '../src/contract.js';

/**
 * Protocol consistency playback gatekeeping (TS side).
 *
 * fixtures/provider-conformance.json is generated from scripts/generate-provider-conformance.mjs.
 * Generated from this package; this test ensures that the TS implementation does not drift silently, and the Kotlin mirror of the Android IME
 * Implement the same fixture for corresponding tests. Any changes to the protocol require re-generating the fixture and ensuring both sides pass simultaneously.
 */

interface FixtureDecodeCase {
  readonly name: string;
  readonly message: unknown;
  readonly events: readonly Record<string, unknown>[];
}

interface FixtureProvider {
  readonly model: string;
  readonly websocketUrl: string;
  readonly networkFrameBytes: number;
  readonly hostCases: readonly { readonly host: string; readonly trusted: boolean }[];
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly readyOnOpen: boolean;
  readonly openMessages: readonly unknown[];
  readonly finishMessages: readonly unknown[];
  readonly decodeCases: readonly FixtureDecodeCase[];
}

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, '../fixtures/provider-conformance.json'), 'utf8'),
) as {
  input: {
    sampleRateHz: number;
    credentialSecret: string;
    terms: string[];
    languageHints: string[];
  };
  providers: Record<SpeechProvider, FixtureProvider>;
};

function projectEvent(event: ProviderEvent): Record<string, unknown> {
  if (event.type === 'ready') return { kind: 'ready' };
  if (event.type === 'audio_progress')
    return { kind: 'audio_progress', processedAudioMs: event.processedAudioMs };
  if (event.type === 'partial') return { kind: 'partial', text: event.text };
  if (event.type === 'final') {
    return {
      kind: 'final',
      text: event.text,
      ...(event.language ? { language: event.language } : {}),
    };
  }
  if (event.type === 'finalized') return { kind: 'finalized' };
  return { kind: 'error', retryable: event.retryable };
}

function normalizeTaskId(rawMessage: string): unknown {
  const message = JSON.parse(rawMessage) as { header?: { task_id?: string } };
  if (message?.header?.task_id) message.header.task_id = '<TASK_ID>';
  return message;
}

function makeSession(provider: SpeechProvider) {
  const spec = fixture.providers[provider];
  return createProviderSession({
    provider,
    model: spec.model,
    credentialSecret: fixture.input.credentialSecret,
    websocketUrl: spec.websocketUrl,
    sampleRateHz: fixture.input.sampleRateHz,
    languageHints: fixture.input.languageHints,
    context: { terms: fixture.input.terms },
  });
}

describe.each(Object.keys(fixture.providers) as SpeechProvider[])('协议一致性 %s', (provider) => {
  const spec = fixture.providers[provider];

  it('URL、header、就绪语义与握手/结束消息与 fixture 一致', () => {
    const session = makeSession(provider);
    expect(session.buildUrl()).toBe(spec.url);
    expect(session.headers() ?? {}).toEqual(spec.headers);
    expect(session.readyOnOpen()).toBe(spec.readyOnOpen);
    expect(session.openMessages().map(normalizeTaskId)).toEqual(spec.openMessages);
    expect(session.finishMessages().map(normalizeTaskId)).toEqual(spec.finishMessages);
  });

  it('host allowlist 的正反例由共享实现生成', () => {
    expect(spec.networkFrameBytes).toBeGreaterThan(0);
    expect(spec.hostCases.some((entry) => entry.trusted)).toBe(true);
    expect(spec.hostCases.some((entry) => !entry.trusted)).toBe(true);
    for (const entry of spec.hostCases) {
      expect(isProviderHost(provider, entry.host), entry.host).toBe(entry.trusted);
    }
  });

  it('open 与 finish 引用同一 task 标识', () => {
    const session = makeSession(provider);
    const openIds = session
      .openMessages()
      .map((raw) => (JSON.parse(raw) as { header?: { task_id?: string } }).header?.task_id)
      .filter((id): id is string => Boolean(id));
    const finishIds = session
      .finishMessages()
      .map((raw) => (JSON.parse(raw) as { header?: { task_id?: string } }).header?.task_id)
      .filter((id): id is string => Boolean(id));
    expect(finishIds).toEqual(openIds.slice(0, finishIds.length));
  });

  it('decode 回放与 fixture 一致（同一 session 顺序演进）', () => {
    const session = makeSession(provider);
    for (const decodeCase of spec.decodeCases) {
      expect(
        session.decode(decodeCase.message).map(projectEvent),
        `decode case: ${decodeCase.name}`,
      ).toEqual(decodeCase.events);
    }
  });
});
