// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { billingApi } from '../../src/lib/billing';
import { REALTIME_QUOTA_EXPLANATION } from '../../src/content/free-allowance';
import BillingPage from '../../src/react/billing';
import PricingCards from '../../src/react/pricing-cards';
import { act, click, mount, settle, type Mounted } from '../support/react-dom';
import {
  catalog,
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

it('CAT-01 三档首屏展示年付折合月价与月付价，Enterprise只联系销售，Pro只进周期页', async () => {
  mounted = await mount(PricingCards, { locale: 'en-US' });
  await settle();

  expect(billingApi.offers).not.toHaveBeenCalled();
  expect(
    Array.from(mounted.container.querySelectorAll('[data-plan]')).map((el) =>
      el.getAttribute('data-plan'),
    ),
  ).toEqual(['free', 'pro', 'enterprise']);
  expect(mounted.container.querySelector('[data-price-primary]')?.textContent).toBe('$10.00');
  expect(mounted.container.querySelector('[data-price-yearly]')?.textContent).toBe(
    '/ month, billed yearly',
  );
  expect(mounted.container.querySelector('[data-price-monthly]')?.textContent).toBe(
    '$15.00 when billed monthly',
  );
  expect(
    mounted.container.querySelector('[data-plan="enterprise"] [data-plan-price]')?.textContent,
  ).toBe('Custom pricingLet’s discuss the right plan for your team.');
  expect(mounted.container.querySelector('[data-plan-cta="pro"]')?.getAttribute('href')).toBe(
    '/en/subscribe/',
  );
  expect(mounted.container.querySelector('[data-plan-cta="enterprise"]')?.tagName).toBe('BUTTON');
});
it('Free 实时额度说明可悬停查看、点击固定，并可用 Escape 关闭', async () => {
  mounted = await mount(PricingCards, { locale: 'en-US' });
  await settle();
  const trigger = mounted.container.querySelector('[data-feature="unlimited-words"] button')!;
  const dialog = () => document.querySelector('[role="dialog"]');
  const pointer = (target: Element, type: string, pointerType: string) =>
    act(async () => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }));
    });
  const leaveDelay = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 170));
    });

  expect(dialog()).toBeNull();

  await pointer(trigger, 'pointerover', 'mouse');

  expect(dialog()?.textContent).toBe(REALTIME_QUOTA_EXPLANATION['en-US']);
  await pointer(trigger, 'pointerout', 'mouse');
  const content = dialog()!.parentElement!;
  await pointer(content, 'pointerover', 'mouse');
  await leaveDelay();

  expect(dialog()).not.toBeNull();
  await pointer(content, 'pointerout', 'touch');
  await pointer(content, 'pointerover', 'touch');
  await pointer(content, 'pointerout', 'mouse');
  await leaveDelay();

  expect(dialog()).toBeNull();

  await click(trigger);

  expect(dialog()).not.toBeNull();
  await pointer(trigger, 'pointerover', 'mouse');
  await pointer(trigger, 'pointerout', 'mouse');
  await leaveDelay();

  expect(dialog()).not.toBeNull();

  await act(async () => {
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  expect(dialog()).toBeNull();
  await click(trigger);
  await click(trigger);

  expect(dialog()).toBeNull();
});
it('有效Pro不把Free标为当前套餐，Pro指向管理订阅', async () => {
  vi.mocked(billingApi.session).mockResolvedValue({
    ...identity(),
    entitlement: { source: 'pro' },
  });
  vi.mocked(billingApi.account).mockResolvedValue(active);
  mounted = await mount(PricingCards, { locale: 'en-US' });
  await settle();

  expect(mounted.container.querySelector('[data-plan-cta="free"]')?.textContent).not.toContain(
    'Your current plan',
  );
  expect(mounted.container.querySelector('[data-plan-cta="pro"]')?.getAttribute('href')).toBe(
    '/en/billing-subscription/',
  );
});
it('定价卡不显示税费提示，周期确认页按报价含税状态展示', async () => {
  mounted = await mount(PricingCards, { locale: 'en-US' });
  await settle();

  expect(mounted.container.querySelector('[data-billing-tax]')).toBeNull();
  await mounted.unmount();
  vi.mocked(billingApi.offers).mockResolvedValue({
    ...catalog,
    offers: catalog.offers.map((offer) => ({ ...offer, taxInclusive: true })),
  });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(billingApi.offers).toHaveBeenCalledOnce();
  expect(mounted.container.querySelector('[data-billing-tax]')).toBeNull();
  expect(mounted.container.textContent).not.toContain(copy.plusTax);
});

it('套餐接口不可用且未登录时，Pro 牌价仍可见但入口禁用，Free 指向登录', async () => {
  vi.mocked(billingApi.plans).mockRejectedValue(new Error('offline'));
  vi.mocked(billingApi.session).mockRejectedValue(new Error('signed out'));
  mounted = await mount(PricingCards, { locale: 'en-US' });
  await settle();

  expect(mounted.container.querySelector('[data-plan-cta="free"]')?.getAttribute('href')).toBe(
    '/en/login/?next=%2Fen%2Fdownload%2F',
  );
  expect(disabled(mounted.container.querySelector('[data-plan-cta="pro"]')!)).toBe(true);
  expect(mounted.container.querySelector('[data-price-primary]')?.textContent).toBe('$10.00');
  expect(mounted.container.querySelector('[data-price-monthly]')?.textContent).toContain('$15.00');
  expect(billingApi.offers).not.toHaveBeenCalled();
});

it.each(['session', 'plans', 'account'] as const)('定价页卸载后不消费迟到%s快照', async (kind) => {
  let finish!: (value: never) => void;
  vi.mocked(billingApi[kind]).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }) as never,
  );
  mounted = await mount(PricingCards, { locale: 'en-US' });
  await settle();
  await mounted.unmount();
  mounted = undefined;
  finish(
    (kind === 'session'
      ? identity()
      : kind === 'account'
        ? free
        : { plans: [], salesEmail: 'sales@example.com' }) as never,
  );
  await settle();

  expect(assign).not.toHaveBeenCalled();
});
it.each([
  { scenario: '迟到请求成功', failure: false },
  { scenario: '迟到请求失败', failure: true },
])(
  '周期确认页等待实时报价时不显示静态金额，卸载后取消请求且不跳转（$scenario）',
  async ({ failure }) => {
    const pending = deferred<typeof catalog>();
    vi.mocked(billingApi.offers).mockReturnValue(pending.promise);
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
    await settle();
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toContain(copy.loading);
    expect(mounted.container.textContent).not.toContain('$');
    const signal = vi.mocked(billingApi.offers).mock.calls[0]![0]!;
    await mounted.unmount();
    mounted = undefined;
    expect(signal.aborted).toBe(true);
    await act(async () => {
      if (failure) pending.reject(new Error('offline'));
      else pending.resolve(catalog);
    });

    expect(assign).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  },
);
