import { expect, it, vi } from 'vitest';
import type { BillingAccountView, BillingStoreContext } from '@pressay/contracts';
import { StorePurchases } from './store-purchases';

const account: BillingAccountView = {
  entitlement: { source: 'pro', paidThrough: '2030-01-01T00:00:00.000Z' },
  subscription: null,
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
  storeSubscriptions: [
    {
      id: 'current',
      provider: 'apple',
      interval: 'year',
      productId: 'pressay_pro_yearly_v1',
      basePlanId: null,
      status: 'active',
      autoRenews: true,
      accessExpiresAt: '2030-01-01T00:00:00.000Z',
      managementUrl: null,
      canSwitchInterval: false,
    },
  ],
};
const cancelled: BillingAccountView = {
  ...account,
  storeSubscriptions: [{ ...account.storeSubscriptions![0]!, autoRenews: false }],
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
    context: vi.fn(async (): Promise<BillingStoreContext> => context),
    account: vi.fn(async () => account),
    reconcile: vi.fn(async () => account),
    prepare: vi.fn(),
    purchase: vi.fn(),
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
  flow.setOwner('A');
  return { flow, sdk, api, wait, clock: () => clock };
}
it('pressay-rf-2026-11-12-renewal-refresh 等待接受及尚未变化的快照过去，直到续订取消并保留 Pro', async () => {
  const purchaseRefresh = fixture();
  purchaseRefresh.api.context
    .mockResolvedValueOnce(context)
    .mockResolvedValueOnce({ ...context, reconciliationPending: true })
    .mockResolvedValueOnce({ ...context, reconciliationPending: true })
    .mockResolvedValue({ ...context, reconciliationPending: false, account: cancelled });
  await purchaseRefresh.flow.refresh(true);

  expect(purchaseRefresh.wait).toHaveBeenCalledTimes(2);
  expect(purchaseRefresh.flow.getSnapshot()).toMatchObject({
    status: 'ready',
    account: { entitlement: { source: 'pro' }, storeSubscriptions: [{ autoRenews: false }] },
  });
  expect(purchaseRefresh.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseRefresh.api.outcome).not.toHaveBeenCalled();
});
it('已完成未更改的订阅有效，不等待虚假取消', async () => {
  const purchaseRefresh = fixture();
  purchaseRefresh.api.context.mockResolvedValue({ ...context, reconciliationPending: false });
  await purchaseRefresh.flow.refresh(true);

  expect(purchaseRefresh.wait).not.toHaveBeenCalled();
  expect(purchaseRefresh.flow.getSnapshot().status).toBe('ready');
  expect(purchaseRefresh.flow.getSnapshot().account?.storeSubscriptions?.[0]?.autoRenews).toBe(
    true,
  );
});
it('保持延迟复核待处理至 30 秒，不超出上下文速率限制', async () => {
  const purchaseRefresh = fixture();
  purchaseRefresh.api.context.mockResolvedValue({ ...context, reconciliationPending: true });
  await purchaseRefresh.flow.refresh(true);

  expect(purchaseRefresh.clock()).toBe(30_000);
  expect(purchaseRefresh.flow.getSnapshot().status).toBe('pending');
  expect(purchaseRefresh.api.context.mock.calls.length).toBeLessThanOrEqual(10);
  expect(purchaseRefresh.flow.getSnapshot().account?.entitlement.source).toBe('pro');
});
it('管理回滚期间保留后续刷新及其最新状态', async () => {
  const purchaseRefresh = fixture();
  let release!: (value: BillingAccountView) => void;
  purchaseRefresh.api.reconcile.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const first = purchaseRefresh.flow.refresh();
  await vi.waitFor(() => expect(purchaseRefresh.api.reconcile).toHaveBeenCalledTimes(1));
  await purchaseRefresh.flow.refresh(true);
  await purchaseRefresh.flow.refresh(true);
  purchaseRefresh.api.context
    .mockResolvedValueOnce(context)
    .mockResolvedValue({ ...context, account: cancelled });
  release(account);
  await first;

  expect(purchaseRefresh.api.reconcile).toHaveBeenCalledTimes(2);
  expect(purchaseRefresh.flow.getSnapshot().account?.storeSubscriptions?.[0]?.autoRenews).toBe(
    false,
  );
});
it('账号切换丢弃了排队的管理刷新及所有先前结果', async () => {
  const purchaseRefresh = fixture();
  let release!: (value: BillingAccountView) => void;
  purchaseRefresh.api.reconcile.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const first = purchaseRefresh.flow.refresh();
  await vi.waitFor(() => expect(purchaseRefresh.api.reconcile).toHaveBeenCalledTimes(1));
  await purchaseRefresh.flow.refresh(true);
  purchaseRefresh.flow.setOwner('B');
  release(account);
  await first;

  expect(purchaseRefresh.flow.getSnapshot()).toMatchObject({ status: 'idle', account: null });
  expect(purchaseRefresh.api.reconcile).toHaveBeenCalledTimes(1);
});
it('账号切换期间无法发布旧订阅', async () => {
  const purchaseRefresh = fixture();
  purchaseRefresh.api.context.mockResolvedValue({ ...context, reconciliationPending: true });
  purchaseRefresh.wait.mockImplementationOnce(async () => {
    purchaseRefresh.flow.setOwner('B');
  });
  await purchaseRefresh.flow.refresh(true);

  expect(purchaseRefresh.flow.getSnapshot()).toMatchObject({ status: 'idle', account: null });
});
it('旧服务器无完成元数据仍保持兼容刷新行为', async () => {
  const purchaseRefresh = fixture();
  await purchaseRefresh.flow.refresh();

  expect(purchaseRefresh.flow.getSnapshot().status).toBe('ready');
  expect(purchaseRefresh.wait).not.toHaveBeenCalled();
});
