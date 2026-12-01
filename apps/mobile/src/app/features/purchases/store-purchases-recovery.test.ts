import { expect, it, vi } from 'vitest';
import type {
  BillingAccountView,
  BillingStoreContext,
  BillingStorePurchaseView,
} from '@pressay/contracts';
import { StorePurchases } from './store-purchases';
const account: BillingAccountView = {
  entitlement: { source: 'free', paidThrough: null },
  subscription: null,
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
};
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
  account,
};
function fixture() {
  let clock = 0;
  const sdk = {
    bind: vi.fn(),
    unbind: vi.fn(),
    products: vi.fn(async () => []),
    purchase: vi.fn(),
    restore: vi.fn(),
  };
  const api = {
    context: vi.fn(async () => context),
    account: vi.fn(async () => account),
    reconcile: vi.fn(async () => account),
    prepare: vi.fn(),
    purchase: vi.fn(
      async (): Promise<BillingStorePurchaseView> => ({
        id: context.pendingOrderId!,
        state: 'attention',
        expiresAt: '2026-11-10T14:53:44Z',
        account,
      }),
    ),
    outcome: vi.fn(),
  };
  const wait = vi.fn(async (ms: number) => {
    clock += ms;
  });
  const flow = new StorePurchases({
    sdk,
    api,
    wait,
    now: () => clock,
    uuid: () => 'unused',
    installation: async () => ({
      platform: 'ios',
      channel: 'apple',
      installer: null,
      development: true,
    }),
  });
  flow.setOwner('B');
  return { flow, sdk, api, wait, clock: () => clock };
}
it('[billing.store-history-refresh] 收到真实服务端结果后才允许 B 购买', async () => {
  const purchaseRecovery = fixture();
  purchaseRecovery.api.context
    .mockResolvedValueOnce(context)
    .mockResolvedValue({ ...context, pendingOrderId: undefined, canPurchase: true });
  purchaseRecovery.api.purchase
    .mockResolvedValueOnce({
      id: context.pendingOrderId!,
      state: 'attention',
      expiresAt: '2026-11-10T14:53:44Z',
      account,
    })
    .mockResolvedValue({
      id: context.pendingOrderId!,
      state: 'fulfilled',
      expiresAt: '2026-11-10T14:53:44Z',
      account,
    });
  await purchaseRecovery.flow.refresh();

  expect(purchaseRecovery.flow.getSnapshot()).toMatchObject({
    status: 'ready',
    context: { canPurchase: true },
  });
  expect(purchaseRecovery.wait).toHaveBeenCalledTimes(1);
  expect(purchaseRecovery.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseRecovery.api.outcome).not.toHaveBeenCalled();
});
it('保持未知支付在限定截止日期前受阻', async () => {
  const purchaseRecovery = fixture();
  await purchaseRecovery.flow.refresh();

  expect(purchaseRecovery.flow.getSnapshot()).toMatchObject({
    status: 'pending',
    context: { canPurchase: false, pendingOrderId: context.pendingOrderId },
  });
  expect(purchaseRecovery.clock()).toBe(30_000);
  expect(purchaseRecovery.api.context).toHaveBeenCalledTimes(1);
  expect(purchaseRecovery.api.purchase.mock.calls.length).toBeLessThanOrEqual(15);
  expect(purchaseRecovery.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseRecovery.api.outcome).not.toHaveBeenCalled();
});
it('切换账号后丢弃恢复结果', async () => {
  const purchaseRecovery = fixture();
  purchaseRecovery.wait.mockImplementationOnce(async () => {
    purchaseRecovery.flow.setOwner('C');
  });
  await purchaseRecovery.flow.refresh();

  expect(purchaseRecovery.flow.getSnapshot()).toMatchObject({
    status: 'idle',
    context: null,
    account: null,
  });
});
