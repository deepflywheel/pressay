import { beforeEach, expect, it, vi } from 'vitest';
import type { BillingStoreContext } from '@pressay/contracts';
const sdk = vi.hoisted(() => ({
  configure: vi.fn(),
  setLogLevel: vi.fn(),
  setLogHandler: vi.fn(),
  logIn: vi.fn(),
  syncPurchases: vi.fn(),
  purchasePackage: vi.fn(),
  restorePurchases: vi.fn(),
  getOfferings: vi.fn(),
  isAnonymous: vi.fn(),
  logOut: vi.fn(),
}));
vi.mock('react-native-purchases', () => ({
  default: sdk,
  LOG_LEVEL: { ERROR: 'ERROR' },
  PRORATION_MODE: { DEFERRED: 6 },
  PURCHASES_ERROR_CODE: { PAYMENT_PENDING_ERROR: '20' },
}));
const account = {
  entitlement: { source: 'free' as const, paidThrough: null },
  subscription: null,
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: [],
  availability: 'available' as const,
};
const id = 'a60c748b-6700-4f06-9132-0ae23251aa1d';
const productId = 'pressay_pro_monthly_v1';
const context: BillingStoreContext = {
  appUserId: '71fa575b-f2e5-4492-bd0b-5ddbf03ca54d',
  sdkPublicKey: 'appl_public',
  store: 'apple',
  environment: 'sandbox',
  entitlementId: 'pro',
  offeringId: 'default',
  products: [{ productId, basePlanId: null, interval: 'month' }],
  termsVersion: '1',
  refundPolicyVersion: '1',
  canPurchase: false,
  pendingOrderId: id,
  resumablePurchase: { id, productId, basePlanId: null },
  account,
};
const pack = {
  identifier: '$rc_monthly',
  product: {
    identifier: productId,
    title: 'Pro',
    subscriptionPeriod: 'P1M',
    price: 118,
    priceString: 'HK$118.00',
    currencyCode: 'HKD',
  },
};
beforeEach(() => {
  vi.resetModules();
  for (const m of Object.values(sdk)) m.mockReset();
  sdk.getOfferings.mockResolvedValue({ all: { default: { availablePackages: [pack] } } });
  sdk.syncPurchases.mockResolvedValue(undefined);
  sdk.logIn.mockResolvedValue({});
  sdk.isAnonymous.mockResolvedValue(true);
  sdk.purchasePackage.mockRejectedValue({ code: '20' });
});
async function fixture() {
  const { storePurchasesSdk } = await import('./store-purchases-sdk');
  const { StorePurchases } = await import('./store-purchases');
  let clock = 0;
  const intent = { id, state: 'pending' as const, expiresAt: '2030-01-01T00:00:00.000Z', account };
  const api = {
    context: vi.fn(async () => context),
    account: vi.fn(async () => account),
    reconcile: vi.fn(async () => account),
    prepare: vi.fn(),
    purchase: vi.fn(async () => intent),
    outcome: vi.fn(async () => ({ ...intent, attemptId: '3213dc85-f415-4c0b-9744-c7e6c397c751' })),
  };
  const flow = new StorePurchases({
    sdk: storePurchasesSdk,
    api,
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
    uuid: () => id,
    installation: async () => ({
      platform: 'ios',
      channel: 'apple',
      installer: null,
      development: true,
    }),
  });
  flow.setOwner('B');
  await flow.refresh();
  return { flow, api };
}
it('实时适配器重新绑定、刷新、清除包处理程序前进行显式继续', async () => {
  const { flow, api } = await fixture();
  await flow.resume();

  expect(sdk.getOfferings).toHaveBeenCalledTimes(2);
  expect(sdk.purchasePackage).toHaveBeenCalledExactlyOnceWith(pack);
  expect(api.outcome).toHaveBeenLastCalledWith(
    'B',
    id,
    'pending',
    '3213dc85-f415-4c0b-9744-c7e6c397c751',
  );
});
it('同意后高亮内容更改无声明或启动支付', async () => {
  const { flow, api } = await fixture();
  sdk.getOfferings.mockResolvedValue({
    all: {
      default: {
        availablePackages: [
          { ...pack, product: { ...pack.product, price: 128, priceString: 'HK$128.00' } },
        ],
      },
    },
  });
  await flow.resume();

  expect(sdk.purchasePackage).not.toHaveBeenCalled();
  expect(api.outcome).not.toHaveBeenCalled();
  expect(flow.getSnapshot().products[0]?.priceString).toBe('HK$128.00');
});
