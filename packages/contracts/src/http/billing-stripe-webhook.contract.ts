import { z } from 'zod';

import {
  defineEndpointContract,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../common/endpoint.js';

/** External notifications are verified at the independent raw byte entry and do not belong to the client v1 access link. */
export const BILLING_STRIPE_WEBHOOK_ENDPOINT = {
  key: 'billing.stripeWebhook.create',
  method: 'POST',
  path: '/api/billing/stripe-webhook',
  auth: 'stripe-signature',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.text,
  summary: '验签并持久接收 Stripe 事件，唤醒主动核验任务。',
} as const satisfies EndpointMeta;
export const BILLING_STRIPE_RAW_BODY_SCHEMA = z.string().min(1).max(262144);
export const BILLING_STRIPE_WEBHOOK_REQUEST_SCHEMA = z
  .object({
    body: BILLING_STRIPE_RAW_BODY_SCHEMA,
  })
  .strict();
export const BILLING_STRIPE_WEBHOOK_RESPONSE_SCHEMA = NO_CONTENT_RESPONSE_SCHEMA;
export const billingStripeWebhookContract = defineEndpointContract({
  meta: BILLING_STRIPE_WEBHOOK_ENDPOINT,
  request: BILLING_STRIPE_WEBHOOK_REQUEST_SCHEMA,
  response: BILLING_STRIPE_WEBHOOK_RESPONSE_SCHEMA,
});
