import { describe, expect, it } from 'vitest';

import {
  BILLING_ACCOUNT_VIEW_SCHEMA,
  BILLING_STORE_CONTEXT_SCHEMA,
  BILLING_STORE_PURCHASE_REQUEST_SCHEMA,
  BILLING_STORE_PURCHASE_VIEW_SCHEMA,
} from '../../common/billing.js';
import { toRequestInit } from '../../common/request-init.js';
import { BILLING_REVENUECAT_WEBHOOK_ENDPOINT } from '../billing-revenuecat-webhook.contract.js';
import {
  CREATE_BILLING_STORE_CONTEXT_ENDPOINT,
  CREATE_BILLING_STORE_CONTEXT_REQUEST_SCHEMA,
  CREATE_BILLING_STORE_PURCHASE_ENDPOINT,
  CREATE_BILLING_STORE_PURCHASE_OUTCOME_ENDPOINT,
  CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA,
  GET_BILLING_STORE_PURCHASE_ENDPOINT,
  GET_BILLING_STORE_PURCHASE_REQUEST_SCHEMA,
  RECONCILE_BILLING_STORE_PURCHASES_ENDPOINT,
  RECONCILE_BILLING_STORE_PURCHASES_REQUEST_SCHEMA,
} from './billing-store-orders.contract.js';

const id = '00000000-0000-4000-8000-000000000001';
const account = {
  entitlement: { source: 'free', paidThrough: null },
  subscription: null,
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
};
const purchase = {
  requestId: id,
  store: 'apple',
  productId: 'pressay_pro_monthly_v1',
  basePlanId: null,
  subscriptionId: null,
  acceptance: { termsVersion: '2026-11', refundPolicyVersion: '2026-11', locale: 'en-US' },
};

describe('商店购买请求边界', () => {
  it('[billing.store-contract-outcome-authority] 观察结果不能提交付款证明、完成状态或其他账户', () => {
    for (const outcome of ['started', 'cancelled', 'pending', 'unknown']) {
      const input = { params: { orderId: id }, body: { outcome } };
      expect(CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA.parse(input)).toEqual(input);
      for (const extra of [
        { transactionId: 'tx' },
        { appUserId: id },
        { amountMinor: 1 },
        { receipt: 'receipt' },
      ]) {
        expect(
          CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA.safeParse({
            ...input,
            body: { ...input.body, ...extra },
          }).success,
        ).toBe(false);
      }
    }
    for (const input of [
      { params: { orderId: id }, body: { outcome: 'fulfilled' } },
      { params: { orderId: id, userId: id }, body: { outcome: 'started' } },
      { params: { orderId: 'not-a-uuid' }, body: { outcome: 'started' } },
      { params: { orderId: id } },
    ])
      expect(CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA.safeParse(input).success).toBe(
        false,
      );

    expect(() =>
      toRequestInit(CREATE_BILLING_STORE_PURCHASE_OUTCOME_ENDPOINT, {
        params: { orderId: id },
        body: { outcome: 'started' },
      }),
    ).toThrow(/token/u);
    expect(
      toRequestInit(CREATE_BILLING_STORE_PURCHASE_OUTCOME_ENDPOINT, {
        params: { orderId: id },
        body: { outcome: 'started' },
        token: 'session',
      }),
    ).toMatchObject({
      method: 'POST',
      path: `/v1/billing/store-orders/${id}/outcome`,
      headers: { authorization: 'Bearer session' },
      body: '{"outcome":"started"}',
    });
  });

  it('[billing.store-contract-context-authority] context 只允许目标商店，不接受身份和环境', () => {
    for (const store of ['apple', 'google_play']) {
      expect(CREATE_BILLING_STORE_CONTEXT_REQUEST_SCHEMA.parse({ body: { store } })).toEqual({
        body: { store },
      });
      for (const extra of [
        { appUserId: id },
        { environment: 'live' },
        { projectId: 'foreign' },
        { userId: id },
      ]) {
        expect(
          CREATE_BILLING_STORE_CONTEXT_REQUEST_SCHEMA.safeParse({ body: { store, ...extra } })
            .success,
        ).toBe(false);
      }
    }

    expect(
      CREATE_BILLING_STORE_CONTEXT_REQUEST_SCHEMA.safeParse({ body: { store: 'stripe' } }).success,
    ).toBe(false);
  });

  it('[billing.store-contract-purchase-authority] 购买只携带意图与条款，不携带收据、金额或归属', () => {
    expect(BILLING_STORE_PURCHASE_REQUEST_SCHEMA.parse(purchase)).toEqual(purchase);
    for (const extra of [
      { amountMinor: 1 },
      { currency: 'USD' },
      { transactionId: 'foreign' },
      { receipt: 'receipt' },
      { purchaseToken: 'token' },
      { appUserId: id },
      { environment: 'sandbox' },
      { sdkPublicKey: 'key' },
    ])
      expect(
        BILLING_STORE_PURCHASE_REQUEST_SCHEMA.safeParse({ ...purchase, ...extra }).success,
      ).toBe(false);

    expect(
      BILLING_STORE_PURCHASE_REQUEST_SCHEMA.safeParse({ ...purchase, requestId: 'not-a-uuid' })
        .success,
    ).toBe(false);
    expect(
      BILLING_STORE_PURCHASE_REQUEST_SCHEMA.safeParse({
        ...purchase,
        acceptance: { ...purchase.acceptance, acceptedAt: '2026-11-01T00:00:00Z' },
      }).success,
    ).toBe(false);
    const google = {
      ...purchase,
      store: 'google_play',
      productId: 'pressay_pro',
      basePlanId: 'yearly',
      subscriptionId: id,
    };

    expect(BILLING_STORE_PURCHASE_REQUEST_SCHEMA.parse(google)).toEqual(google);
  });

  it('[billing.store-contract-reconcile-authority] 同步不接收任意账户、交易或收据', () => {
    expect(RECONCILE_BILLING_STORE_PURCHASES_REQUEST_SCHEMA.parse({})).toEqual({});
    for (const input of [
      { body: { receipt: 'receipt' } },
      { query: { appUserId: id } },
      { params: { userId: id } },
    ])
      expect(RECONCILE_BILLING_STORE_PURCHASES_REQUEST_SCHEMA.safeParse(input).success).toBe(false);

    expect(GET_BILLING_STORE_PURCHASE_REQUEST_SCHEMA.parse({ params: { orderId: id } })).toEqual({
      params: { orderId: id },
    });
    expect(
      GET_BILLING_STORE_PURCHASE_REQUEST_SCHEMA.safeParse({ params: { orderId: id, userId: id } })
        .success,
    ).toBe(false);
  });
});

describe('商店响应兼容', () => {
  it('[billing.store-contract-additive] 旧服务端响应仍有效，商店字段不扩张 source 与 actions', () => {
    expect(BILLING_ACCOUNT_VIEW_SCHEMA.parse(account)).toEqual(account);
    const subscription = {
      id,
      provider: 'apple',
      interval: 'month',
      productId: purchase.productId,
      basePlanId: null,
      status: 'active',
      autoRenews: true,
      accessExpiresAt: '2026-12-01T00:00:00Z',
      managementUrl: 'https://apps.apple.com/account/subscriptions',
      canSwitchInterval: false,
    };
    const current = { ...account, storeSubscriptions: [subscription], hasPurchaseConflict: false };

    expect(BILLING_ACCOUNT_VIEW_SCHEMA.parse({ ...current, future: true })).toEqual(current);
    expect(
      BILLING_ACCOUNT_VIEW_SCHEMA.safeParse({ ...account, actions: ['open_store'] }).success,
    ).toBe(false);
    expect(
      BILLING_ACCOUNT_VIEW_SCHEMA.safeParse({
        ...account,
        entitlement: { source: 'apple', paidThrough: null },
      }).success,
    ).toBe(false);
  });

  it('[billing.store-contract-context-binding] SDK 身份为 UUID，目录标识闭合，未知响应字段可忽略', () => {
    const context = {
      appUserId: id,
      sdkPublicKey: 'appl_public',
      store: 'apple',
      environment: 'sandbox',
      entitlementId: 'pro',
      offeringId: 'default',
      products: [{ productId: purchase.productId, basePlanId: null, interval: 'month' }],
      termsVersion: '2026-11',
      refundPolicyVersion: '2026-11',
      canPurchase: false,
      account,
    };

    expect(BILLING_STORE_CONTEXT_SCHEMA.parse({ ...context, future: true })).toEqual(context);
    for (const purchaseBlockedReason of [null, 'disabled', 'existing_purchase']) {
      expect(BILLING_STORE_CONTEXT_SCHEMA.parse({ ...context, purchaseBlockedReason })).toEqual({
        ...context,
        purchaseBlockedReason,
      });
    }

    expect(
      BILLING_STORE_CONTEXT_SCHEMA.safeParse({ ...context, purchaseBlockedReason: 'guess' })
        .success,
    ).toBe(false);
    for (const extra of [
      { appUserId: 'user@example.com' },
      { entitlementId: 'enterprise' },
      { environment: 'test_store' },
      { sdkPublicKey: '' },
    ]) {
      expect(BILLING_STORE_CONTEXT_SCHEMA.safeParse({ ...context, ...extra }).success).toBe(false);
    }
  });

  it('[billing.store-contract-state] fulfilled 与服务端账户权益分开传递，不接受 SDK active 作为购买状态', () => {
    for (const state of ['prepared', 'pending', 'fulfilled', 'expired', 'attention']) {
      const response = { id, state, expiresAt: '2026-11-01T00:15:00Z', account };
      expect(BILLING_STORE_PURCHASE_VIEW_SCHEMA.parse(response)).toEqual(response);
    }

    expect(
      BILLING_STORE_PURCHASE_VIEW_SCHEMA.safeParse({
        id,
        state: 'active',
        expiresAt: '2026-11-01T00:15:00Z',
        account,
      }).success,
    ).toBe(false);
  });
});

it('[billing.store-contract-request-init] 移动请求必须使用 Bearer，无正文同步不带 Content-Type', () => {
  for (const endpoint of [
    CREATE_BILLING_STORE_CONTEXT_ENDPOINT,
    CREATE_BILLING_STORE_PURCHASE_ENDPOINT,
  ]) {
    expect(() => toRequestInit(endpoint, { body: {} })).toThrow(/token/u);
    expect(toRequestInit(endpoint, { body: {}, token: 'session' }).headers.authorization).toBe(
      'Bearer session',
    );
  }

  expect(toRequestInit(RECONCILE_BILLING_STORE_PURCHASES_ENDPOINT, { token: 'session' })).toEqual({
    method: 'POST',
    path: '/v1/billing/store-orders/reconcile',
    headers: { authorization: 'Bearer session' },
  });
  expect(
    toRequestInit(GET_BILLING_STORE_PURCHASE_ENDPOINT, {
      token: 'session',
      params: { orderId: id },
    }).path,
  ).toBe(`/v1/billing/store-orders/${id}`);
});

it('[billing.store-contract-webhook-client-excluded] 回调禁止经客户端 JSON 构造器发送', () => {
  expect(() => toRequestInit(BILLING_REVENUECAT_WEBHOOK_ENDPOINT, { body: {} })).toThrow(
    /Provider/u,
  );
  expect(() =>
    toRequestInit(BILLING_REVENUECAT_WEBHOOK_ENDPOINT, { body: '{}', token: 'session' }),
  ).toThrow(/Provider/u);
});
