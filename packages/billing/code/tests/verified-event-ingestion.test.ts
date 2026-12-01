import { describe, expect, it, vi } from 'vitest';

import {
  ingestVerifiedBillingEvent,
  VerifiedBillingEventIngestionError,
  type VerifiedBillingEventInboxPort,
  type VerifiedBillingEventIngestResult,
} from '../src/index.js';

const ENVELOPE = {
  providerEventId: 'event-1',
};

function inbox(
  result: VerifiedBillingEventIngestResult,
): VerifiedBillingEventInboxPort<typeof ENVELOPE> {
  return {
    ingest: vi.fn(async () => result),
  };
}

describe('verified billing event ingestion workflow', () => {
  it.each(['accepted', 'duplicate'] as const)('returns the durable %s result', async (result) => {
    const port = inbox(result);
    await expect(
      ingestVerifiedBillingEvent({
        inbox: port,
        envelope: ENVELOPE,
      }),
    ).resolves.toBe(result);
    expect(port.ingest).toHaveBeenCalledWith(ENVELOPE);
  });

  it.each(['rejected', 'payload_conflict'] as const)(
    'closes the %s failure behind a typed error',
    async (reason) => {
      const error = await ingestVerifiedBillingEvent({
        inbox: inbox(reason),
        envelope: ENVELOPE,
      }).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(VerifiedBillingEventIngestionError);
      expect(error).toMatchObject({
        name: 'VerifiedBillingEventIngestionError',
        reason,
      });
    },
  );

  it('propagates an inbox infrastructure failure unchanged', async () => {
    const failure = new Error('database unavailable');
    const port: VerifiedBillingEventInboxPort<typeof ENVELOPE> = {
      ingest: async () => Promise.reject(failure),
    };
    await expect(
      ingestVerifiedBillingEvent({
        inbox: port,
        envelope: ENVELOPE,
      }),
    ).rejects.toBe(failure);
  });
});
