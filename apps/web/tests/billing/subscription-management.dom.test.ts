// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { billingApi, BillingError } from '../../src/lib/billing';
import BillingPage from '../../src/react/billing';
import { act, click, mount, settle, type Mounted } from '../support/react-dom';
import {
  id,
  month,
  free,
  active,
  copy,
  disabled,
  identity,
  deferred,
  setupBillingDom,
} from './dom-fixtures';

let mounted: Mounted | undefined;
const { assign, replace } = setupBillingDom(async () => {
  await mounted?.unmount();
  mounted = undefined;
});
const button = (text: string) =>
  Array.from(mounted!.container.querySelectorAll('button')).find(
    (value) => value.textContent === text,
  )!;

it('API-08 Portal迟到响应在换号后不能导航', async () => {
  vi.mocked(billingApi.account).mockResolvedValue(active);
  const pending = deferred<{ url: string }>();
  vi.spyOn(billingApi, 'portal').mockReturnValue(pending.promise);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  await click(button(copy.receipt));
  vi.mocked(billingApi.session).mockResolvedValue(identity('b@example.com'));
  await act(async () => window.dispatchEvent(new Event('pressay:auth-changed')));
  await settle();
  await act(async () => pending.resolve({ url: 'https://billing.stripe.com/p/session/x' }));

  expect(assign).not.toHaveBeenCalled();
});

it('无订阅只显示可购动作；CN不提供购买', async () => {
  vi.mocked(billingApi.account).mockResolvedValue({
    ...free,
    availability: 'unsupported_realm',
    purchasableOfferIds: [],
  });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.noSubscription);
  expect(mounted.container.textContent).toContain(copy.unsupported);
  expect(mounted.container.textContent).toContain('—');
});
it.each(['https://billing.stripe.com/p/session/test', 'https://evil.org/p/session/test'])(
  'Portal安全导航验证 %s',
  async (url) => {
    vi.mocked(billingApi.account).mockResolvedValue(active);
    vi.spyOn(billingApi, 'portal').mockResolvedValue({ url });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();
    await click(button(copy.receipt));
    await settle();
    if (url.includes('evil.org')) {
      expect(assign).not.toHaveBeenCalled();
      expect(mounted.container.textContent).toContain(copy.failed);
    } else expect(assign).toHaveBeenCalledWith(url);
  },
);

it('Portal的迟到失败不会使新账户重新登录', async () => {
  vi.mocked(billingApi.account).mockResolvedValue(active);
  let reject!: (error: Error) => void;
  vi.spyOn(billingApi, 'portal').mockReturnValue(
    new Promise((_yes, no) => {
      reject = no;
    }),
  );
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  await click(button(copy.receipt));
  vi.mocked(billingApi.session).mockResolvedValue(identity('new@example.com'));
  await act(async () => window.dispatchEvent(new Event('pressay:auth-changed')));
  await settle();
  await act(async () => reject(new BillingError('reauth', 401)));
  await settle();

  expect(replace).not.toHaveBeenCalled();
});
it.each(['success', 'failure'] as const)('会话刷新%s晚于卸载时丢弃', async (outcome) => {
  let resolve!: (value: typeof free) => void;
  let reject!: (error: Error) => void;
  vi.mocked(billingApi.account).mockReturnValue(
    new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    }),
  );
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  await mounted.unmount();
  mounted = undefined;
  if (outcome === 'success') resolve(free);
  else reject(new BillingError('reauth', 401));
  await settle();

  expect(replace).not.toHaveBeenCalled();
});

it('没有当前订阅时仍展示可购链接', async () => {
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.noSubscription);
  expect(mounted.container.textContent).toContain(copy.noReceipts);
  expect(
    Array.from(mounted.container.querySelectorAll('a')).some(
      (a) => a.getAttribute('href') === '/en/subscribe/',
    ),
  ).toBe(true);
});
it('官网订阅已结束且仍可查收据时按实际权益显示 Free，保留历史管理和新购入口', async () => {
  vi.mocked(billingApi.account).mockResolvedValue({
    ...free,
    actions: ['open_portal'],
    subscription: { ...active.subscription!, state: 'ended', renews: false },
  });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  expect(mounted.container.querySelector('[data-current-plan]')?.textContent).toContain(
    'Pressay Free',
  );
  expect(mounted.container.textContent).toContain(copy.portalHistory);
  expect(mounted.container.textContent).toContain(copy.receiptHelp);
  expect(mounted.container.querySelector('time')).toBeNull();
  expect(button(copy.receipt)).toBeDefined();
  expect(button(copy.subscription)).toBeDefined();
  expect(mounted.container.querySelector('a[href="/en/subscribe/"]')).not.toBeNull();
});

it.each([
  ['payment_due', copy.portalPaymentDue],
  ['processing', copy.portalProcessing],
] as const)('官网订阅 %s 解释当前状态并保留托管入口', async (state, hint) => {
  vi.mocked(billingApi.account).mockResolvedValue({
    ...active,
    subscription: { ...active.subscription!, state, renews: false },
  });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  const panel = mounted.container.querySelector('[data-billing-subscription]');
  expect(panel?.textContent).toContain(hint);
  expect(panel?.textContent).not.toContain(copy.portalHelp);
  expect(button(copy.subscription)).toBeDefined();
});

it('原订单待确认时可继续付款或另选周期，手动刷新确认开通后切换为 Pro 并收起待付操作', async () => {
  vi.mocked(billingApi.account)
    .mockResolvedValueOnce({ ...free, pendingOrderId: id })
    .mockResolvedValue(active);
  const create = vi.spyOn(billingApi, 'createOrder');
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  const panel = mounted.container;
  expect(panel.textContent).toContain(copy.pendingOrder);
  expect(panel.querySelector(`a[href="/en/billing/return/?orderId=${id}"]`)?.textContent).toBe(
    copy.continue,
  );
  expect(panel.querySelector('a[href="/en/subscribe/"]')).not.toBeNull();
  await click(button(copy.refresh));
  await settle();
  expect(billingApi.account).toHaveBeenCalledTimes(2);
  expect(create).not.toHaveBeenCalled();
  expect(panel.querySelector('[data-current-plan]')?.textContent).toContain('Pressay Pro');
  expect(panel.textContent).not.toContain(copy.pendingOrder);
  expect(button(copy.refresh)).toBeUndefined();
  expect(panel.querySelector('a[href*="orderId="]')).toBeNull();
  expect(button(copy.subscription)).toBeDefined();
});

it('Portal冲突按reread_then_retry重读账户，去掉不再可用的旧动作', async () => {
  vi.mocked(billingApi.account).mockResolvedValueOnce(active).mockResolvedValue(free);
  vi.spyOn(billingApi, 'portal').mockRejectedValue(new BillingError('reread_then_retry', 409));
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  await click(button(copy.receipt));
  await settle();

  expect(billingApi.account).toHaveBeenCalledTimes(2);
  expect(mounted.container.textContent).toContain(copy.conflict);
  expect(button(copy.receipt)).toBeUndefined();
  expect(assign).not.toHaveBeenCalled();
});

it('账单三卡仅显示账户、UTC截止及托管入口，退款链接嵌在句中', async () => {
  vi.mocked(billingApi.account).mockResolvedValue(active);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  const panel = mounted.container;

  expect(panel.querySelector('[data-billing-payment]')?.textContent).toContain('January 2, 2027');
  expect(panel.querySelector('time')?.textContent).toContain('00:00:00 UTC');
  expect(panel.querySelector('time')?.getAttribute('dateTime')).toBe(
    active.entitlement.paidThrough,
  );
  expect(button(copy.signOut)).toBeDefined();
  expect(button(copy.deleteAccount)).toBeDefined();
  expect(button(copy.receipt)).toBeDefined();
  expect(button(copy.subscription)).toBeDefined();
  for (const text of [
    'Use another account',
    'Check this email',
    'Monthly',
    '$15.00',
    'Current service period',
    'Next renewal',
    'Cancel renewal',
    'Change billing period',
    'Refresh status',
  ])
    expect(panel.textContent).not.toContain(text);
  const refund = panel.querySelector('a[href="/en/refund/"]');

  expect(refund?.textContent).toBe('refund');
  expect(refund?.closest('p')?.textContent).toBe(
    'Deleting your account immediately ends service without an automatic refund. Cancel Apple or Google Play subscriptions in the original store to stop future charges.',
  );
});
it.each(['receipt', 'subscription'] as const)(
  '%s每次即时申请当前语言Portal，并在等待时禁止重复点击',
  async (key) => {
    vi.mocked(billingApi.account).mockResolvedValue(active);
    const pending = deferred<{ url: string }>();
    const portal = vi.spyOn(billingApi, 'portal').mockReturnValue(pending.promise);
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();
    await click(button(copy[key]));

    expect(disabled(button(copy.receipt))).toBe(true);
    expect(disabled(button(copy.subscription))).toBe(true);
    expect(portal).toHaveBeenCalledWith('en-US', expect.any(AbortSignal));

    await act(async () => pending.resolve({ url: 'https://billing.stripe.com/p/session/test' }));

    expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/session/test');
  },
);

it.each([
  { scenario: '没有 Stripe 订阅', stripe: false },
  { scenario: '有 Stripe 订阅', stripe: true },
])(
  'pressay-rf-2026-11-09-2 官网仅显示Stripe入口，混合商店历史与删号不露出商店链接（$scenario）',
  async ({ stripe }) => {
    const portal = vi
      .spyOn(billingApi, 'portal')
      .mockResolvedValue({ url: 'https://billing.stripe.com/p/session/test' });
    vi.mocked(billingApi.account).mockResolvedValue({
      ...(stripe ? active : free),
      purchasableOfferIds: [],
      entitlement: { source: 'pro', paidThrough: '2027-01-02T00:00:00Z' },
      hasPurchaseConflict: true,
      storeSubscriptions: [
        ...[id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'].map(
          (value) => ({
            id: value,
            provider: 'apple' as const,
            interval: 'year' as const,
            productId: 'pressay_pro_yearly_v1',
            basePlanId: null,
            status: 'ended' as const,
            autoRenews: false,
            accessExpiresAt: null,
            managementUrl: 'https://apps.apple.com/account/subscriptions',
            canSwitchInterval: false,
          }),
        ),
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          provider: 'google_play',
          interval: 'month',
          productId: 'pressay_pro',
          basePlanId: 'monthly',
          status: 'active',
          autoRenews: true,
          accessExpiresAt: '2027-01-02T00:00:00Z',
          managementUrl: 'https://play.google.com/store/account/subscriptions',
          canSwitchInterval: true,
        },
      ],
    });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();

    expect(mounted.container.textContent).toContain(copy.purchaseConflict);
    const subscription = mounted.container.querySelector('[data-billing-subscription]')!;

    expect(subscription.textContent.includes(copy.noSubscription)).toBe(!stripe);
    expect(
      Array.from(mounted.container.querySelectorAll('[data-billing-payment] button')).map(
        (value) => value.textContent,
      ),
    ).toEqual(stripe ? [copy.receipt] : []);
    expect(
      Array.from(subscription.querySelectorAll('button')).map((value) => value.textContent),
    ).toEqual(stripe ? [copy.subscription] : []);
    const storeLinks = () =>
      Array.from(document.querySelectorAll('a')).filter((a) =>
        /apple\.com|google\.com/u.test(a.href),
      );

    expect(storeLinks()).toHaveLength(0);
    vi.spyOn(billingApi, 'challenge').mockResolvedValue({
      challengeToken: 'test-challenge',
      resendAfterSeconds: 0,
    });
    vi.spyOn(billingApi, 'deletionAuth').mockImplementation(async (b) =>
      b.action === 'options'
        ? { kind: 'options', methods: ['email_otp'], current: 'email_otp' }
        : { kind: 'verified', proof: 'proof' },
    );
    await click(button(copy.deleteAccount));
    await settle();
    const dialog = document.querySelector('[data-account-dialog]')!;

    const action = (label: string) =>
      [...dialog.querySelectorAll('button')].find((b) => b.textContent === label)!;
    expect(storeLinks()).toHaveLength(0);
    await click(action(copy.sendCode));
    const input = dialog.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '123456',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(action('Verify'));
    expect(dialog.textContent).toContain('Store subscriptions may continue charging');
    expect(storeLinks()).toHaveLength(0);
    expect(portal).not.toHaveBeenCalled();
    await click(
      Array.from(dialog.querySelectorAll('button')).find(
        (value) => value.textContent === copy.dismiss,
      )!,
    );
    if (stripe) {
      for (const name of [copy.receipt, copy.subscription]) {
        await click(button(name));
        await settle();
      }
      expect(portal).toHaveBeenCalledTimes(2);
      expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/session/test');
    }
  },
);

it.each(['google_play', 'apple'] as const)(
  '已结束的 Stripe 历史与有效 %s 订阅在官网只读',
  async (provider) => {
    vi.mocked(billingApi.account).mockResolvedValue({
      ...active,
      subscription: { ...active.subscription!, state: 'ended' },
      pendingOrderId: id,
      purchasableOfferIds: [month.id],
      storeSubscriptions: [
        {
          id,
          provider,
          interval: 'month',
          productId: 'pressay_pro',
          basePlanId: null,
          status: 'active',
          autoRenews: true,
          accessExpiresAt: active.entitlement.paidThrough!,
          managementUrl: null,
          canSwitchInterval: false,
        },
      ],
    });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();
    const text = mounted.container.textContent;

    expect(text).toContain(provider === 'apple' ? 'Apple App Store' : 'Google Play');
    expect(text).toContain('January 2, 2027');
    expect(button(copy.receipt)).toBeUndefined();
    expect(button(copy.subscription)).toBeUndefined();
    expect(mounted.container.querySelector('[data-billing-subscription] a')).toBeNull();
  },
);
