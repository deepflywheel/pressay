import { z } from 'zod';

import {
  BILLING_ACCEPTANCE_SCHEMA,
  BILLING_ACCOUNT_VIEW_SCHEMA,
  BILLING_OFFER_SCHEMA,
  BILLING_ORDER_VIEW_SCHEMA,
} from '../../common/billing.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointResponse,
} from '../../common/endpoint.js';
import { DISPLAY_LOCALE_SCHEMA } from '../../common/auth-session.js';

export const GET_BILLING_PLANS_ENDPOINT = {
  key: 'billing.plans.get',
  method: 'GET',
  path: '/v1/billing/plans',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取 Free、Pro、Enterprise 三档展示。',
} as const satisfies EndpointMeta;

export const GET_BILLING_PLANS_REQUEST_SCHEMA = EMPTY_REQUEST_SCHEMA;
export const GET_BILLING_PLANS_RESPONSE_SCHEMA = z.object({
  plans: z
    .array(
      z.object({
        id: z.enum(['free', 'pro', 'enterprise']),
        action: z.enum(['use_free', 'choose_pro', 'contact_sales']),
      }),
    )
    .length(3),
  salesEmail: z.string().email(),
});
export const getBillingPlansContract = defineEndpointContract({
  meta: GET_BILLING_PLANS_ENDPOINT,
  request: GET_BILLING_PLANS_REQUEST_SCHEMA,
  response: GET_BILLING_PLANS_RESPONSE_SCHEMA,
});
export type GetBillingPlansResponse = InferEndpointResponse<typeof getBillingPlansContract>;

export const GET_BILLING_OFFERS_ENDPOINT = {
  key: 'billing.offers.get',
  method: 'GET',
  path: '/v1/billing/offers',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取 Pro 的月付与年付报价。',
} as const satisfies EndpointMeta;

export const GET_BILLING_OFFERS_REQUEST_SCHEMA = EMPTY_REQUEST_SCHEMA;
export const GET_BILLING_OFFERS_RESPONSE_SCHEMA = z.object({
  offers: z.array(BILLING_OFFER_SCHEMA).length(2),
  termsVersion: z.string().min(1).max(40),
  refundPolicyVersion: z.string().min(1).max(40),
});
export const getBillingOffersContract = defineEndpointContract({
  meta: GET_BILLING_OFFERS_ENDPOINT,
  request: GET_BILLING_OFFERS_REQUEST_SCHEMA,
  response: GET_BILLING_OFFERS_RESPONSE_SCHEMA,
});
export type GetBillingOffersResponse = InferEndpointResponse<typeof getBillingOffersContract>;

export const GET_BILLING_ACCOUNT_ENDPOINT = {
  key: 'billing.account.get',
  method: 'GET',
  path: '/v1/billing/account',
  auth: 'billing-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取当前账户权益、订阅和允许操作。',
} as const satisfies EndpointMeta;

export const GET_BILLING_ACCOUNT_REQUEST_SCHEMA = EMPTY_REQUEST_SCHEMA;
export const GET_BILLING_ACCOUNT_RESPONSE_SCHEMA = BILLING_ACCOUNT_VIEW_SCHEMA;
export const getBillingAccountContract = defineEndpointContract({
  meta: GET_BILLING_ACCOUNT_ENDPOINT,
  request: GET_BILLING_ACCOUNT_REQUEST_SCHEMA,
  response: GET_BILLING_ACCOUNT_RESPONSE_SCHEMA,
});
export type GetBillingAccountResponse = InferEndpointResponse<typeof getBillingAccountContract>;

export const CREATE_BILLING_ORDER_ENDPOINT = {
  key: 'billing.orders.create',
  method: 'POST',
  path: '/v1/billing/orders',
  auth: 'billing-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '准备唯一首购订单并建立托管支付入口。',
} as const satisfies EndpointMeta;

export const CREATE_BILLING_ORDER_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        requestId: z.guid(),
        offerId: z.string().min(1).max(100),
        expectedUserId: z.guid().optional(),
        acceptance: BILLING_ACCEPTANCE_SCHEMA,
      })
      .strict(),
  })
  .strict();
export const CREATE_BILLING_ORDER_RESPONSE_SCHEMA = BILLING_ORDER_VIEW_SCHEMA;
export const createBillingOrderContract = defineEndpointContract({
  meta: CREATE_BILLING_ORDER_ENDPOINT,
  request: CREATE_BILLING_ORDER_REQUEST_SCHEMA,
  response: CREATE_BILLING_ORDER_RESPONSE_SCHEMA,
});
export type CreateBillingOrderResponse = InferEndpointResponse<typeof createBillingOrderContract>;
export type CreateBillingOrderBody = InferEndpointBody<typeof createBillingOrderContract>;

export const GET_BILLING_ORDER_ENDPOINT = {
  key: 'billing.orders.get',
  method: 'GET',
  path: '/v1/billing/orders/:orderId',
  auth: 'billing-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取本人的本地订单。',
} as const satisfies EndpointMeta;

export const GET_BILLING_ORDER_REQUEST_SCHEMA = z
  .object({ params: z.object({ orderId: z.guid() }).strict() })
  .strict();
export const GET_BILLING_ORDER_RESPONSE_SCHEMA = BILLING_ORDER_VIEW_SCHEMA;
export const getBillingOrderContract = defineEndpointContract({
  meta: GET_BILLING_ORDER_ENDPOINT,
  request: GET_BILLING_ORDER_REQUEST_SCHEMA,
  response: GET_BILLING_ORDER_RESPONSE_SCHEMA,
});
export type GetBillingOrderResponse = InferEndpointResponse<typeof getBillingOrderContract>;

export const RECONCILE_BILLING_ORDER_ENDPOINT = {
  key: 'billing.orders.reconcile',
  method: 'POST',
  path: '/v1/billing/orders/:orderId/reconcile',
  auth: 'billing-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '唤醒同一订单的持久主动查单流程。',
} as const satisfies EndpointMeta;

export const RECONCILE_BILLING_ORDER_REQUEST_SCHEMA = z
  .object({ params: z.object({ orderId: z.guid() }).strict() })
  .strict();
export const RECONCILE_BILLING_ORDER_RESPONSE_SCHEMA = BILLING_ORDER_VIEW_SCHEMA;
export const reconcileBillingOrderContract = defineEndpointContract({
  meta: RECONCILE_BILLING_ORDER_ENDPOINT,
  request: RECONCILE_BILLING_ORDER_REQUEST_SCHEMA,
  response: RECONCILE_BILLING_ORDER_RESPONSE_SCHEMA,
});
export type ReconcileBillingOrderResponse = InferEndpointResponse<
  typeof reconcileBillingOrderContract
>;

export const CREATE_BILLING_PORTAL_SESSION_ENDPOINT = {
  key: 'billing.portalSessions.create',
  method: 'POST',
  path: '/v1/billing/portal-sessions',
  auth: 'billing-session',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '为当前账户创建仅更新支付方式与查看账单的 Portal。',
} as const satisfies EndpointMeta;

export const CREATE_BILLING_PORTAL_SESSION_REQUEST_SCHEMA = z
  .object({ body: z.object({ locale: DISPLAY_LOCALE_SCHEMA }).strict() })
  .strict();
export const CREATE_BILLING_PORTAL_SESSION_RESPONSE_SCHEMA = z.object({ url: z.string() });
export const createBillingPortalSessionContract = defineEndpointContract({
  meta: CREATE_BILLING_PORTAL_SESSION_ENDPOINT,
  request: CREATE_BILLING_PORTAL_SESSION_REQUEST_SCHEMA,
  response: CREATE_BILLING_PORTAL_SESSION_RESPONSE_SCHEMA,
});
export type CreateBillingPortalSessionResponse = InferEndpointResponse<
  typeof createBillingPortalSessionContract
>;
export type CreateBillingPortalSessionBody = InferEndpointBody<
  typeof createBillingPortalSessionContract
>;
