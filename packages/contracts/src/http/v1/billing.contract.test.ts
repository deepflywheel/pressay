import { describe, expect, it } from 'vitest';

import { BILLING_OFFER_SCHEMA } from '../../common/billing.js';
import {
  CREATE_BILLING_ORDER_REQUEST_SCHEMA,
  CREATE_BILLING_PORTAL_SESSION_REQUEST_SCHEMA,
  GET_BILLING_ACCOUNT_RESPONSE_SCHEMA,
  GET_BILLING_ACCOUNT_REQUEST_SCHEMA,
  GET_BILLING_ORDER_RESPONSE_SCHEMA,
} from './billing.contract.js';

const requestId = '00000000-0000-4000-8000-000000000001';
const subscriptionId = '00000000-0000-4000-8000-000000000002';
const acceptance = { termsVersion: '2026-11', refundPolicyVersion: '2026-11', locale: 'en-US' };
const offer = {
  id: 'pressay-pro-month-v1',
  productId: 'pressay_pro',
  plan: 'pro',
  interval: 'month',
  intervalCount: 1,
  amountMinor: 1500,
  currency: 'USD',
  taxInclusive: true,
  purchaseMode: 'subscription',
};
const order = {
  id: requestId,
  offer,
  status: 'pending',
  checkoutState: 'preparing',
  checkoutUrl: null,
  checkoutExpiresAt: null,
  paidAt: null,
  serviceStartsAt: null,
  serviceEndsAt: null,
  refundedAmountMinor: 0,
  createdAt: '2026-11-01T00:00:00.000Z',
};

describe('Billing 购买边界', () => {
  it('billing-contract-order-authority: 客户端可核对账户、报价身份与法律确认，但不可指定订单归属', () => {
    const body = { requestId, offerId: offer.id, acceptance };

    expect(CREATE_BILLING_ORDER_REQUEST_SCHEMA.parse({ body })).toEqual({ body });
    const confirmed = { ...body, expectedUserId: subscriptionId };
    expect(CREATE_BILLING_ORDER_REQUEST_SCHEMA.parse({ body: confirmed })).toEqual({
      body: confirmed,
    });
    for (const extra of [
      { expectedUserId: 'invalid' },
      { amountMinor: 1 },
      { currency: 'EUR' },
      { providerPriceId: 'price_attacker' },
      { mode: 'payment' },
      { quantity: 2 },
      { returnUrl: 'https://attacker.example' },
      { userId: subscriptionId },
    ])
      expect(
        CREATE_BILLING_ORDER_REQUEST_SCHEMA.safeParse({ body: { ...body, ...extra } }).success,
      ).toBe(false);

    expect(
      CREATE_BILLING_ORDER_REQUEST_SCHEMA.safeParse({
        body: {
          ...body,
          acceptance: { ...acceptance, acceptedAt: '2020-01-01T00:00:00Z' },
        },
      }).success,
    ).toBe(false);
    expect(
      CREATE_BILLING_ORDER_REQUEST_SCHEMA.safeParse({ body: { ...body, requestId: 'not-a-uuid' } })
        .success,
    ).toBe(false);
  });

  it('billing-contract-offer-closed: 不扩张为一次性、其他币种或 Enterprise 商品', () => {
    expect(BILLING_OFFER_SCHEMA.parse(offer)).toEqual(offer);
    expect(BILLING_OFFER_SCHEMA.parse({ ...offer, taxInclusive: false }).taxInclusive).toBe(false);
    for (const override of [
      { purchaseMode: 'payment' },
      { currency: 'CNY' },
      { plan: 'enterprise' },
      { interval: 'week' },
      { intervalCount: 2 },
      { amountMinor: 0 },
      { amountMinor: 1.5 },
      { taxInclusive: 'automatic' },
    ])
      expect(BILLING_OFFER_SCHEMA.safeParse({ ...offer, ...override }).success).toBe(false);
  });

  it('billing-contract-stripe-management: Stripe 只通过 Portal 管理订阅', () => {
    const account = {
      entitlement: { source: 'free', paidThrough: null },
      subscription: null,
      purchasableOfferIds: [],
      switchableOfferIds: [],
      actions: ['open_portal'],
      availability: 'available',
    };

    expect(GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.safeParse(account).success).toBe(true);
    for (const action of [
      'switch_interval',
      'clear_scheduled_change',
      'cancel_at_period_end',
      'resume',
    ]) {
      expect(
        GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.safeParse({ ...account, actions: [action] }).success,
      ).toBe(false);
    }
  });

  it('billing-contract-portal-authority: Portal 不接受供应商 Customer 或任意回跳', () => {
    expect(
      CREATE_BILLING_PORTAL_SESSION_REQUEST_SCHEMA.parse({ body: { locale: 'zh-TW' } }),
    ).toEqual({ body: { locale: 'zh-TW' } });
    for (const extra of [
      { customerId: 'cus_foreign' },
      { returnUrl: 'https://attacker.example' },
    ]) {
      expect(
        CREATE_BILLING_PORTAL_SESSION_REQUEST_SCHEMA.safeParse({
          body: { locale: 'en-US', ...extra },
        }).success,
      ).toBe(false);
    }
  });
});

describe('Billing 响应兼容', () => {
  it('billing-contract-response-compatible: 旧消费者忽略新增响应字段并保留处理中状态', () => {
    expect(
      GET_BILLING_ORDER_RESPONSE_SCHEMA.parse({
        ...order,
        futureField: true,
        offer: { ...offer, futureField: true },
      }),
    ).toEqual(order);
    const account = {
      entitlement: { source: 'free', paidThrough: null },
      subscription: null,
      purchasableOfferIds: [offer.id],
      switchableOfferIds: [],
      actions: [],
      availability: 'available',
    };

    expect(GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse({ ...account, futureField: true })).toEqual(
      account,
    );
  });
});

it('待处理初始身份是可添加的，必须为本地 UUID', () => {
  const oldResponse = {
    entitlement: { source: 'free', paidThrough: null },
    subscription: null,
    purchasableOfferIds: [],
    switchableOfferIds: [],
    actions: [],
    availability: 'available',
  };

  expect(GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse(oldResponse)).toEqual(oldResponse);
  for (const pendingOrderId of [null, requestId]) {
    const response = { ...oldResponse, pendingOrderId };
    expect(GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse(response)).toEqual(response);
  }
  for (const pendingOrderId of [
    'cs_test_foreign',
    'in_foreign',
    'https://checkout.stripe.com/pay',
    '',
    1,
  ]) {
    expect(
      GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.safeParse({ ...oldResponse, pendingOrderId }).success,
    ).toBe(false);
  }
});

it('[billing.account-request-authority] 账号回收无法选择其他账号或通过请求字段订购', () => {
  expect(GET_BILLING_ACCOUNT_REQUEST_SCHEMA.parse({})).toEqual({});
  for (const input of [
    { query: { userId: subscriptionId } },
    { query: { pendingOrderId: requestId } },
    { params: { accountId: subscriptionId } },
    { body: { environment: 'live' } },
  ])
    expect(GET_BILLING_ACCOUNT_REQUEST_SCHEMA.safeParse(input).success).toBe(false);
});
