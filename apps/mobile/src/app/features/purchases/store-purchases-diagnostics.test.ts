import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingAccountView, BillingStoreContext } from '@pressay/contracts';
import type { MakePurchaseResult } from 'react-native-purchases';

const sdk = vi.hoisted(() => ({
  setLogHandler: vi.fn(),
  setLogLevel: vi.fn(),
  configure: vi.fn(),
  syncPurchases: vi.fn(),
  getOfferings: vi.fn(),
  purchasePackage: vi.fn(),
}));
vi.mock('react-native-purchases', () => ({
  default: sdk,
  LOG_LEVEL: { INFO: 'INFO', ERROR: 'ERROR' },
  PRORATION_MODE: { DEFERRED: 6 },
  PURCHASES_ERROR_CODE: { PURCHASE_CANCELLED_ERROR: '1', STORE_PROBLEM_ERROR: '2' },
}));
const productId = 'ai.pressay.pro.monthly';
const context = {
  store: 'apple',
  environment: 'sandbox',
  appUserId: 'account-a',
  sdkPublicKey: 'appl_public',
  offeringId: 'default',
  products: [{ productId, interval: 'month' }],
} as BillingStoreContext;
const result = {
  transaction: { transactionIdentifier: '2000001234567890', productIdentifier: productId },
  customerInfo: { private: 'receipt-and-user-identity' },
} as unknown as MakePurchaseResult;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal('__DEV__', true);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup(value: BillingStoreContext | null = context) {
  const diagnostics = await import('./store-purchases-diagnostics');
  const log = await import('../../../services/devlog');
  diagnostics.configureStorePurchaseDiagnostics(value);
  log.resetDevlogForTests();
  const emit = (message: string) => sdk.setLogHandler.mock.lastCall![0]('INFO', message);
  return { ...diagnostics, ...log, emit };
}

describe('Apple transaction completion diagnostics', () => {
  it('保持完成调用与匹配采购退货过程分明，不记录数据 payloads', async () => {
    const d = await setup();

    expect(sdk.setLogLevel).toHaveBeenLastCalledWith('INFO');
    d.emit(`💰 Finishing transaction '2000001234567890' for product '${productId}'`);

    expect(d.recentDevlog().map((e) => e.event)).toEqual(['billing.store.finish_requested']);
    d.observeStorePurchaseReturn()(result);

    expect(d.recentDevlog().map((e) => ({ event: e.event, details: e.details }))).toEqual([
      {
        event: 'billing.store.finish_requested',
        details: { transactionId: '2000001234567890', productId },
      },
      {
        event: 'billing.store.purchase_returned',
        details: { transactionId: '2000001234567890', productId },
      },
    ]);
    expect(JSON.stringify(d.recentDevlog())).not.toMatch(
      /account-a|receipt-and-user-identity|CustomerInfo/,
    );
  });

  it('删除任意 SDK 文本，未列出产品及无效事务字段', async () => {
    const d = await setup();
    for (const message of [
      'receipt private',
      `Finishing transaction 'token' for product '${productId}'`,
      "Finishing transaction '123' for product 'other'",
      `Finishing transaction '123' for product '${productId}'\nprivate`,
    ])
      d.emit(message);
    d.observeStorePurchaseReturn()({
      transaction: { transactionIdentifier: 'private-token', productIdentifier: productId },
    } as MakePurchaseResult);
    d.observeStorePurchaseReturn()({} as MakePurchaseResult);

    expect(d.recentDevlog().map((e) => e.details)).toEqual([
      { reason: 'transaction_id_format' },
      { reason: 'missing_transaction' },
    ]);
  });

  it.each(['release', 'production', 'google', 'unbound', 'undefined-dev'])(
    '不收集在%s',
    async (mode) => {
      if (mode === 'release') vi.stubGlobal('__DEV__', false);
      if (mode === 'undefined-dev') vi.stubGlobal('__DEV__', undefined);
      const value =
        mode === 'unbound'
          ? null
          : {
              ...context,
              ...(mode === 'production' ? { environment: 'live' as const } : {}),
              ...(mode === 'google' ? { store: 'google_play' as const } : {}),
            };
      const d = await setup(value);
      d.emit(`Finishing transaction '123' for product '${productId}'`);
      d.observeStorePurchaseReturn()(result);

      expect(sdk.setLogLevel).toHaveBeenLastCalledWith('ERROR');
      expect(d.recentDevlog()).toEqual([]);
    },
  );

  it('保留相同账号观察结果，但注销或切换标签页后删除回调', async () => {
    const d = await setup();
    const first = d.observeStorePurchaseReturn();
    d.configureStorePurchaseDiagnostics({ ...context });
    first(result);

    expect(d.recentDevlog()).toHaveLength(1);
    d.resetDevlogForTests();
    const old = d.observeStorePurchaseReturn();
    d.configureStorePurchaseDiagnostics({ ...context, appUserId: 'account-b' });
    d.resetDevlogForTests();
    old(result);
    const second = d.observeStorePurchaseReturn();
    d.configureStorePurchaseDiagnostics(null);
    second(result);

    expect(d.recentDevlog().map((e) => ({ event: e.event, details: e.details }))).toEqual([
      { event: 'billing.store.observation_discarded', details: { reason: 'binding_changed' } },
    ]);
  });

  it('当 console capture 失败时，不将成功的 SDK 返回转化为失败', async () => {
    const d = await setup();
    vi.spyOn(console, 'log').mockImplementation(() => {
      throw Error('capture closed');
    });

    expect(() => d.observeStorePurchaseReturn()(result)).not.toThrow();
  });

  it.each([
    { scenario: 'SDK 完成购买', success: true },
    { scenario: 'SDK 拒绝购买', success: false },
  ])('$scenario时，原生购买适配器按实际结果记录诊断', async ({ success }) => {
    const d = await setup();
    const adapter = (await import('./store-purchases-sdk')).storePurchasesSdk;
    sdk.syncPurchases.mockResolvedValue(undefined);
    sdk.getOfferings.mockResolvedValue({
      all: {
        default: {
          availablePackages: [
            {
              identifier: '$rc_monthly',
              product: {
                identifier: productId,
                subscriptionPeriod: 'P1M',
                title: 'Pro',
                price: 15,
                priceString: '$15',
                currencyCode: 'USD',
              },
            },
          ],
        },
      },
    });
    await adapter.bind(context);

    expect(sdk.configure).toHaveBeenCalledWith({ apiKey: 'appl_public', appUserID: 'account-a' });
    const [product] = await adapter.products(context);
    if (success) sdk.purchasePackage.mockResolvedValue(result);
    else sdk.purchasePackage.mockRejectedValue({ code: '1', message: 'private' });
    if (success) await adapter.purchase(product!, null);
    else
      await expect(adapter.purchase(product!, null)).rejects.toMatchObject({ kind: 'cancelled' });

    expect(d.recentDevlog().map((e) => e.event)).toEqual([
      'billing.store.sdk_call_started',
      'billing.store.sdk_call_resolved',
      'billing.store.sdk_call_started',
      ...(success
        ? ['billing.store.sdk_call_resolved', 'billing.store.purchase_returned']
        : ['billing.store.sdk_call_rejected']),
    ]);
    if (!success)
      expect(d.recentDevlog().at(-1)?.details).toMatchObject({ stage: 'purchase', sdkCode: '1' });
  });

  it.each(['2', 'unrecognized-private-token'])('保留拒绝分类而不保留原始数据：%s', async (code) => {
    const d = await setup();
    const error = { code, message: 'private-receipt', userInfo: { accessToken: 'secret' } };

    await expect(
      d.observeStoreSdkCall('purchase', async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(d.recentDevlog().at(-1)).toMatchObject({
      event: 'billing.store.sdk_call_rejected',
      details: { stage: 'purchase', sdkCode: code === '2' ? '2' : 'unknown' },
    });
    expect(JSON.stringify(d.recentDevlog())).not.toMatch(/private|secret|accessToken/);
  });

  it('区分在途 SDK 调用、原生成功标记和无效返回事务形状', async () => {
    const d = await setup();
    let release!: (value: MakePurchaseResult) => void;
    const waiting = d.observeStoreSdkCall(
      'purchase',
      () =>
        new Promise<MakePurchaseResult>((resolve) => {
          release = resolve;
        }),
    );
    d.emit(`💰 Purchased product - '${productId}'`);

    expect(d.recentDevlog().map((e) => e.event)).toEqual([
      'billing.store.sdk_call_started',
      'billing.store.native_purchase_succeeded',
    ]);
    release({} as MakePurchaseResult);
    d.observeStorePurchaseReturn()(await waiting);

    expect(
      d
        .recentDevlog()
        .slice(-2)
        .map((e) => e.event),
    ).toEqual(['billing.store.sdk_call_resolved', 'billing.store.purchase_return_unmatched']);
    expect(d.recentDevlog().at(-1)?.details).toEqual({ reason: 'missing_transaction' });
  });

  it('记录诊断修订在激活时，不添加新窗口进行普通刷新', async () => {
    const d = await setup(null);
    d.configureStorePurchaseDiagnostics(context);
    d.configureStorePurchaseDiagnostics({ ...context });

    expect(d.recentDevlog().map((e) => ({ event: e.event, details: e.details }))).toEqual([
      { event: 'billing.store.observer_ready', details: { revision: 2 } },
    ]);
  });

  it('保留 SDK 拒绝证据当正常复核后恢复 Pro 并清除 UI 错误', async () => {
    const d = await setup();
    const { StorePurchases } = await import('./store-purchases');
    const adapter = (await import('./store-purchases-sdk')).storePurchasesSdk;
    const free = {
      entitlement: { source: 'free' as const, paidThrough: null },
      subscription: null,
      purchasableOfferIds: [],
      switchableOfferIds: [],
      actions: [],
      availability: 'available' as const,
    };
    const pro = {
      ...free,
      entitlement: { source: 'pro' as const, paidThrough: '2030-01-01T00:00:00.000Z' },
    };
    const activeContext = { ...context, canPurchase: true, account: free };
    sdk.syncPurchases.mockResolvedValue(undefined);
    sdk.getOfferings.mockResolvedValue({
      all: {
        default: {
          availablePackages: [
            {
              identifier: '$rc_monthly',
              product: {
                identifier: productId,
                subscriptionPeriod: 'P1M',
                price: 15,
                priceString: '$15',
                currencyCode: 'USD',
              },
            },
          ],
        },
      },
    });
    sdk.purchasePackage.mockImplementation(async () => {
      d.emit(`Finishing transaction '2000001234567890' for product '${productId}'`);
      throw { code: '2', message: 'private-original-error' };
    });
    const api = {
      account: vi.fn(async (): Promise<BillingAccountView> => free),
      context: vi.fn(async (): Promise<BillingStoreContext> => activeContext),
      reconcile: vi.fn(async (): Promise<BillingAccountView> => free),
      prepare: vi.fn(),
      outcome: vi.fn(),
      purchase: vi.fn(),
    };
    api.prepare.mockResolvedValue({ id: 'intent', state: 'prepared', account: free });
    api.outcome.mockResolvedValue({ id: 'intent', state: 'pending', account: free });
    const flow = new StorePurchases({
      api,
      sdk: { ...adapter, unbind: async () => undefined },
      uuid: () => 'local-request',
      installation: async () => ({
        platform: 'ios',
        channel: 'apple',
        installer: null,
        development: true,
      }),
    });
    flow.setOwner('test-session');
    await flow.refresh();
    await flow.buy(productId, 'en-US');

    expect(flow.getSnapshot()).toMatchObject({ status: 'pending', error: { kind: 'unavailable' } });
    expect(api.outcome).toHaveBeenLastCalledWith('test-session', 'intent', 'unknown');
    api.account.mockResolvedValue(pro);
    api.context.mockResolvedValue({ ...activeContext, canPurchase: false, account: pro });
    api.reconcile.mockResolvedValue(pro);
    await flow.refresh();

    expect(flow.getSnapshot()).toMatchObject({
      status: 'ready',
      error: null,
      account: { entitlement: { source: 'pro' } },
    });
    expect(d.recentDevlog().some((e) => e.event === 'billing.store.finish_requested')).toBe(true);
    expect(d.recentDevlog().some((e) => e.event === 'billing.store.purchase_returned')).toBe(false);
    expect(
      d.recentDevlog().find((e) => e.event === 'billing.store.sdk_call_rejected')?.details,
    ).toMatchObject({ stage: 'purchase', sdkCode: '2' });
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });
});
