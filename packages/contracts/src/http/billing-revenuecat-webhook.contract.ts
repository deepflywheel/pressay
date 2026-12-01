import { z } from 'zod';

import {
  defineEndpointContract,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../common/endpoint.js';

/** External events are authenticated and signed with original byte values by an independent processor, without using user sessions or client constructors. */
export const BILLING_REVENUECAT_WEBHOOK_ENDPOINT = {
  key: 'billing.revenuecatWebhook.create',
  method: 'POST',
  path: '/api/billing/revenuecat-webhook',
  auth: 'revenuecat-webhook',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.text,
  summary: '认证并持久接收 RevenueCat 事件，唤醒商店核验。',
} as const satisfies EndpointMeta;
export const BILLING_REVENUECAT_RAW_BODY_SCHEMA = z.string().min(1).max(262144);
export const BILLING_REVENUECAT_WEBHOOK_REQUEST_SCHEMA = z
  .object({ body: BILLING_REVENUECAT_RAW_BODY_SCHEMA })
  .strict();
export const BILLING_REVENUECAT_WEBHOOK_RESPONSE_SCHEMA = NO_CONTENT_RESPONSE_SCHEMA;
export const billingRevenuecatWebhookContract = defineEndpointContract({
  meta: BILLING_REVENUECAT_WEBHOOK_ENDPOINT,
  request: BILLING_REVENUECAT_WEBHOOK_REQUEST_SCHEMA,
  response: BILLING_REVENUECAT_WEBHOOK_RESPONSE_SCHEMA,
});
