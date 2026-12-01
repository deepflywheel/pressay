import { expect, it } from 'vitest';
import { BILLING_STORE_CONTEXT_SCHEMA } from '../../common/billing.js';
it('[billing.store-history-context] 未完成的购买身份对于旧服务器是可选的，并在存在时验证', () => {
  const context = {
    appUserId: '71fa575b-f2e5-4492-bd0b-5ddbf03ca54d',
    sdkPublicKey: 'appl_public',
    store: 'apple',
    environment: 'sandbox',
    entitlementId: 'pro',
    offeringId: 'default',
    products: [],
    termsVersion: '1',
    refundPolicyVersion: '1',
    canPurchase: false,
    account: {
      entitlement: { source: 'free', paidThrough: null },
      subscription: null,
      purchasableOfferIds: [],
      switchableOfferIds: [],
      actions: [],
      availability: 'available',
    },
  };

  expect(BILLING_STORE_CONTEXT_SCHEMA.parse(context).pendingOrderId).toBeUndefined();
  const pendingOrderId = 'a60c748b-6700-4f06-9132-0ae23251aa1d';

  expect(BILLING_STORE_CONTEXT_SCHEMA.parse({ ...context, pendingOrderId }).pendingOrderId).toBe(
    pendingOrderId,
  );
  expect(
    BILLING_STORE_CONTEXT_SCHEMA.safeParse({ ...context, pendingOrderId: 'invalid' }).success,
  ).toBe(false);
});
