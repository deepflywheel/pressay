import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { speechClientGrantSchema } from '../src/contract.js';

// The consumer embeds the grant schema in its response.
const consumer = z.object({ providerGrant: speechClientGrantSchema.nullable() });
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

describe('consumer grant composition', () => {
  it('parses shared grants and nullable responses while stripping future fields', () => {
    expect(consumer.parse({ providerGrant: { ...grant, futureField: true } })).toEqual({
      providerGrant: grant,
    });
    expect(consumer.parse({ providerGrant: null })).toEqual({ providerGrant: null });
  });

  it('preserves nested validation failures through the parent parser', () => {
    const result = consumer.safeParse({ providerGrant: { ...grant, credentialSecret: 'short' } });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['providerGrant', 'credentialSecret']);
  });
});
