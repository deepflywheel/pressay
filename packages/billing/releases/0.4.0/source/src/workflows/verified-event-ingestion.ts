import type {
  VerifiedBillingEventInboxPort,
  VerifiedBillingEventIngestResult,
} from '../ports/verified-event-inbox.js';

export type VerifiedBillingEventIngestionFailureReason = Extract<
  VerifiedBillingEventIngestResult,
  'rejected' | 'payload_conflict'
>;

export type VerifiedBillingEventIngestionSuccess = Extract<
  VerifiedBillingEventIngestResult,
  'accepted' | 'duplicate'
>;

export class VerifiedBillingEventIngestionError extends Error {
  readonly reason: VerifiedBillingEventIngestionFailureReason;

  constructor(reason: VerifiedBillingEventIngestionFailureReason) {
    super(`verified billing event ingestion ${reason}`);
    this.name = 'VerifiedBillingEventIngestionError';
    this.reason = reason;
  }
}

export async function ingestVerifiedBillingEvent<Envelope>(input: {
  readonly inbox: VerifiedBillingEventInboxPort<Envelope>;
  readonly envelope: Envelope;
}): Promise<VerifiedBillingEventIngestionSuccess> {
  const result = await input.inbox.ingest(input.envelope);
  if (result === 'rejected' || result === 'payload_conflict') {
    throw new VerifiedBillingEventIngestionError(result);
  }
  return result;
}
