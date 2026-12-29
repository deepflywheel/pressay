import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PurchaseSnapshot } from './store-purchases';
import type { BillingStoreSubscriptionView, DisplayLocale } from '@pressay/contracts';

const probes = vi.hoisted(() => ({
  snapshot: null as PurchaseSnapshot | null,
  refresh: vi.fn(async () => undefined),
  buy: vi.fn(async () => undefined),
  restore: vi.fn(async () => undefined),
  open: vi.fn(async () => undefined),
  refreshStats: vi.fn(async () => null),
  adjudicate: vi.fn(),
  manage: vi.fn(async () => undefined),
  developmentBuild: false,
  platform: 'ios',
}));
vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: Record<string, unknown>, ref) =>
      ReactModule.createElement(name, { ...props, ref }, props.children as React.ReactNode),
    );
  return {
    Image: host('Image'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Linking: { openURL: probes.open },
    Platform: {
      get OS() {
        return probes.platform;
      },
    },
    useColorScheme: () => 'light',
    StyleSheet: {
      create: <T,>(value: T) => value,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
    },
  };
});
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: { account: { user: { email: 'person@example.com' } } },
    refreshStats: probes.refreshStats,
    adjudicateSessionError: probes.adjudicate,
  }),
}));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: {
    manageAppleSubscriptions: probes.manage,
    get developmentBuild() {
      return probes.developmentBuild;
    },
    developmentWebsiteOrigin: () => 'http://127.0.0.1:10041',
  },
}));
vi.mock('./store-purchases-runtime', () => ({
  storePurchases: {
    subscribe: () => () => undefined,
    getSnapshot: () => probes.snapshot!,
    refresh: probes.refresh,
    buy: probes.buy,
    restore: probes.restore,
  },
}));

import { LocaleProvider, translate } from '../../../ui/i18n';
import { PurchasesScreen } from './PurchasesScreen';

function buttons(root: ReactTestInstance) {
  return root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button',
  );
}
function managementLinks(root: ReactTestInstance) {
  return root.findAll(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.props.accessibilityRole === 'link' &&
      node.props.accessibilityLabel === 'Manage subscriptions',
  );
}
function managementRegions(root: ReactTestInstance) {
  return root.findAll(
    (node) => String(node.type) === 'View' && node.props.testID === 'subscription-management',
  );
}
function button(root: ReactTestInstance, label: string) {
  const value = buttons(root).find((node) => node.props.accessibilityLabel === label);
  if (!value) throw new Error(label);
  return value;
}
function mount(locale: DisplayLocale = 'en-US') {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale={locale}>
        <PurchasesScreen onBack={() => undefined} />
      </LocaleProvider>,
    );
  });
  return renderer;
}
function storeSubscription(
  overrides: Partial<BillingStoreSubscriptionView> = {},
): BillingStoreSubscriptionView {
  return {
    id: 'current',
    provider: 'apple',
    interval: 'month',
    productId: 'pressay_pro_monthly_v1',
    basePlanId: null,
    status: 'active',
    autoRenews: false,
    accessExpiresAt: '2030-01-01T00:00:00.000Z',
    managementUrl: null,
    canSwitchInterval: false,
    ...overrides,
  };
}
afterEach(() => vi.useRealTimers());
beforeEach(() => {
  vi.stubGlobal('__DEV__', false);
  probes.developmentBuild = false;
  probes.platform = 'ios';
  for (const value of Object.values(probes))
    if (typeof value === 'function') vi.mocked(value).mockClear();
  const account = {
    entitlement: { source: 'free' as const, paidThrough: null },
    subscription: null,
    purchasableOfferIds: [],
    switchableOfferIds: [],
    actions: [],
    availability: 'available' as const,
  };
  const products = [
    {
      key: 'month',
      productId: 'pressay_pro_monthly_v1',
      basePlanId: null,
      interval: 'month' as const,
      price: 15,
      priceString: 'US$15.00',
      currencyCode: 'USD',
    },
    {
      key: 'year',
      productId: 'pressay_pro_yearly_v1',
      basePlanId: null,
      interval: 'year' as const,
      price: 119.99,
      priceString: 'US$119.99',
      currencyCode: 'USD',
    },
  ];
  probes.snapshot = {
    channel: 'apple',
    status: 'ready',
    account,
    products,
    error: null,
    context: {
      appUserId: 'id',
      sdkPublicKey: 'public',
      store: 'apple',
      environment: 'sandbox',
      entitlementId: 'pro',
      offeringId: 'default',
      products,
      termsVersion: '1',
      refundPolicyVersion: '1',
      canPurchase: true,
      account,
    },
  };
});
describe('PurchasesScreen', () => {
  it('App Store 版提供恢复购买：点按调用恢复，处理中禁用，其他渠道与归属冲突时不出现', async () => {
    const renderer = mount();
    expect(button(renderer.root, 'Restore purchases').props.disabled).toBe(false);
    await act(async () => {
      button(renderer.root, 'Restore purchases').props.onPress();
    });
    expect(probes.restore).toHaveBeenCalledOnce();
    expect(probes.buy).not.toHaveBeenCalled();
    const remount = () =>
      act(() =>
        renderer.update(
          <LocaleProvider locale="en-US">
            <PurchasesScreen onBack={() => undefined} />
          </LocaleProvider>,
        ),
      );
    probes.snapshot = { ...probes.snapshot!, status: 'confirming' };
    remount();
    expect(button(renderer.root, 'Restore purchases').props.disabled).toBe(true);
    probes.snapshot = { ...probes.snapshot!, status: 'conflict' };
    remount();
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Restore purchases'),
    ).toBe(false);
    for (const channel of ['google_play', 'website'] as const) {
      probes.snapshot = { ...probes.snapshot!, status: 'ready', channel };
      remount();
      expect(
        buttons(renderer.root).some(
          (node) => node.props.accessibilityLabel === 'Restore purchases',
        ),
      ).toBe(false);
    }
    act(() => renderer.unmount());
  });
  it('第一轮收费结束：Stripe 历史未声称当前网站订阅', () => {
    probes.snapshot!.account!.subscription = {
      id: 'ended-stripe',
      revision: 1,
      state: 'ended',
      renews: false,
      periodStartsAt: '2026-01-01T00:00:00Z',
      periodEndsAt: '2026-02-01T00:00:00Z',
      scheduledChange: null,
      processingChangeId: null,
      offer: {
        id: 'pressay_pro_monthly_usd_v2',
        productId: 'pressay_pro',
        plan: 'pro',
        interval: 'month',
        intervalCount: 1,
        amountMinor: 1500,
        currency: 'USD',
        taxInclusive: false,
        purchaseMode: 'subscription',
      },
    };
    const renderer = mount();

    expect(JSON.stringify(renderer.toJSON())).not.toContain(
      translate('en-US', 'mobile.billing.stripe_management'),
    );
    act(() => renderer.unmount());
  });
  for (const channel of ['apple', 'google_play'] as const) {
    it.each([
      'idle',
      'loading',
      'ready',
      'purchasing',
      'confirming',
      'complete',
      'empty',
      'conflict',
    ] as const)(
      `pressay-rf-2026-11-10 ${channel} 正常或自动处理状态不显示手动同步（%s）`,
      (status) => {
        probes.snapshot!.channel = channel;
        probes.snapshot!.context!.store = channel;
        probes.snapshot!.status = status;
        const renderer = mount();
        const labels = buttons(renderer.root).map((node) => node.props.accessibilityLabel);

        expect(labels).not.toContain('Refresh purchase status');
        expect(labels).not.toContain('Refresh status');
        expect(labels).not.toContain('Retry');
        expect(labels.includes('Restore purchases')).toBe(
          channel === 'apple' && status !== 'conflict',
        );
        act(() => renderer.unmount());
      },
    );
    it.each([
      ['error', 'Retry'],
      ['pending', 'Refresh status'],
    ] as const)(`pressay-rf-2026-11-10 ${channel} %s 只提供可用的%s动作`, async (status, label) => {
      probes.snapshot!.channel = channel;
      probes.snapshot!.context!.store = channel;
      probes.snapshot!.status = status;
      const renderer = mount();
      const labels = buttons(renderer.root).map((node) => node.props.accessibilityLabel);

      expect(labels.includes('Restore purchases')).toBe(channel === 'apple');
      expect(labels.filter((value) => value === 'Retry' || value === 'Refresh status')).toEqual([
        label,
      ]);
      expect(button(renderer.root, label).props.disabled).toBe(false);
      const previous = probes.refresh.mock.calls.length;
      await act(async () => {
        button(renderer.root, label).props.onPress();
      });

      expect(probes.refresh).toHaveBeenCalledTimes(previous + 1);
      expect(probes.restore).not.toHaveBeenCalled();
      act(() => renderer.unmount());
    });
  }
  for (const [locale, monthlyTitle, annualTitle] of [
    ['en-US', 'Pressay Pro Monthly', 'Pressay Pro Yearly'],
    ['zh-CN', 'Pressay Pro 月付', 'Pressay Pro 年付'],
    ['zh-TW', 'Pressay Pro 月繳', 'Pressay Pro 年繳'],
  ] as const) {
    for (const channel of ['apple', 'google_play'] as const) {
      it.each(['free', 'pro'] as const)(
        `pressay-rf-2026-11-10 ${locale} ${channel} %s 保留购买或订阅管理，恢复入口只在 App Store 版未订阅时出现`,
        (plan) => {
          probes.snapshot!.channel = channel;
          probes.snapshot!.context!.store = channel;
          if (plan === 'pro') {
            probes.snapshot!.context!.canPurchase = false;
            probes.snapshot!.account!.entitlement = {
              source: 'pro',
              paidThrough: '2030-01-01T00:00:00Z',
            };
            probes.snapshot!.account!.storeSubscriptions = [
              storeSubscription({ provider: channel }),
            ];
          }
          const renderer = mount(locale);
          const labels = buttons(renderer.root).map((node) => node.props.accessibilityLabel);
          expect(labels.includes(translate(locale, 'mobile.billing.restore'))).toBe(
            channel === 'apple' && plan === 'free',
          );
          expect(['Restore purchases', '恢复购买', '恢復購買']).toContain(
            translate(locale, 'mobile.billing.restore'),
          );
          for (const key of ['mobile.billing.refresh', 'mobile.billing.retry']) {
            expect(labels).not.toContain(translate(locale, key));
          }

          expect(JSON.stringify(renderer.toJSON())).not.toContain('已付款但未生效');
          expect(managementRegions(renderer.root)).toHaveLength(plan === 'pro' ? 1 : 0);
          if (plan === 'free') {
            expect(button(renderer.root, translate(locale, 'mobile.billing.buy'))).toBeDefined();
            const options = renderer.root.findAll(
              (node) =>
                String(node.type) === 'Pressable' && node.props.accessibilityRole === 'radio',
            );
            const optionText = options.map((option) =>
              option
                .findAll((node) => String(node.type) === 'Text')
                .map((node) => node.children.join('')),
            );
            expect(optionText).toEqual([
              [
                annualTitle,
                ...(locale === 'en-US'
                  ? ['Billed annually', 'Save 33%']
                  : [
                      translate(locale, 'mobile.billing.savings', { percent: 33 }),
                      translate(locale, 'mobile.billing.annual_charge'),
                    ]),
                'US$119.99',
                translate(locale, 'mobile.billing.annual_currency', { currency: 'USD' }),
              ],
              [
                monthlyTitle,
                translate(locale, 'mobile.billing.monthly_charge'),
                'US$15.00',
                translate(locale, 'mobile.billing.monthly_currency', { currency: 'USD' }),
              ],
            ]);
            expect(options[0]!.props.accessibilityState.checked).toBe(true);
            expect(options[0]!.props.accessibilityLabel).toContain(
              translate(locale, 'mobile.billing.annual_price', { price: 'US$119.99' }),
            );
            expect(options[1]!.props.accessibilityLabel).toContain(
              translate(locale, 'mobile.billing.monthly_price', { price: 'US$15.00' }),
            );
          }
          act(() => renderer.unmount());
        },
      );
    }
    it.each(['website', 'apple', 'google_play'] as const)(
      `pressay-rf-2026-11-09-4 ${locale} 正常渠道不显示泛泛提示（%s）`,
      (channel) => {
        probes.snapshot!.channel = channel;
        if (channel === 'website') {
          probes.snapshot!.context = null;
          probes.snapshot!.products = [];
        }
        const renderer = mount(locale);
        const text = JSON.stringify(renderer.toJSON());
        // pressay-rf-2026-11-09-5: Under the package title, do not promote overlapping benefits.
        for (const message of [
          'Unlimited words for reasonable personal use',
          '个人合理使用范围内字数不限量',
          '個人合理使用範圍內字數不限量',
          'mobile.billing.benefits',
        ]) {
          expect(text).not.toContain(message);
        }
        for (const message of [
          'Prices and payment are confirmed by your purchase channel.',
          '价格与付款由当前购买渠道确认。',
          '價格與付款由目前購買管道確認。',
          'mobile.billing.status.ready',
        ]) {
          expect(text).not.toContain(message);
        }
        act(() => renderer.unmount());
      },
    );
  }
  it.each([
    ['pending', 'Refresh status'],
    ['error', 'Retry'],
  ] as const)('pressay-rf-2026-11-10 官网渠道 %s 保持原同步动作', async (status, label) => {
    probes.snapshot = {
      ...probes.snapshot!,
      channel: 'website',
      context: null,
      products: [],
      status,
    };
    const renderer = mount();

    expect(buttons(renderer.root).map((node) => node.props.accessibilityLabel)).toEqual([
      'Back',
      'View website pricing',
      label,
    ]);
    const previous = probes.refresh.mock.calls.length;
    await act(async () => {
      button(renderer.root, label).props.onPress();
    });

    expect(probes.refresh).toHaveBeenCalledTimes(previous + 1);
    expect(probes.restore).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
  it('pressay-rf-2026-11-09-4 官网付款未同步保留刷新，在途与确认完成后隐藏', async () => {
    probes.snapshot = { ...probes.snapshot!, channel: 'website', context: null, products: [] };
    probes.snapshot.account!.pendingOrderId = 'pending-website-order';
    const renderer = mount();

    expect(JSON.stringify(renderer.toJSON())).toContain('The purchase has not been confirmed yet');
    await act(async () => {
      button(renderer.root, 'Refresh status').props.onPress();
    });
    probes.snapshot = { ...probes.snapshot!, status: 'loading' };
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <PurchasesScreen onBack={() => undefined} />
        </LocaleProvider>,
      ),
    );

    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Refresh status'),
    ).toBe(false);
    probes.snapshot = {
      ...probes.snapshot!,
      status: 'ready',
      account: {
        ...probes.snapshot!.account!,
        pendingOrderId: null,
        entitlement: { source: 'pro', paidThrough: '2030-01-01T00:00:00Z' },
      },
    };
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <PurchasesScreen onBack={() => undefined} />
        </LocaleProvider>,
      ),
    );

    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Refresh status'),
    ).toBe(false);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(
      'The purchase has not been confirmed yet',
    );
    act(() => renderer.unmount());
  });
  it.each([
    ['existing_purchase', 'This account already has a purchase or subscription.'],
    ['disabled', 'New purchases are currently unavailable through this store.'],
    [undefined, 'New purchases are currently unavailable for this account.'],
  ] as const)('pressay-rf-2026-11-06-5 说明新购买受阻的原因（%s）', (reason, message) => {
    probes.snapshot!.context!.canPurchase = false;
    probes.snapshot!.context!.purchaseBlockedReason = reason;
    const renderer = mount();
    const text = JSON.stringify(renderer.toJSON());

    expect(text).toContain(message);
    expect(text).not.toContain('Price and payment are confirmed');
    expect(text).not.toContain('Existing purchases can still be restored.');
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Subscribe to Pro'),
    ).toBe(false);
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Restore purchases'),
    ).toBe(true);
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Refresh status'),
    ).toBe(false);
    act(() => renderer.unmount());
  });
  it.each([
    ['apple', 'google_play'],
    ['google_play', 'apple'],
    ['website', 'apple'],
    ['website', 'google_play'],
  ] as const)('%s 渠道只读展示来自 %s 的有效订阅', (channel, provider) => {
    probes.snapshot!.channel = channel;
    probes.snapshot!.account!.storeSubscriptions = [
      storeSubscription({ provider, canSwitchInterval: true }),
    ];
    probes.snapshot!.account!.entitlement = { source: 'pro', paidThrough: '2030-01-01T00:00:00Z' };
    const renderer = mount();
    const output = JSON.stringify(renderer.toJSON());

    expect(output).toContain(provider === 'apple' ? 'Apple App Store' : 'Google Play');
    expect(output).toContain(translate('en-US', 'mobile.billing.original_store_management'));
    expect(managementLinks(renderer.root)).toHaveLength(0);
    const labels = buttons(renderer.root).map((node) => node.props.accessibilityLabel);
    for (const key of [
      'mobile.billing.switch',
      'mobile.billing.buy',
      'mobile.billing.website_billing',
      'mobile.billing.website_prices',
    ]) {
      expect(labels).not.toContain(translate('en-US', key));
    }
    act(() => renderer.unmount());
  });

  it('pressay-rf-2026-11-06-4 打开由服务器提供的 Google 开发订阅管理地址', async () => {
    const managementUrl =
      'https://play.google.com/store/account/subscriptions?sku=pressay_pro&package=com.deepflywheel.pressay.dev';
    probes.snapshot!.channel = 'google_play';
    probes.snapshot!.account!.storeSubscriptions = [
      storeSubscription({ provider: 'google_play', productId: 'pressay_pro', managementUrl }),
    ];
    const renderer = mount();
    await act(async () => {
      managementLinks(renderer.root)[0]!.props.onPress();
    });

    expect(probes.open).toHaveBeenCalledWith(managementUrl);
    act(() => renderer.unmount());
  });
  it('pressay-rf-2026-11-06-2 同一 Apple 商店的多笔待管理订阅只提供一个区域和入口', async () => {
    probes.snapshot!.account!.storeSubscriptions = [
      storeSubscription({ id: 'month' }),
      storeSubscription({
        id: 'year',
        interval: 'year',
        productId: 'pressay_pro_yearly_v1',
        status: 'payment_due',
      }),
    ];
    const renderer = mount();

    expect(managementLinks(renderer.root)).toHaveLength(1);
    expect(managementRegions(renderer.root)).toHaveLength(1);
    expect(JSON.stringify(renderer.toJSON())).toContain('Monthly Pro');
    expect(JSON.stringify(renderer.toJSON())).toContain('Annual Pro');

    await act(async () => {
      managementLinks(renderer.root)[0]!.props.onPress();
    });

    expect(probes.manage).toHaveBeenCalledOnce();
    act(() => renderer.unmount());
  });

  it('pressay-rf-2026-11-06-2 Free 账户不展示已到期且关闭续订的 active 历史记录', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-06T00:00:00.000Z'));
    probes.snapshot!.account!.storeSubscriptions = [
      storeSubscription({ id: 'month', accessExpiresAt: '2026-11-05T00:00:00.000Z' }),
      storeSubscription({
        id: 'year',
        interval: 'year',
        accessExpiresAt: '2026-11-06T00:00:00.000Z',
      }),
      storeSubscription({ id: 'no-access', accessExpiresAt: null }),
    ];
    const renderer = mount();

    expect(managementLinks(renderer.root)).toHaveLength(0);
    expect(managementRegions(renderer.root)).toHaveLength(0);
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Restore purchases'),
    ).toBe(true);
    act(() => renderer.unmount());
  });

  it('pressay-rf-2026-11-06-2 已到期但仍可能续扣的订阅继续提供取消入口', () => {
    probes.snapshot!.account!.storeSubscriptions = [
      storeSubscription({ autoRenews: true, accessExpiresAt: '2020-01-01T00:00:00.000Z' }),
    ];
    const renderer = mount();

    expect(managementLinks(renderer.root)).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it('pressay-rf-2026-11-06-2 跨商店订阅共用一个区域，Google 各商品仍能分别管理和换周期', async () => {
    probes.snapshot!.channel = 'google_play';
    probes.snapshot!.account!.storeSubscriptions = [
      storeSubscription({ id: 'apple' }),
      storeSubscription({ id: 'google', provider: 'google_play', canSwitchInterval: true }),
      storeSubscription({
        id: 'google-year',
        provider: 'google_play',
        interval: 'year',
        productId: 'pressay_pro_yearly_v1',
      }),
    ];
    const renderer = mount();

    expect(managementRegions(renderer.root)).toHaveLength(1);
    const links = managementLinks(renderer.root);

    expect(links).toHaveLength(3);

    await act(async () => {
      links[0]!.props.onPress();
      links[1]!.props.onPress();
      links[2]!.props.onPress();
    });

    expect(probes.open).toHaveBeenCalledWith(
      'https://play.google.com/store/account/subscriptions?sku=pressay_pro_monthly_v1&package=com.deepflywheel.pressay',
    );
    expect(probes.open).toHaveBeenCalledWith(
      'https://play.google.com/store/account/subscriptions?sku=pressay_pro_yearly_v1&package=com.deepflywheel.pressay',
    );
    expect(probes.manage).toHaveBeenCalledOnce();
    const switchButton = buttons(renderer.root).find(
      (node) => node.props.accessibilityLabel === 'Change billing period',
    );

    expect(switchButton).toBeDefined();
    act(() => renderer.unmount());
  });

  it('pressay-rf-2026-11-06-2 月付结束再买年付只显示当前年付管理，取消续订未到期仍保留', async () => {
    const subscription = (
      id: string,
      interval: 'month' | 'year',
      status: BillingStoreSubscriptionView['status'],
    ): BillingStoreSubscriptionView => ({
      id,
      provider: 'apple',
      interval,
      productId: `pressay_pro_${interval === 'month' ? 'monthly' : 'yearly'}_v1`,
      basePlanId: null,
      status,
      autoRenews: false,
      accessExpiresAt: status === 'ended' ? null : '2030-01-01T00:00:00.000Z',
      managementUrl: 'https://apps.apple.com/account/subscriptions',
      canSwitchInterval: false,
    });
    probes.snapshot!.account!.storeSubscriptions = [
      subscription('old-month', 'month', 'ended'),
      subscription('current-year', 'year', 'active'),
    ];
    probes.snapshot!.products = [];
    probes.snapshot!.context!.canPurchase = false;
    const renderer = mount();
    const management = () => managementLinks(renderer.root);

    expect(management()).toHaveLength(1);
    expect(JSON.stringify(renderer.toJSON())).toContain('Annual Pro');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Monthly Pro');

    await act(async () => {
      management()[0]!.props.onPress();
    });

    expect(probes.manage).toHaveBeenCalledOnce();
    probes.snapshot!.account!.storeSubscriptions = [
      subscription('old-month', 'month', 'ended'),
      subscription('current-year', 'year', 'ended'),
    ];
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <PurchasesScreen onBack={() => undefined} />
        </LocaleProvider>,
      ),
    );

    expect(management()).toHaveLength(0);
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Restore purchases'),
    ).toBe(true);
    act(() => renderer.unmount());
  });

  it.each(['processing', 'payment_due'] as const)(
    'pressay-rf-2026-11-06-2 %s 订阅仍有管理入口',
    (status) => {
      probes.snapshot!.account!.storeSubscriptions = [
        {
          id: 'pending',
          provider: 'apple',
          interval: 'month',
          productId: 'pressay_pro_monthly_v1',
          basePlanId: null,
          status,
          autoRenews: null,
          accessExpiresAt: null,
          managementUrl: null,
          canSwitchInterval: false,
        },
      ];
      const renderer = mount();

      expect(managementLinks(renderer.root)).toHaveLength(1);
      act(() => renderer.unmount());
    },
  );

  it('订阅前说明 Pro 相比 Free 多了什么（App Review 3.1.2(c)）', () => {
    const renderer = mount();
    expect(JSON.stringify(renderer.toJSON())).toContain(
      'Pro gives you unlimited real-time processing.',
    );
    act(() => renderer.unmount());
  });

  it('续费扣款失败期间显示欠费提示，不写自动续订已开启', () => {
    probes.snapshot!.account!.storeSubscriptions = [
      {
        id: 'due',
        provider: 'apple',
        interval: 'month',
        productId: 'pressay_pro_monthly_v1',
        basePlanId: null,
        status: 'payment_due',
        autoRenews: true,
        accessExpiresAt: null,
        managementUrl: null,
        canSwitchInterval: false,
      },
    ];
    const renderer = mount();
    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain('Renewal payment failed. Update your payment method.');
    expect(text).not.toContain('Auto-renewal is on.');
    expect(managementLinks(renderer.root)).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it('显示实际年度总和，需明确接受，默认选择年度', async () => {
    const renderer = mount();

    expect(JSON.stringify(renderer.toJSON())).toContain('US$119.99 per year, billed annually');
    expect(button(renderer.root, 'Subscribe to Pro').props.disabled).toBe(true);
    const checkbox = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'checkbox',
    )[0]!;
    act(() => checkbox.props.onPress());

    expect(button(renderer.root, 'Subscribe to Pro').props.disabled).toBe(false);

    await act(async () => {
      button(renderer.root, 'Subscribe to Pro').props.onPress();
    });

    expect(probes.buy).toHaveBeenCalledWith('year', 'en-US', null);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('View website pricing');
    act(() => renderer.unmount());
  });
  it.each(['loading', 'confirming', 'error', 'conflict', 'empty'] as const)(
    '%s 时移除缓存报价与结算操作',
    (status) => {
      probes.snapshot!.status = status;
      const renderer = mount();
      const labels = buttons(renderer.root).map((node) => node.props.accessibilityLabel);
      expect(labels).not.toContain('Subscribe to Pro');
      expect(JSON.stringify(renderer.toJSON())).not.toContain('US$119.99');
      expect(
        renderer.root.findAll((node) => node.props.accessibilityRole === 'checkbox'),
      ).toHaveLength(0);
      act(() => renderer.unmount());
    },
  );
  it.each([
    ['EUR', 120, null],
    ['USD', 185, null],
    ['USD', 180, null],
    ['USD', 90, 'Save 50%'],
  ] as const)('年付折扣只比较同币种的真实报价 %s %s', (currencyCode, price, expected) => {
    const annual = probes.snapshot!.products[1]!;
    Object.assign(annual, { currencyCode, price, priceString: String(price) });
    const renderer = mount();
    const text = JSON.stringify(renderer.toJSON());
    if (expected) expect(text).toContain(expected);
    else expect(text).not.toMatch(/Save [0-9]+%/u);
    act(() => renderer.unmount());
  });
  it('切换周期或刷新报价后再次确认，付款使用最终选择', async () => {
    const renderer = mount();
    const control = (role: string) =>
      renderer.root.findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === role,
      );
    const accept = () => act(() => control('checkbox')[0]!.props.onPress());
    const purchase = () => button(renderer.root, 'Subscribe to Pro');
    accept();
    expect(purchase().props.disabled).toBe(false);
    act(() => control('radio')[1]!.props.onPress());
    expect(control('radio')[1]!.props.accessibilityState.checked).toBe(true);
    expect(purchase().props.disabled).toBe(true);
    accept();
    expect(purchase().props.disabled).toBe(false);
    probes.snapshot!.products[0]!.price = 17;
    probes.snapshot!.products[0]!.priceString = 'US$17.00';
    probes.snapshot = { ...probes.snapshot! };
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <PurchasesScreen onBack={() => undefined} />
        </LocaleProvider>,
      ),
    );
    expect(purchase().props.disabled).toBe(true);
    expect(control('checkbox')[0]!.props.accessibilityState.checked).toBe(false);
    expect(JSON.stringify(renderer.toJSON())).toContain('US$17.00');
    accept();
    await act(async () => purchase().props.onPress());
    expect(probes.buy).toHaveBeenCalledWith('month', 'en-US', null);
    act(() => renderer.unmount());
  });
  it('Google Play 更换周期只展示目标套餐，单独确认后携带当前订阅', async () => {
    const subscription = storeSubscription({ provider: 'google_play', canSwitchInterval: true });
    probes.snapshot!.channel = 'google_play';
    probes.snapshot!.context!.store = 'google_play';
    probes.snapshot!.context!.canPurchase = false;
    probes.snapshot!.account!.storeSubscriptions = [subscription];
    const renderer = mount();
    const change = () => button(renderer.root, 'Change billing period');
    act(() => change().props.onPress());
    expect(change().props.disabled).toBe(true);
    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain('US$119.99');
    expect(text).not.toContain('US$15.00');
    expect(text).not.toContain('Save 33%');
    expect(text).toContain('Your current plan is Pressay Pro Monthly.');
    expect(managementRegions(renderer.root)).toHaveLength(0);
    const checkbox = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'checkbox',
    )[0]!;
    act(() => checkbox.props.onPress());
    await act(async () => change().props.onPress());
    expect(probes.buy).toHaveBeenCalledWith('year', 'en-US', subscription);
    act(() => renderer.unmount());
  });
  it('允许购买但没有商店报价时仅提供重试，不展示空的购买页', async () => {
    probes.snapshot!.products = [];
    const renderer = mount();
    const previous = probes.refresh.mock.calls.length;
    await act(async () => button(renderer.root, 'Retry').props.onPress());
    expect(probes.refresh).toHaveBeenCalledTimes(previous + 1);
    expect(probes.buy).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Subscribe to Pro');
    act(() => renderer.unmount());
  });
  it('恢复为空后可回到实时套餐，不发起购买', async () => {
    probes.snapshot!.status = 'empty';
    const renderer = mount();
    const previous = probes.refresh.mock.calls.length;
    await act(async () => button(renderer.root, 'View plans').props.onPress());
    expect(probes.refresh).toHaveBeenCalledTimes(previous + 1);
    expect(probes.restore).not.toHaveBeenCalled();
    expect(probes.buy).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
  it('归属冲突时只引导核对购买账号或联系支持', async () => {
    probes.snapshot!.status = 'conflict';
    const openAccount = vi.fn();
    const renderer = mount();
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <PurchasesScreen onBack={() => undefined} onOpenAccount={openAccount} />
        </LocaleProvider>,
      ),
    );
    expect(buttons(renderer.root).map((node) => node.props.accessibilityLabel)).toEqual([
      'Back',
      'Account Settings',
      'Contact us',
    ]);
    act(() => button(renderer.root, 'Account Settings').props.onPress());
    expect(openAccount).toHaveBeenCalledOnce();
    await act(async () => button(renderer.root, 'Contact us').props.onPress());
    expect(probes.open).not.toHaveBeenCalled();
    expect(button(renderer.root, 'Copy email address')).toBeDefined();
    expect(probes.restore).not.toHaveBeenCalled();
    expect(probes.buy).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
  it('保持未完成的购买不可购买，提供刷新而非失败或成功', () => {
    probes.snapshot!.status = 'pending';
    const renderer = mount();

    expect(buttons(renderer.root).map((node) => node.props.accessibilityLabel)).not.toContain(
      'Subscribe to Pro',
    );
    expect(JSON.stringify(renderer.toJSON())).not.toContain('US$119.99');
    expect(button(renderer.root, 'Refresh status').props.disabled).toBe(false);
    const text = JSON.stringify(renderer.toJSON());

    expect(text).toContain('The purchase has not been confirmed yet');
    expect(text).not.toContain('Your Pro access is confirmed.');
    act(() => renderer.unmount());
  });
  it('仅打开本地化网站的 APK，不发送登录凭证', async () => {
    probes.snapshot = { ...probes.snapshot!, channel: 'website', context: null, products: [] };
    const renderer = mount();
    await act(async () => {
      button(renderer.root, 'View website pricing').props.onPress();
    });

    expect(probes.open).toHaveBeenCalledWith('https://pressay.ai/en/pricing/');
    expect(
      buttons(renderer.root).some((node) => node.props.accessibilityLabel === 'Subscribe to Pro'),
    ).toBe(false);
    act(() => renderer.unmount());
  });
  for (const [locale, prefix] of [
    ['en-US', 'en'],
    ['zh-CN', 'zh-hans'],
    ['zh-TW', 'zh-hant'],
  ] as const) {
    it.each([false, true])(
      `pressay-rf-2026-11-09-3 Android官网账单进入有效路由 ${locale}（Development=%s）`,
      async (development) => {
        probes.developmentBuild = development;
        probes.platform = 'android';
        probes.snapshot = { ...probes.snapshot!, channel: 'website', context: null, products: [] };
        probes.snapshot.account!.subscription = {
          id: 'stripe-subscription',
          revision: 1,
          state: 'active',
          renews: true,
          periodStartsAt: '2026-11-09T00:00:00Z',
          periodEndsAt: '2026-12-09T00:00:00Z',
          scheduledChange: null,
          processingChangeId: null,
          offer: {
            id: 'pressay_pro_monthly_usd_v2',
            productId: 'pressay_pro',
            plan: 'pro',
            interval: 'month',
            intervalCount: 1,
            amountMinor: 1500,
            currency: 'USD',
            taxInclusive: false,
            purchaseMode: 'subscription',
          },
        };
        const renderer = mount(locale);
        // pressay-rf-2026-11-09-5: The website's billing button has indicated the management direction.
        expect(JSON.stringify(renderer.toJSON())).not.toContain(
          translate(locale, 'mobile.billing.stripe_management'),
        );
        await act(async () => {
          button(
            renderer.root,
            translate(locale, 'mobile.billing.website_billing'),
          ).props.onPress();
        });
        const origin = development ? 'http://127.0.0.1:10041' : 'https://pressay.ai';

        expect(probes.open).toHaveBeenCalledExactlyOnceWith(
          `${origin}/${prefix}/billing-subscription/`,
        );
        act(() => renderer.unmount());
      },
    );
  }
  it('不暴露未信任 Play 安装的网站购买回退', () => {
    probes.snapshot = { ...probes.snapshot!, channel: 'unavailable', context: null, products: [] };
    const renderer = mount();

    expect(JSON.stringify(renderer.toJSON())).not.toContain('View website pricing');
    expect(JSON.stringify(renderer.toJSON())).toContain('Purchases are unavailable');
    act(() => renderer.unmount());
  });
  it('不处于永久不可用状态，仍处于购买准备中', () => {
    probes.snapshot = {
      ...probes.snapshot!,
      channel: 'unavailable',
      status: 'idle',
      context: null,
      products: [],
    };
    const renderer = mount();
    const text = JSON.stringify(renderer.toJSON());

    expect(text).toContain('Purchases are unavailable');
    expect(text).not.toContain('Preparing purchase information');
    act(() => renderer.unmount());
  });
});
