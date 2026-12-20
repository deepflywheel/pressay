import { describe, expect, it, vi } from 'vitest';
import type {
  BillingAccountView,
  BillingStoreContext,
  BillingStorePurchaseView,
} from '@pressay/contracts';
import {
  purchaseChannel,
  StorePurchaseError,
  StorePurchases,
  type StoreProduct,
} from './store-purchases';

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
function fixture(markers = new Map<string, string>()) {
  let clock = 0;
  let requests = 0;
  const sdk = {
    bind: vi.fn().mockResolvedValue(undefined),
    unbind: vi.fn().mockResolvedValue(undefined),
    products: vi.fn().mockResolvedValue([product]),
    purchase: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn().mockResolvedValue(true),
  };
  const checkOwnership = vi.fn().mockResolvedValue(undefined);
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
  const playCancellation = {
    read: vi.fn(async (token: string) => markers.get(token) ?? null),
    remember: vi.fn(async (token: string, id: string) => {
      markers.set(token, id);
    }),
    clear: vi.fn((token: string, id: string) => markers.get(token) === id && markers.delete(token)),
  };
  const flow = new StorePurchases({
    playCancellation,
    sdk: {
      ...sdk,
      async purchase(item, replacement, beforeLaunch) {
        if (beforeLaunch) await checkOwnership();
        beforeLaunch?.();
        await sdk.purchase(item, replacement);
      },
    },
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
    playCancellation,
    flow,
    checkOwnership,
    sdk,
    api,
    installation,
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
  };
}

describe('store purchase routing', () => {
  it.each([
    ['ios', 'apple', null, false, 'apple'],
    ['android', 'website', 'com.android.vending', false, 'website'],
    ['android', 'play', 'com.android.vending', false, 'google_play'],
    ['android', 'play', null, false, 'unavailable'],
    ['android', 'play', 'com.android.packageinstaller', false, 'unavailable'],
    ['android', 'play', null, true, 'google_play'],
    ['android', 'unknown', 'com.android.vending', true, 'unavailable'],
  ])('路由 %s / %s / %s / dev=%s 到 %s', (platform, channel, installer, development, expected) => {
    expect(purchaseChannel({ platform, channel, installer, development })).toBe(expected);
  });
});
describe('store purchase ownership and confirmation', () => {
  it('pressay-rf-2026-11-07 响应丢失后可重试已过期的准备步骤，无需重启或退出账号', async () => {
    const { flow, sdk, api, advance } = fixture();
    api.prepare
      .mockRejectedValueOnce(new Error('preparation response lost'))
      .mockResolvedValueOnce({
        ...intent,
        state: 'expired',
        expiresAt: new Date(900_000).toISOString(),
      });
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('error');
    expect(sdk.purchase).not.toHaveBeenCalled();
    advance(900_001);
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('complete');
    expect(sdk.purchase).toHaveBeenCalledTimes(1);
    const requests = api.prepare.mock.calls.map((call) => call[1]);

    expect(requests).toHaveLength(3);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toEqual({ ...requests[0], requestId: expect.any(String) });
    expect(requests[2]!.requestId).not.toBe(requests[0]!.requestId);
  });
  it.each(['pending', 'attention'] as const)('不替换歧义的%s 准备后丢失的响应', async (state) => {
    const { flow, sdk, api, advance } = fixture();
    api.prepare
      .mockRejectedValueOnce(new Error('preparation response lost'))
      .mockResolvedValue({ ...intent, state });
    api.purchase.mockResolvedValue({ ...intent, state });
    await flow.refresh();
    await flow.buy(product.key, 'en-US');
    advance(900_001);
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');
    expect(sdk.purchase).not.toHaveBeenCalled();
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(api.prepare.mock.calls[1]![1]).toEqual(api.prepare.mock.calls[0]![1]);
  });
  it('SDK 已启动时不会替换过期的支付意图', async () => {
    const { flow, sdk, api } = fixture();
    sdk.purchase.mockRejectedValueOnce(new StorePurchaseError('unavailable'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');
    api.prepare.mockResolvedValue({ ...intent, state: 'expired' });
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');
    expect(sdk.purchase).toHaveBeenCalledTimes(1);
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(api.prepare.mock.calls[1]![1]).toEqual(api.prepare.mock.calls[0]![1]);
  });
  it('每次购买操作最多尝试替换一次已过期的准备状态', async () => {
    const { flow, sdk, api } = fixture();
    api.prepare.mockResolvedValue({ ...intent, state: 'expired' });
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(api.prepare.mock.calls.length).toBeLessThanOrEqual(2);
    expect(sdk.purchase).not.toHaveBeenCalled();
    expect(flow.getSnapshot().status).toBe('pending');
  });
  it('持续法律接受前开店，仅在服务器完成之后才授予成功', async () => {
    const { flow, sdk, api } = fixture();
    await flow.refresh();

    expect(sdk.bind).toHaveBeenCalledWith(context);

    await flow.buy(product.key, 'zh-TW');

    expect(api.prepare).toHaveBeenCalledWith(
      'account-a',
      expect.objectContaining({
        acceptance: { termsVersion: 'v1', refundPolicyVersion: 'v1', locale: 'zh-TW' },
      }),
    );
    expect(api.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      sdk.purchase.mock.invocationCallOrder[0]!,
    );
    expect(api.outcome).toHaveBeenCalledWith('account-a', intent.id, 'started');
    expect(api.outcome.mock.invocationCallOrder[0]).toBeLessThan(
      sdk.purchase.mock.invocationCallOrder[0]!,
    );
    expect(flow.getSnapshot().status).toBe('complete');
    expect(flow.getSnapshot().context?.canPurchase).toBe(false);
  });
  it('永不打开商店若服务器拒绝准备', async () => {
    const { flow, sdk, api } = fixture();
    api.prepare.mockRejectedValue(new Error('conflict'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(sdk.purchase).not.toHaveBeenCalled();
    expect(flow.getSnapshot().status).toBe('error');
  });
  it('切换计划因离线准备失败而未显示支付处理', async () => {
    const { flow, sdk, api } = fixture();
    const annual: StoreProduct = {
      ...product,
      key: 'annual',
      productId: 'pressay_pro_yearly_v1',
      interval: 'year',
      price: 119.99,
      priceString: '$119.99',
    };
    api.context.mockResolvedValue({ ...context, products: [product, annual] });
    sdk.products.mockResolvedValue([product, annual]);
    api.prepare.mockRejectedValueOnce(new TypeError('Network request failed'));
    const statuses: string[] = [];
    flow.subscribe(() => statuses.push(flow.getSnapshot().status));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('error');

    await flow.buy(annual.key, 'en-US');

    expect(statuses).not.toContain('pending');
    expect(flow.getSnapshot().status).toBe('complete');
    expect(api.prepare).toHaveBeenCalledTimes(2);
    const [failed, switched] = api.prepare.mock.calls.map((call) => call[1]);

    expect(failed).toMatchObject({ productId: product.productId });
    expect(switched).toMatchObject({ productId: annual.productId });
    expect(switched!.requestId).not.toBe(failed!.requestId);
    expect(sdk.purchase).toHaveBeenCalledTimes(1);
    expect(sdk.purchase).toHaveBeenCalledWith(annual, null);
  });
  it('切换计划时保持原产品锁定，但商店表打开后结果未知', async () => {
    const { flow, sdk, api } = fixture();
    const annual: StoreProduct = {
      ...product,
      key: 'annual',
      productId: 'pressay_pro_yearly_v1',
      interval: 'year',
    };
    api.context.mockResolvedValue({ ...context, products: [product, annual] });
    sdk.products.mockResolvedValue([product, annual]);
    sdk.purchase.mockRejectedValueOnce(new StorePurchaseError('unavailable'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');

    await flow.buy(annual.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');
    expect(api.prepare).toHaveBeenCalledTimes(1);
    expect(sdk.purchase).toHaveBeenCalledTimes(1);
  });
  it('打开一个用于明确周期变更的全新商店操作流程', async () => {
    const { flow, sdk, api, installation } = fixture();
    const monthly = { ...product, productId: 'pressay_pro', basePlanId: 'monthly' };
    const annual = { ...monthly, key: 'annual', basePlanId: 'annual', interval: 'year' as const };
    const subscription = {
      ...paid.storeSubscriptions![0]!,
      provider: 'google_play' as const,
      productId: monthly.productId,
      basePlanId: monthly.basePlanId,
      canSwitchInterval: true,
    };
    const googlePaid = { ...paid, storeSubscriptions: [subscription] };
    installation.mockResolvedValue({
      platform: 'android',
      channel: 'play',
      installer: 'com.android.vending',
      development: false,
    });
    api.context.mockResolvedValue({
      ...context,
      store: 'google_play',
      products: [monthly, annual],
    });
    sdk.products.mockResolvedValue([monthly, annual]);
    api.purchase.mockResolvedValue({ ...intent, state: 'fulfilled', account: googlePaid });
    await flow.refresh();
    await flow.buy(monthly.key, 'en-US');
    await flow.buy(annual.key, 'en-US', subscription);

    expect(sdk.purchase).toHaveBeenCalledTimes(2);
    expect(sdk.purchase).toHaveBeenLastCalledWith(annual, subscription);
    expect(api.prepare.mock.calls[0]?.[1].requestId).not.toBe(
      api.prepare.mock.calls[1]?.[1].requestId,
    );
    expect(flow.getSnapshot().status).toBe('complete');
  });
  it('停止在 30 秒后不再处理 SDK 完成作为已支付', async () => {
    const { flow, api } = fixture();
    api.purchase.mockResolvedValue({ ...intent, state: 'pending' });
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(api.purchase).toHaveBeenCalledTimes(15);
    expect(flow.getSnapshot().status).toBe('pending');
    expect(flow.getSnapshot().account?.entitlement.source).toBe('free');
  });
  it('未在模糊购买错误后调用 SDK 两次', async () => {
    const { flow, sdk } = fixture();
    sdk.purchase.mockRejectedValue(new StorePurchaseError('unavailable'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');

    await flow.buy(product.key, 'en-US');

    expect(sdk.purchase).toHaveBeenCalledTimes(1);
    expect(flow.getSnapshot().status).toBe('complete');
  });
  it('包含 reconciliation 时间在 30 秒确认预算中', async () => {
    const { flow, api, advance } = fixture();
    await flow.refresh();
    api.reconcile.mockImplementationOnce(async () => {
      advance(30_000);
      return account;
    });
    await flow.buy(product.key, 'en-US');

    expect(api.reconcile).toHaveBeenLastCalledWith('account-a', 30_000);
    expect(api.purchase).not.toHaveBeenCalled();
    expect(flow.getSnapshot().status).toBe('pending');
  });
  it('保持成功 SDK 购买待处理，reconciliation 超时未重写 SDK 结果', async () => {
    const { flow, api } = fixture();
    await flow.refresh();
    api.reconcile.mockRejectedValueOnce(new Error('timeout'));
    await flow.buy(product.key, 'en-US');

    expect(api.outcome).toHaveBeenCalledTimes(1);
    expect(api.outcome).toHaveBeenCalledWith('account-a', intent.id, 'started');
    expect(flow.getSnapshot().status).toBe('pending');
  });
  it('保持取消静默，仅在持久取消后启动新意图', async () => {
    const { flow, sdk, api } = fixture();
    sdk.purchase.mockRejectedValueOnce(new StorePurchaseError('cancelled'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('ready');
    expect(flow.getSnapshot().error).toBeNull();

    await flow.buy(product.key, 'en-US');

    expect(api.outcome).toHaveBeenCalledWith('account-a', intent.id, 'cancelled');
    expect(api.prepare.mock.calls[0]?.[1].requestId).not.toBe(
      api.prepare.mock.calls[1]?.[1].requestId,
    );
  });
  it('pressay-rf-2026-11-06-3 商品被商店拒绝后结束原尝试，刷新后允许新的购买意图', async () => {
    const { flow, sdk, api } = fixture();
    sdk.purchase.mockRejectedValueOnce(new StorePurchaseError('rejected'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('error');
    expect(flow.getSnapshot().error).toMatchObject({ kind: 'rejected' });
    expect(api.outcome).toHaveBeenLastCalledWith('account-a', intent.id, 'cancelled');
    expect(api.purchase).not.toHaveBeenCalled();
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(sdk.purchase).toHaveBeenCalledTimes(2);
    expect(api.prepare.mock.calls[0]?.[1].requestId).not.toBe(
      api.prepare.mock.calls[1]?.[1].requestId,
    );
    expect(flow.getSnapshot().status).toBe('complete');
  });
  it('pressay-rf-2026-11-06-3 确认已知的商品拒绝失败时保留原购买意图', async () => {
    const { flow, sdk, api } = fixture();
    sdk.purchase.mockRejectedValueOnce(new StorePurchaseError('rejected'));
    api.outcome
      .mockResolvedValueOnce({ ...intent, state: 'pending' })
      .mockRejectedValueOnce(new Error('offline'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');
    api.prepare.mockResolvedValueOnce({ ...intent, state: 'attention' });
    await flow.buy(product.key, 'en-US');

    expect(sdk.purchase).toHaveBeenCalledTimes(1);

    await flow.refresh();

    expect(api.outcome).toHaveBeenLastCalledWith('account-a', intent.id, 'cancelled');
    expect(flow.getSnapshot().status).toBe('ready');
  });
  it('当耐用性启动确认失败时，不打开商店', async () => {
    const { flow, sdk, api } = fixture();
    api.outcome.mockRejectedValueOnce(new Error('offline'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(sdk.purchase).not.toHaveBeenCalled();

    await flow.buy(product.key, 'en-US');

    expect(api.prepare.mock.calls[0]?.[1]).toEqual(api.prepare.mock.calls[1]?.[1]);
    expect(sdk.purchase).toHaveBeenCalledTimes(1);
  });
  it('重试失败取消确认前允许另一笔购买', async () => {
    const { flow, sdk, api } = fixture();
    sdk.purchase.mockRejectedValueOnce(new StorePurchaseError('cancelled'));
    api.outcome
      .mockResolvedValueOnce({ ...intent, state: 'pending' })
      .mockRejectedValueOnce(new Error('offline'));
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(flow.getSnapshot().status).toBe('pending');

    await flow.refresh();

    expect(api.outcome).toHaveBeenLastCalledWith('account-a', intent.id, 'cancelled');
    expect(flow.getSnapshot().status).toBe('ready');
  });
  it('切换账号前完成上下文完成', async () => {
    const { flow, sdk, api } = fixture();
    let resolve!: (value: BillingStoreContext) => void;
    api.context.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const first = flow.refresh();
    await Promise.resolve();
    await Promise.resolve();
    flow.setOwner('account-b');
    resolve(context);
    await first;

    expect(sdk.bind).not.toHaveBeenCalled();
    expect(flow.getSnapshot().account).toBeNull();
  });
  it('保持原始身份直到事务完成并丢弃 UI 结果', async () => {
    const { flow, sdk, api } = fixture();
    let complete!: () => void;
    sdk.purchase.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    await flow.refresh();
    const purchasing = flow.buy(product.key, 'en-US');
    await vi.waitFor(() => expect(sdk.purchase).toHaveBeenCalledTimes(1));
    flow.setOwner('account-b');
    const refreshing = flow.refresh();
    await Promise.resolve();

    expect(sdk.bind).toHaveBeenCalledTimes(1);
    complete();
    await purchasing;
    await refreshing;

    expect(api.purchase).not.toHaveBeenCalled();
    expect(flow.getSnapshot().status).toBe('ready');
  });
  it('不初始化网站安装 SDK', async () => {
    const { flow, sdk, installation } = fixture();
    installation.mockResolvedValue({
      platform: 'android',
      channel: 'website',
      installer: null,
      development: false,
    });
    await flow.refresh();

    expect(flow.getSnapshot().channel).toBe('website');
    expect(sdk.bind).not.toHaveBeenCalled();
    expect(sdk.products).not.toHaveBeenCalled();
  });
  it('商店配置无法加载时，保留已知订阅', async () => {
    const { flow, api } = fixture();
    api.context.mockRejectedValue(new Error('store not configured'));
    await flow.refresh();

    expect(flow.getSnapshot().account).toEqual(paid);
    expect(flow.getSnapshot().status).toBe('error');
  });
  it('不请求不支持的登录域身份', async () => {
    const { flow, api, sdk } = fixture();
    api.account.mockResolvedValue({ ...account, availability: 'unsupported_realm' });
    await flow.refresh();

    expect(api.context).not.toHaveBeenCalled();
    expect(sdk.bind).not.toHaveBeenCalled();
  });
  it('支持恢复，而新购买被禁用，并区分空值/冲突', async () => {
    const { flow, sdk, api } = fixture();
    api.context.mockResolvedValue({ ...context, canPurchase: false });
    await flow.refresh();
    await flow.buy(product.key, 'en-US');

    expect(sdk.purchase).not.toHaveBeenCalled();
    sdk.restore.mockResolvedValueOnce(false);
    await flow.restore();

    expect(flow.getSnapshot().status).toBe('empty');
    sdk.restore.mockRejectedValueOnce(new StorePurchaseError('conflict'));
    await flow.restore();

    expect(flow.getSnapshot().status).toBe('conflict');

    await flow.restore();

    expect(flow.getSnapshot().status).toBe('complete');
  });
  it('永不基于 Stripe Pro 单独报告商店恢复完成', async () => {
    const { flow, api } = fixture();
    api.account.mockResolvedValue({ ...paid, storeSubscriptions: [] });
    await flow.refresh();
    await flow.restore();

    expect(flow.getSnapshot().status).toBe('pending');
  });
});

function playFixture(markers: Map<string, string>) {
  const f = fixture(markers);
  f.installation.mockResolvedValue({
    platform: 'android',
    channel: 'play',
    installer: 'com.android.vending',
    development: false,
  });
  f.api.context.mockResolvedValue({ ...context, store: 'google_play' });
  return f;
}
it('Google 已提交 started 但回执和取消均丢失时，重启补报原订单后才能再次调用 SDK', async () => {
  const markers = new Map<string, string>();
  const first = playFixture(markers);
  first.api.outcome.mockRejectedValue(new Error('offline'));
  await first.flow.refresh();
  await first.flow.buy(product.key, 'en-US');
  expect(first.sdk.purchase).not.toHaveBeenCalled();
  expect(markers.get('account-a')).toBe(intent.id);
  expect(first.api.outcome).toHaveBeenLastCalledWith('account-a', intent.id, 'cancelled');
  const next = playFixture(markers);
  await next.flow.refresh();
  expect(next.api.outcome).toHaveBeenCalledWith('account-a', intent.id, 'cancelled');
  expect(markers.size).toBe(0);
  expect(next.sdk.purchase).not.toHaveBeenCalled();
  next.api.prepare.mockResolvedValue({ ...intent, id: 'another' });
  await next.flow.buy(product.key, 'en-US');
  expect(next.sdk.purchase).toHaveBeenCalledOnce();
  expect(markers.size).toBe(0);
});
it('Google 持有检查期间退出仍保留未启动标记，重登原账户后补报且不打开收银台', async () => {
  const markers = new Map<string, string>();
  const f = playFixture(markers);
  let saved: string | undefined;
  f.checkOwnership.mockImplementationOnce(async () => {
    saved = markers.get('account-a');
    f.flow.setOwner(null);
  });
  await f.flow.refresh();
  await f.flow.buy(product.key, 'en-US');
  expect(saved).toBe(intent.id);
  expect(f.sdk.purchase).not.toHaveBeenCalled();
  expect(markers.get('account-a')).toBe(intent.id);
  const next = playFixture(markers);
  await next.flow.refresh();
  expect(next.api.outcome).toHaveBeenCalledWith('account-a', intent.id, 'cancelled');
  expect(markers.size).toBe(0);
});
it('Google started 回执前换号，只有原账号重新登录时补报未启动', async () => {
  const markers = new Map<string, string>();
  const f = playFixture(markers);
  f.api.outcome.mockImplementationOnce(async () => {
    f.flow.setOwner('account-b');
    return { ...intent, state: 'pending' };
  });
  await f.flow.refresh();
  await f.flow.buy(product.key, 'en-US');
  await f.flow.refresh();
  expect(f.api.outcome).toHaveBeenCalledTimes(1);
  expect(f.sdk.purchase).not.toHaveBeenCalled();
  f.flow.setOwner('account-a');
  await f.flow.refresh();
  expect(f.api.outcome).toHaveBeenLastCalledWith('account-a', intent.id, 'cancelled');
  expect(markers.size).toBe(0);
});
it.each(['cancelled', 'rejected', 'unavailable', 'pending'] as const)(
  'Google SDK 返回 %s 且上报失败，重启只补报有明确取消证据的订单',
  async (kind) => {
    const markers = new Map<string, string>();
    const f = playFixture(markers);
    f.api.outcome
      .mockResolvedValueOnce({ ...intent, state: 'pending' })
      .mockRejectedValue(new Error('offline'));
    f.sdk.purchase.mockRejectedValue(new StorePurchaseError(kind));
    await f.flow.refresh();
    await f.flow.buy(product.key, 'en-US');
    expect(f.sdk.purchase).toHaveBeenCalledOnce();
    const next = playFixture(markers);
    await next.flow.refresh();
    if (kind === 'cancelled' || kind === 'rejected')
      expect(next.api.outcome).toHaveBeenCalledWith('account-a', intent.id, 'cancelled');
    else expect(next.api.outcome).not.toHaveBeenCalled();
    expect(next.sdk.purchase).not.toHaveBeenCalled();
  },
);
it('Google 本地记录未能写入或清除时不进入 SDK，已发送 started 的订单补报取消', async () => {
  const f = playFixture(new Map());
  await f.flow.refresh();
  f.playCancellation.remember.mockRejectedValueOnce(new Error('disk full'));
  await f.flow.buy(product.key, 'en-US');
  expect(f.api.outcome).not.toHaveBeenCalled();
  f.playCancellation.clear.mockReturnValueOnce(false);
  await f.flow.buy(product.key, 'en-US');
  expect(f.sdk.purchase).not.toHaveBeenCalled();
  expect(f.api.outcome).toHaveBeenLastCalledWith('account-a', intent.id, 'cancelled');
});
