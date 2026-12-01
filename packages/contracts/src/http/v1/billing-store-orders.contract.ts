import { z } from 'zod';

import {
  BILLING_ACCOUNT_VIEW_SCHEMA,
  BILLING_STORE_CONTEXT_REQUEST_SCHEMA,
  BILLING_STORE_CONTEXT_SCHEMA,
  BILLING_STORE_PURCHASE_REQUEST_SCHEMA,
  BILLING_STORE_PURCHASE_VIEW_SCHEMA,
} from '../../common/billing.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

export const CREATE_BILLING_STORE_CONTEXT_ENDPOINT = {
  key: 'billing.storePurchases.context',
  method: 'POST',
  path: '/v1/billing/store-orders/context',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '为当前账户准备商店 SDK 身份与目录。',
} as const satisfies EndpointMeta;
export const CREATE_BILLING_STORE_CONTEXT_REQUEST_SCHEMA = z
  .object({ body: BILLING_STORE_CONTEXT_REQUEST_SCHEMA })
  .strict();
export const CREATE_BILLING_STORE_CONTEXT_RESPONSE_SCHEMA = BILLING_STORE_CONTEXT_SCHEMA;
export const createBillingStoreContextContract = defineEndpointContract({
  meta: CREATE_BILLING_STORE_CONTEXT_ENDPOINT,
  request: CREATE_BILLING_STORE_CONTEXT_REQUEST_SCHEMA,
  response: CREATE_BILLING_STORE_CONTEXT_RESPONSE_SCHEMA,
});
export type CreateBillingStoreContextBody = InferEndpointBody<
  typeof createBillingStoreContextContract
>;
export type CreateBillingStoreContextResponse = InferEndpointResponse<
  typeof createBillingStoreContextContract
>;

export const CREATE_BILLING_STORE_PURCHASE_ENDPOINT = {
  key: 'billing.storePurchases.create',
  method: 'POST',
  path: '/v1/billing/store-orders',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '持久准备商店新购或 Google 下期周期替换。',
} as const satisfies EndpointMeta;
export const CREATE_BILLING_STORE_PURCHASE_REQUEST_SCHEMA = z
  .object({ body: BILLING_STORE_PURCHASE_REQUEST_SCHEMA })
  .strict();
export const CREATE_BILLING_STORE_PURCHASE_RESPONSE_SCHEMA = BILLING_STORE_PURCHASE_VIEW_SCHEMA;
export const createBillingStorePurchaseContract = defineEndpointContract({
  meta: CREATE_BILLING_STORE_PURCHASE_ENDPOINT,
  request: CREATE_BILLING_STORE_PURCHASE_REQUEST_SCHEMA,
  response: CREATE_BILLING_STORE_PURCHASE_RESPONSE_SCHEMA,
});
export type CreateBillingStorePurchaseBody = InferEndpointBody<
  typeof createBillingStorePurchaseContract
>;
export type CreateBillingStorePurchaseResponse = InferEndpointResponse<
  typeof createBillingStorePurchaseContract
>;

export const GET_BILLING_STORE_PURCHASE_ENDPOINT = {
  key: 'billing.storePurchases.get',
  method: 'GET',
  path: '/v1/billing/store-orders/:orderId',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取当前账户的商店购买意图。',
} as const satisfies EndpointMeta;
export const GET_BILLING_STORE_PURCHASE_REQUEST_SCHEMA = z
  .object({ params: z.object({ orderId: z.string().uuid() }).strict() })
  .strict();
export const GET_BILLING_STORE_PURCHASE_RESPONSE_SCHEMA = BILLING_STORE_PURCHASE_VIEW_SCHEMA;
export const getBillingStorePurchaseContract = defineEndpointContract({
  meta: GET_BILLING_STORE_PURCHASE_ENDPOINT,
  request: GET_BILLING_STORE_PURCHASE_REQUEST_SCHEMA,
  response: GET_BILLING_STORE_PURCHASE_RESPONSE_SCHEMA,
});
export type GetBillingStorePurchaseResponse = InferEndpointResponse<
  typeof getBillingStorePurchaseContract
>;

export const RECONCILE_BILLING_STORE_PURCHASES_ENDPOINT = {
  key: 'billing.storePurchases.reconcile',
  method: 'POST',
  path: '/v1/billing/store-orders/reconcile',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '唤醒当前账户的全量商店核对。',
} as const satisfies EndpointMeta;
export const RECONCILE_BILLING_STORE_PURCHASES_REQUEST_SCHEMA = EMPTY_REQUEST_SCHEMA;
export const RECONCILE_BILLING_STORE_PURCHASES_RESPONSE_SCHEMA = BILLING_ACCOUNT_VIEW_SCHEMA;
export const reconcileBillingStorePurchasesContract = defineEndpointContract({
  meta: RECONCILE_BILLING_STORE_PURCHASES_ENDPOINT,
  request: RECONCILE_BILLING_STORE_PURCHASES_REQUEST_SCHEMA,
  response: RECONCILE_BILLING_STORE_PURCHASES_RESPONSE_SCHEMA,
});
export type ReconcileBillingStorePurchasesResponse = InferEndpointResponse<
  typeof reconcileBillingStorePurchasesContract
>;

export const CREATE_BILLING_STORE_PURCHASE_OUTCOME_ENDPOINT = {
  key: 'billing.storePurchases.outcome',
  method: 'POST',
  path: '/v1/billing/store-orders/:orderId/outcome',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '持久记录本人的系统购买开始与客户端观察结果。',
} as const satisfies EndpointMeta;
export const CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA = z
  .object({
    params: z.object({ orderId: z.string().uuid() }).strict(),
    body: z
      .object({
        outcome: z.enum(['started', 'cancelled', 'pending', 'unknown', 'resume']),
        attemptId: z.string().uuid().optional(),
      })
      .strict(),
  })
  .strict();
export const CREATE_BILLING_STORE_PURCHASE_OUTCOME_RESPONSE_SCHEMA =
  BILLING_STORE_PURCHASE_VIEW_SCHEMA;
export const createBillingStorePurchaseOutcomeContract = defineEndpointContract({
  meta: CREATE_BILLING_STORE_PURCHASE_OUTCOME_ENDPOINT,
  request: CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA,
  response: CREATE_BILLING_STORE_PURCHASE_OUTCOME_RESPONSE_SCHEMA,
});
export type CreateBillingStorePurchaseOutcomeBody = InferEndpointBody<
  typeof createBillingStorePurchaseOutcomeContract
>;
export type CreateBillingStorePurchaseOutcomeResponse = InferEndpointResponse<
  typeof createBillingStorePurchaseOutcomeContract
>;
