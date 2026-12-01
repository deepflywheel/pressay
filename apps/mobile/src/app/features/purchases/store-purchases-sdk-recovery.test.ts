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
}));
vi.mock('react-native-purchases', () => ({
  default: sdk,
  LOG_LEVEL: { ERROR: 'ERROR' },
  PRORATION_MODE: { DEFERRED: 6 },
  PURCHASES_ERROR_CODE: { RECEIPT_ALREADY_IN_USE_ERROR: '7' },
}));
const context: BillingStoreContext = {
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
  pendingOrderId: 'a60c748b-6700-4f06-9132-0ae23251aa1d',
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
  for (const m of Object.values(sdk)) m.mockReset();
  sdk.syncPurchases.mockResolvedValue(undefined);
  sdk.logIn.mockResolvedValue({});
});
it('[billing.store-history-sync] 同步 B 尚未完成的 Apple 购买前先绑定 B，且不发起支付', async () => {
  const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
  await adapter.bind({
    ...context,
    appUserId: '9368fc80-5992-4394-8f66-b00dbeee7b3b',
    pendingOrderId: undefined,
  });
  await adapter.bind(context);

  expect(sdk.logIn).toHaveBeenCalledWith(context.appUserId);
  expect(sdk.logIn.mock.invocationCallOrder[0]).toBeLessThan(
    sdk.syncPurchases.mock.invocationCallOrder[0]!,
  );
  expect(sdk.syncPurchases).toHaveBeenCalledTimes(1);
  expect(sdk.purchasePackage).not.toHaveBeenCalled();
  expect(sdk.restorePurchases).not.toHaveBeenCalled();
});
it.each(['ordinary', 'google'] as const)('不同步 %s 账号在绑定', async (kind) => {
  const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
  await adapter.bind(
    kind === 'ordinary'
      ? { ...context, pendingOrderId: undefined }
      : { ...context, store: 'google_play' },
  );

  expect(sdk.syncPurchases).not.toHaveBeenCalled();
});
it('保留供应商所有权拒绝无购买或恢复', async () => {
  const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
  sdk.syncPurchases.mockRejectedValue({ code: '7' });

  await expect(adapter.bind(context)).rejects.toMatchObject({ kind: 'conflict' });
  expect(sdk.purchasePackage).not.toHaveBeenCalled();
  expect(sdk.restorePurchases).not.toHaveBeenCalled();
});
