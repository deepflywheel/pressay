import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PurchaseSnapshot } from './store-purchases';
import type { DisplayLocale } from '@pressay/contracts';

const probes = vi.hoisted(() => ({
  snapshot: null as PurchaseSnapshot | null,
  resume: vi.fn(async () => undefined),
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
    resume: probes.resume,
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
it.each(['en-US', 'zh-CN', 'zh-TW'] as const)(
  '仅显示原始引文，需重新获得同意 (%s)',
  async (locale) => {
    probes.snapshot!.status = 'pending';
    probes.snapshot!.context!.canPurchase = false;
    probes.snapshot!.context!.resumablePurchase = {
      id: 'pending',
      productId: 'pressay_pro_monthly_v1',
      basePlanId: null,
    };
    const renderer = mount(locale);
    const label = translate(locale, 'mobile.billing.resume_payment');

    expect(button(renderer.root, label).props.disabled).toBe(true);
    expect(JSON.stringify(renderer.toJSON())).toContain('US$15.00');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('US$119.99');
    expect(
      renderer.root.findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'radio',
      ),
    ).toHaveLength(0);
    expect(probes.resume).not.toHaveBeenCalled();
    const checkbox = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'checkbox',
    )[0]!;
    act(() => checkbox.props.onPress());

    expect(button(renderer.root, label).props.disabled).toBe(false);

    await act(async () => {
      button(renderer.root, label).props.onPress();
    });

    expect(probes.resume).toHaveBeenCalledTimes(1);
    expect(probes.buy).not.toHaveBeenCalled();
    expect(button(renderer.root, label).props.disabled).toBe(true);
    act(() => renderer.unmount());
  },
);
