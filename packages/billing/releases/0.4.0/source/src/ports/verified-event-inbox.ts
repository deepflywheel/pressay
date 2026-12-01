export type VerifiedBillingEventIngestResult =
  | 'accepted'
  | 'duplicate'
  | 'rejected'
  | 'payload_conflict';

export interface VerifiedBillingEventInboxPort<Envelope> {
  ingest(envelope: Envelope): Promise<VerifiedBillingEventIngestResult>;
}
