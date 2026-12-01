import type {
  VerifiedBillingEventInboxPort,
} from './verified-event-inbox.js';

export interface RevenueCatWebhookInboxEnvelope<Event> {
  readonly event: Event;
  readonly payloadSha256: string;
}

export type RevenueCatWebhookInboxIngestResult =
  | 'accepted'
  | 'duplicate'
  | 'payload_conflict';

export interface RevenueCatWebhookInboxPort<Event> extends
  VerifiedBillingEventInboxPort<RevenueCatWebhookInboxEnvelope<Event>> {
  ingest(
    envelope: RevenueCatWebhookInboxEnvelope<Event>,
  ): Promise<RevenueCatWebhookInboxIngestResult>;
}
