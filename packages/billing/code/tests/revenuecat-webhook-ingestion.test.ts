import { describe, expect, it, vi } from 'vitest';

import { ingestRevenueCatWebhook, type RevenueCatWebhookInboxPort } from '../src/revenuecat.js';

const ENVELOPE = {
  event: { eventId: 'event-1' },
  payloadSha256: 'a'.repeat(64),
};

function inbox(
  result: 'accepted' | 'duplicate' | 'payload_conflict',
): RevenueCatWebhookInboxPort<typeof ENVELOPE.event> {
  return {
    ingest: vi.fn(async () => result),
  };
}

describe('RevenueCat webhook ingestion workflow', () => {
  it.each(['accepted', 'duplicate'] as const)('accepts a durable %s result', async (result) => {
    const port = inbox(result);
    await expect(
      ingestRevenueCatWebhook({
        inbox: port,
        envelope: ENVELOPE,
      }),
    ).resolves.toBeUndefined();
    expect(port.ingest).toHaveBeenCalledWith(ENVELOPE);
  });

  it('fails after the inbox durably records a payload conflict', async () => {
    await expect(
      ingestRevenueCatWebhook({
        inbox: inbox('payload_conflict'),
        envelope: ENVELOPE,
      }),
    ).rejects.toThrow('RevenueCat event ID payload conflict');
  });

  it('propagates an inbox persistence failure unchanged', async () => {
    const failure = new Error('database unavailable');
    const port: RevenueCatWebhookInboxPort<typeof ENVELOPE.event> = {
      ingest: async () => Promise.reject(failure),
    };
    await expect(
      ingestRevenueCatWebhook({
        inbox: port,
        envelope: ENVELOPE,
      }),
    ).rejects.toBe(failure);
  });
});
