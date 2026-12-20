import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingStoreContext } from '@pressay/contracts';
import { StorePurchaseError } from './store-purchases';

const hasPlaySubscription = vi.hoisted(() => vi.fn());
vi.mock('../../../native/mobile-runtime', () => ({ mobileRuntime: { hasPlaySubscription } }));
const sdk = vi.hoisted(() => ({
  configure: vi.fn(),
  setLogLevel: vi.fn(),
  setLogHandler: vi.fn(),
  logIn: vi.fn(),
  logOut: vi.fn(),
  isAnonymous: vi.fn(),
  getOfferings: vi.fn(),
  purchaseSubscriptionOption: vi.fn(),
  purchasePackage: vi.fn(),
  restorePurchases: vi.fn(),
  showManageSubscriptions: vi.fn(),
}));
vi.mock('react-native-purchases', () => ({
  default: sdk,
  LOG_LEVEL: { ERROR: 'ERROR' },
  PRORATION_MODE: { DEFERRED: 6 },
  PURCHASES_ERROR_CODE: {
    PURCHASE_CANCELLED_ERROR: '1',
    STORE_PROBLEM_ERROR: '2',
    PURCHASE_NOT_ALLOWED_ERROR: '3',
    PURCHASE_INVALID_ERROR: '4',
    PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR: '5',
    PAYMENT_PENDING_ERROR: '20',
    RECEIPT_ALREADY_IN_USE_ERROR: '7',
  },
}));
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
const option = {
  id: 'monthly',
  isBasePlan: true,
  isPrepaid: false,
  installmentsInfo: null,
  fullPricePhase: {
    price: { amountMicros: 15000000, formatted: 'HK$118.00', currencyCode: 'HKD' },
  },
};
const pack = {
  identifier: '$rc_monthly',
  product: {
    identifier: 'pressay_pro:monthly',
    title: 'Pressay Pro (com.deepflywheel.pressay.dev (unreviewed))',
    subscriptionPeriod: 'P1M',
    subscriptionOptions: [option],
    price: 0,
    priceString: 'Trial',
    currencyCode: 'HKD',
  },
};
beforeEach(() => {
  vi.resetModules();
  hasPlaySubscription.mockReset().mockResolvedValue(false);
  for (const mock of Object.values(sdk)) mock.mockReset();
  sdk.getOfferings.mockResolvedValue({ all: { default: { availablePackages: [pack] } } });
  sdk.logIn.mockResolvedValue({});
  sdk.logOut.mockResolvedValue({});
  sdk.isAnonymous.mockResolvedValue(false);
  sdk.purchaseSubscriptionOption.mockResolvedValue({});
  sdk.purchasePackage.mockResolvedValue({});
});
describe('RevenueCat SDK adapter', () => {
  it('不混淆导入的 Stripe 访问与从本店恢复的购买', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    sdk.restorePurchases.mockResolvedValueOnce({
      subscriptionsByProductIdentifier: { stripe: { store: 'STRIPE', isActive: true } },
    });

    expect(await adapter.restore()).toBe(false);
    sdk.restorePurchases.mockResolvedValueOnce({
      subscriptionsByProductIdentifier: { google: { store: 'PLAY_STORE', isActive: true } },
    });

    expect(await adapter.restore()).toBe(true);
  });
  it('使用服务端身份和全价基础方案，并由 Play 配置处理同商品周期切换', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);

    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: 'goog_public',
      appUserID: context.appUserId,
    });

    const products = await adapter.products(context);

    expect(products[0]).not.toHaveProperty('title');
    expect(products[0]?.priceString).toBe('HK$118.00');
    expect(products[0]?.price).toBe(15);

    await adapter.purchase(products[0]!, {
      id: 'local',
      provider: 'google_play',
      interval: 'year',
      productId: 'pressay_pro',
      basePlanId: 'yearly',
      status: 'active',
      autoRenews: true,
      accessExpiresAt: null,
      managementUrl: null,
      canSwitchInterval: true,
    });

    expect(sdk.purchaseSubscriptionOption).toHaveBeenCalledWith(option, null);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });
  it('Play 持有检查结束前保留未启动凭据，清理失败时不发起支付', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    const [product] = await adapter.products(context);
    let resolveOwnership!: (value: boolean) => void;
    const owned = new Promise<boolean>((resolve) => {
      resolveOwnership = resolve;
    });
    hasPlaySubscription.mockReturnValueOnce(owned);
    const clear = vi.fn(() => {
      throw new StorePurchaseError('unavailable', false);
    });
    const buying = adapter.purchase(product!, null, clear);
    await vi.waitFor(() => expect(hasPlaySubscription).toHaveBeenCalledOnce());
    expect(clear).not.toHaveBeenCalled();
    resolveOwnership(false);
    await expect(buying).rejects.toMatchObject({ purchaseStarted: false });
    expect(clear).toHaveBeenCalledOnce();
    expect(sdk.purchaseSubscriptionOption).not.toHaveBeenCalled();
    const order: string[] = [];
    sdk.purchaseSubscriptionOption.mockImplementationOnce(async () => {
      order.push('purchase');
      return {};
    });
    await adapter.purchase(product!, null, () => order.push('clear'));
    expect(order).toEqual(['clear', 'purchase']);
  });
  it('普通新购遇到同一 Play 身份已持有商品时，在打开收银台前结束意图', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    const [product] = await adapter.products(context);
    hasPlaySubscription.mockResolvedValueOnce(true);

    await expect(adapter.purchase(product!, null)).rejects.toMatchObject({
      kind: 'conflict',
      purchaseStarted: false,
    });
    hasPlaySubscription.mockRejectedValueOnce(new Error());

    await expect(adapter.purchase(product!, null)).rejects.toMatchObject({
      kind: 'unavailable',
      purchaseStarted: false,
    });
    expect(sdk.purchaseSubscriptionOption).not.toHaveBeenCalled();
  });
  it('跨商品替换显式关联原商品并延期生效', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    const [product] = await adapter.products(context);
    await adapter.purchase(product!, {
      id: 'local',
      provider: 'google_play',
      interval: 'year',
      productId: 'pressay_legacy_pro',
      basePlanId: 'yearly',
      status: 'active',
      autoRenews: true,
      accessExpiresAt: null,
      managementUrl: null,
      canSwitchInterval: true,
    });

    expect(sdk.purchaseSubscriptionOption).toHaveBeenCalledWith(option, {
      oldProductIdentifier: 'pressay_legacy_pro',
      prorationMode: 6,
    });
  });
  it('拒绝缺失包、错误计费周期和未列明产品身份', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    for (const patch of [
      { identifier: 'unknown:monthly' },
      { subscriptionPeriod: 'P1Y' },
      { subscriptionOptions: [] },
    ]) {
      sdk.getOfferings.mockResolvedValue({
        all: {
          default: { availablePackages: [{ ...pack, product: { ...pack.product, ...patch } }] },
        },
      });
      await expect(adapter.products(context)).rejects.toMatchObject({ kind: 'unavailable' });
    }
  });
  it('解除 SDK 身份，禁止使用过期产品句柄的购买', async () => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    const [product] = await adapter.products(context);
    await adapter.unbind();

    expect(sdk.logOut).toHaveBeenCalledTimes(1);
    await expect(adapter.purchase(product!, null)).rejects.toMatchObject({ kind: 'unavailable' });

    await adapter.bind({ ...context, appUserId: 'e4b0c697-b6fe-4e89-ac67-43334f15da66' });

    expect(sdk.logIn).toHaveBeenCalledWith('e4b0c697-b6fe-4e89-ac67-43334f15da66');
    expect(sdk.configure).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['1', 'cancelled'],
    ['2', 'unavailable'],
    ['3', 'rejected'],
    ['4', 'rejected'],
    ['5', 'rejected'],
    ['20', 'pending'],
    ['7', 'conflict'],
    ['other', 'unavailable'],
  ])('映射 SDK 代码 %s 无暴露提供者数据', async (code, kind) => {
    const { storePurchasesSdk: adapter } = await import('./store-purchases-sdk');
    await adapter.bind(context);
    const [product] = await adapter.products(context);
    sdk.purchaseSubscriptionOption.mockRejectedValue({ code, message: 'private provider payload' });

    await expect(adapter.purchase(product!, null)).rejects.toMatchObject({ kind });
    expect(new StorePurchaseError('unavailable').message).not.toContain('private');
  });
});
