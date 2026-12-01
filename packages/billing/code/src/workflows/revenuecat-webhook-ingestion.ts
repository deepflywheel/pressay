import type {
  RevenueCatWebhookInboxEnvelope,
  RevenueCatWebhookInboxPort,
} from '../ports/revenuecat-inbox.js';
import {
  ingestVerifiedBillingEvent,
  VerifiedBillingEventIngestionError,
} from './verified-event-ingestion.js';

export async function ingestRevenueCatWebhook<Event>(input: {
  readonly inbox: RevenueCatWebhookInboxPort<Event>;
  readonly envelope: RevenueCatWebhookInboxEnvelope<Event>;
}): Promise<void> {
  try {
    await ingestVerifiedBillingEvent(input);
  } catch (error) {
    if (
      error instanceof VerifiedBillingEventIngestionError &&
      error.reason === 'payload_conflict'
    ) {
      throw new Error('RevenueCat event ID payload conflict');
    }
    throw error;
  }
}
