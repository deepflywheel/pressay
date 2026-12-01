import { describe, expect, it } from 'vitest';
import { z as legacyZod } from 'zod-compat';
import { speechClientGrantSchema } from '../src/contract.js';

// The old version of the consumer contract embedded the grant in its response; it is necessary to faithfully replay the cross-version parsing protocol.
const consumer = legacyZod.object({ providerGrant: speechClientGrantSchema.nullable() });
const grant = {
  version: 1,
  provider: 'soniox',
  model: 'stt-rt-v5',
  region: 'us',
  credentialSecret: 'fixture-only-grant-key',
  websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
  expiresAt: '2026-10-24T05:00:00.000Z',
  maxSessionSeconds: 7200,
};

describe('legacy consumer grant composition', () => {
  it('parses shared grants and nullable responses while stripping future fields', () => {
    expect(consumer.parse({ providerGrant: { ...grant, futureField: true } })).toEqual({
      providerGrant: grant,
    });
    expect(consumer.parse({ providerGrant: null })).toEqual({ providerGrant: null });
  });

  it('preserves nested validation failures through the legacy parent parser', () => {
    const result = consumer.safeParse({ providerGrant: { ...grant, credentialSecret: 'short' } });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['providerGrant', 'credentialSecret']);
  });
});
