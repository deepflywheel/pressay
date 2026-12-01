import { expect, it, vi } from 'vitest';
import type {
  BillingAccountView,
  BillingStoreContext,
  BillingStorePurchaseView,
} from '@pressay/contracts';
import { StorePurchaseError, StorePurchases, type StoreProduct } from './store-purchases';

const account: BillingAccountView = {
  entitlement: { source: 'free', paidThrough: null },
  subscription: null,
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
};
const paid: BillingAccountView = {
  ...account,
  entitlement: { source: 'pro', paidThrough: '2030-01-01T00:00:00.000Z' },
  storeSubscriptions: [
    {
      id: 'cc3f6c46-aafc-419f-bcbf-a0975c450dd8',
      provider: 'apple',
      interval: 'month',
      productId: 'pressay_pro_monthly_v1',
      basePlanId: null,
      status: 'active',
      autoRenews: true,
      accessExpiresAt: '2030-01-01T00:00:00.000Z',
      managementUrl: null,
      canSwitchInterval: false,
    },
  ],
};
const product: StoreProduct = {
  key: 'monthly',
  productId: 'pressay_pro_monthly_v1',
  basePlanId: null,
  interval: 'month',
  price: 15,
  priceString: '$15.00',
  currencyCode: 'USD',
};
const context: BillingStoreContext = {
  appUserId: '8c063273-845d-4b88-b839-b08ca291d513',
  sdkPublicKey: 'appl_public',
  store: 'apple',
  environment: 'sandbox',
  entitlementId: 'pro',
  offeringId: 'default',
  products: [product],
  termsVersion: 'v1',
  refundPolicyVersion: 'v1',
  canPurchase: true,
  account,
};
const intent: BillingStorePurchaseView = {
  id: 'c6c77b8c-af1e-4b7a-938f-d65d55a85484',
  state: 'prepared',
  expiresAt: '2030-01-01T00:00:00.000Z',
  account,
};
function fixture() {
  let clock = 0;
  let requests = 0;
  const sdk = {
    bind: vi.fn().mockResolvedValue(undefined),
    unbind: vi.fn().mockResolvedValue(undefined),
    products: vi.fn().mockResolvedValue([product]),
    purchase: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn().mockResolvedValue(true),
  };
  const api = {
    context: vi.fn().mockResolvedValue(context),
    prepare: vi.fn().mockResolvedValue(intent),
    outcome: vi.fn().mockResolvedValue({ ...intent, state: 'pending' }),
    purchase: vi.fn().mockResolvedValue({ ...intent, state: 'fulfilled', account: paid }),
    reconcile: vi.fn().mockResolvedValue(account),
    account: vi.fn().mockResolvedValue(paid),
  };
  const installation = vi
    .fn()
    .mockResolvedValue({ platform: 'ios', channel: 'apple', installer: null, development: true });
  const flow = new StorePurchases({
    sdk,
    api,
    installation,
    uuid: () => `64590fea-44f1-4c52-ac67-${String(++requests).padStart(12, '0')}`,
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
  });
  flow.setOwner('account-a');
  return {
    flow,
    sdk,
    api,
    installation,
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
  };
}

async function pendingFixture() {
  const purchaseSession = fixture();
  purchaseSession.api.context.mockResolvedValue({
    ...context,
    canPurchase: false,
    pendingOrderId: intent.id,
    resumablePurchase: { id: intent.id, productId: product.productId, basePlanId: null },
  });
  purchaseSession.api.purchase.mockResolvedValue({ ...intent, state: 'pending' });
  purchaseSession.api.outcome.mockResolvedValue({
    ...intent,
    state: 'pending',
    attemptId: '3213dc85-f415-4c0b-9744-c7e6c397c751',
  });
  await purchaseSession.flow.refresh();
  return purchaseSession;
}
it('刷新永不启动支付；明确续订绑定和索赔后再购买原版产品', async () => {
  const purchaseSession = await pendingFixture();

  expect(purchaseSession.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseSession.api.outcome).not.toHaveBeenCalled();
  purchaseSession.api.purchase.mockResolvedValue({ ...intent, state: 'fulfilled', account: paid });
  await purchaseSession.flow.resume();

  expect(purchaseSession.api.prepare).not.toHaveBeenCalled();
  expect(purchaseSession.api.outcome).toHaveBeenCalledExactlyOnceWith(
    'account-a',
    intent.id,
    'resume',
  );
  expect(purchaseSession.sdk.purchase).toHaveBeenCalledExactlyOnceWith(product, null);
  expect(purchaseSession.sdk.bind.mock.invocationCallOrder.at(-1)!).toBeLessThan(
    purchaseSession.api.outcome.mock.invocationCallOrder[0]!,
  );
  expect(purchaseSession.api.outcome.mock.invocationCallOrder[0]!).toBeLessThan(
    purchaseSession.sdk.purchase.mock.invocationCallOrder[0]!,
  );
  expect(purchaseSession.flow.getSnapshot().status).toBe('complete');
});
it.each(['cancelled', 'rejected', 'pending', 'unavailable'] as const)(
  '继续 %s，保留原待处理项，标记结果',
  async (kind) => {
    const purchaseSession = await pendingFixture();
    purchaseSession.sdk.purchase.mockRejectedValue(new StorePurchaseError(kind));
    await purchaseSession.flow.resume();

    expect(purchaseSession.api.outcome).toHaveBeenLastCalledWith(
      'account-a',
      intent.id,
      kind === 'cancelled' || kind === 'rejected'
        ? 'cancelled'
        : kind === 'pending'
          ? 'pending'
          : 'unknown',
      '3213dc85-f415-4c0b-9744-c7e6c397c751',
    );
    expect(purchaseSession.flow.getSnapshot()).toMatchObject({
      status: 'pending',
      context: { canPurchase: false },
    });
    expect(purchaseSession.api.prepare).not.toHaveBeenCalled();
  },
);
it('支付表因提供者或服务器故障而无法加载', async () => {
  const purchaseSession = await pendingFixture();
  purchaseSession.api.outcome.mockRejectedValue(new Error('offline'));
  await purchaseSession.flow.resume();

  expect(purchaseSession.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseSession.flow.getSnapshot().status).toBe('pending');
});
it('已确认支付无需打开新支付表单', async () => {
  const purchaseSession = await pendingFixture();
  purchaseSession.api.outcome.mockResolvedValue({ ...intent, state: 'fulfilled', account: paid });
  purchaseSession.api.purchase.mockResolvedValue({ ...intent, state: 'fulfilled', account: paid });
  await purchaseSession.flow.resume();

  expect(purchaseSession.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseSession.flow.getSnapshot().status).toBe('complete');
});
it('双击确认并购买一次', async () => {
  const purchaseSession = await pendingFixture();
  purchaseSession.sdk.purchase.mockRejectedValue(new StorePurchaseError('pending'));
  await Promise.all([purchaseSession.flow.resume(), purchaseSession.flow.resume()]);

  expect(purchaseSession.sdk.purchase).toHaveBeenCalledTimes(1);
  expect(purchaseSession.api.outcome.mock.calls.filter((c) => c[2] === 'resume')).toHaveLength(1);
});
it('绑定期间账号切换无法声称或购买 under 下一账号', async () => {
  const purchaseSession = await pendingFixture();
  purchaseSession.sdk.bind.mockImplementationOnce(async () => {
    purchaseSession.flow.setOwner('B');
  });
  await purchaseSession.flow.resume();

  expect(purchaseSession.api.outcome).not.toHaveBeenCalled();
  expect(purchaseSession.sdk.purchase).not.toHaveBeenCalled();
  expect(purchaseSession.flow.getSnapshot().context).toBeNull();
});
it.each(['google', 'missing-product', 'old-server'] as const)('不支持 %s 恢复', async (mode) => {
  const purchaseSession = fixture();
  purchaseSession.api.context.mockResolvedValue({
    ...context,
    canPurchase: false,
    ...(mode !== 'old-server'
      ? { resumablePurchase: { id: intent.id, productId: product.productId, basePlanId: null } }
      : {}),
    ...(mode === 'google' ? { store: 'google_play' } : {}),
  });
  if (mode === 'google')
    purchaseSession.installation.mockResolvedValue({
      platform: 'android',
      channel: 'play',
      installer: 'com.android.vending',
      development: true,
    });
  if (mode === 'missing-product') purchaseSession.sdk.products.mockResolvedValue([]);
  await purchaseSession.flow.refresh();
  await purchaseSession.flow.resume();

  expect(purchaseSession.api.outcome).not.toHaveBeenCalled();
  expect(purchaseSession.sdk.purchase).not.toHaveBeenCalled();
});
