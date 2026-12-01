import { beforeEach, expect, it, vi } from 'vitest';
import type { BillingStoreContext } from '@pressay/contracts';

const sdk = vi.hoisted(() => ({
  configure: vi.fn(),
  setLogLevel: vi.fn(),
  setLogHandler: vi.fn(),
  getOfferings: vi.fn(),
  purchaseSubscriptionOption: vi.fn(),
}));
vi.mock('react-native-purchases', () => ({
  default: sdk,
  LOG_LEVEL: { ERROR: 'ERROR' },
  PRORATION_MODE: { DEFERRED: 6 },
  PURCHASES_ERROR_CODE: { PRODUCT_ALREADY_PURCHASED_ERROR: '6' },
}));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: { hasPlaySubscription: vi.fn().mockResolvedValue(false) },
}));
const option = {
  id: 'monthly',
  isBasePlan: true,
  isPrepaid: false,
  installmentsInfo: null,
  fullPricePhase: { price: { amountMicros: 15000000, formatted: '$15.00', currencyCode: 'USD' } },
};
const context: BillingStoreContext = {
  appUserId: '71fa575b-f2e5-4492-bd0b-5ddbf03ca54d',
  sdkPublicKey: 'goog_public',
  store: 'google_play',
  environment: 'sandbox',
  entitlementId: 'pro',
  offeringId: 'default',
  products: [{ productId: 'pressay_pro', basePlanId: 'monthly', interval: 'month' }],
  termsVersion: '1',
  refundPolicyVersion: '1',
  canPurchase: true,
  account: {
    entitlement: { source: 'free', paidThrough: null },
    subscription: null,
    purchasableOfferIds: [],
    switchableOfferIds: [],
    actions: [],
    availability: 'available',
  },
};
beforeEach(() => {
  vi.resetModules();
  for (const mock of Object.values(sdk)) mock.mockReset();
  sdk.getOfferings.mockResolvedValue({
    all: {
      default: {
        availablePackages: [
          {
            identifier: '$rc_monthly',
            product: {
              identifier: 'pressay_pro:monthly',
              title: 'Pressay Pro',
              subscriptionPeriod: 'P1M',
              subscriptionOptions: [option],
            },
          },
        ],
      },
    },
  });
});
it('[billing.google-owned-rejection] Google 已拥有商品属于本次新购的明确拒绝', async () => {
  const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
  await adapter.bind(context);
  const [product] = await adapter.products(context);
  sdk.purchaseSubscriptionOption.mockRejectedValue({ code: '6', message: '供应商原始消息' });

  await expect(adapter.purchase(product!, null)).rejects.toMatchObject({
    kind: 'rejected',
    sdkCode: '6',
  });
});
