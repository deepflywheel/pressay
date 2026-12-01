import { expect, it } from 'vitest';
import { BILLING_STORE_CONTEXT_SCHEMA } from '../../common/billing.js';
it('reconciliation 完成是旧版服务器可选，验证时生效', () => {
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

  expect(BILLING_STORE_CONTEXT_SCHEMA.parse(context).reconciliationPending).toBeUndefined();
  const reconciliationPending = true;

  expect(
    BILLING_STORE_CONTEXT_SCHEMA.parse({ ...context, reconciliationPending }).reconciliationPending,
  ).toBe(reconciliationPending);
  expect(
    BILLING_STORE_CONTEXT_SCHEMA.safeParse({ ...context, reconciliationPending: 'invalid' })
      .success,
  ).toBe(false);
});
