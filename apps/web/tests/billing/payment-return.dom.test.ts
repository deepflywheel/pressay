// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { BillingOrderView } from '@pressay/contracts';
import { billingApi, BillingError } from '../../src/lib/billing';
import BillingPage from '../../src/react/billing';
import { act, click, mount, settle, type Mounted } from '../support/react-dom';
import {
  id,
  month,
  year,
  free,
  active,
  order,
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

it('回跳确认paid后替换为账单地址，手动刷新不重复核验', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, pathname: '/en/billing/return/', search: `?orderId=${id}` },
  });
  const reconcile = vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  const read = vi.spyOn(billingApi, 'order').mockResolvedValue({ ...order, status: 'paid' });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.paid);
  expect(reconcile).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledWith(`/en/billing-subscription/#orderId=${id}`);
  await click(button(copy.refresh));
  await settle();

  expect(reconcile).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
  expect(billingApi.account).toHaveBeenCalledOnce();
});

it('回跳缺少本地订单ID时不发核验请求', async () => {
  const reconcile = vi.spyOn(billingApi, 'reconcile');
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.inaccessible);
  expect(reconcile).not.toHaveBeenCalled();
  expect(button(copy.refresh)).toBeUndefined();
});
it.each(['expired', 'refunded', 'reversed'] as const)(
  '回跳展示订单%s，不伪造成功',
  async (status) => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, search: `?orderId=${id}` },
    });
    vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
    vi.spyOn(billingApi, 'order').mockResolvedValue({ ...order, status });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
    await settle();

    expect(mounted.container.textContent).toContain(
      status === 'expired' ? copy.expired : copy.adjusted,
    );
  },
);
it('订单不存在显示不可访问，错误后可手动重读恢复', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  vi.spyOn(billingApi, 'reconcile')
    .mockRejectedValueOnce(new BillingError('report_defect', 404))
    .mockResolvedValue(order);
  vi.spyOn(billingApi, 'order').mockResolvedValue({ ...order, status: 'paid' });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.inaccessible);
  await click(button(copy.refresh));
  await settle();

  expect(mounted.container.textContent).toContain(copy.paid);
});

it.each([204, 401, 503])('换号先注销网站会话，响应%s有明确恢复路径', async (status) => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status }));
  vi.stubGlobal('fetch', fetcher);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();
  await click(button(copy.changeAccount));
  await settle();

  expect(fetcher).toHaveBeenCalledWith(
    '/api/v1/auth/website-sessions/current',
    expect.objectContaining({ method: 'DELETE', credentials: 'same-origin', cache: 'no-store' }),
  );
  if (status === 503) {
    expect(replace).not.toHaveBeenCalled();
    expect(mounted.container.textContent).toContain(copy.failed);
  } else expect(replace).toHaveBeenCalledWith('/en/login/?next=%2Fen%2Fsubscribe%2F');
});

it.each([
  ['billing', 'available'],
  ['billing', 'disabled'],
  ['subscribe', 'disabled'],
] as const)(
  '重新打开%s（%s）时通过本地pendingOrderId继续原订单，不另下单',
  async (mode, availability) => {
    vi.mocked(billingApi.account).mockResolvedValue({
      ...free,
      availability,
      purchasableOfferIds: [],
      pendingOrderId: id,
    });
    const create = vi.spyOn(billingApi, 'createOrder');
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode });
    await settle();

    expect(
      mounted.container.querySelector(`a[href="/en/billing/return/?orderId=${id}"]`)?.textContent,
    ).toBe(copy.continue);
    expect(create).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  },
);
it('取消Checkout后的open订单只显示继续，用户明确点击后重读订单再跳转', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  const reconcile = vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  const read = vi.spyOn(billingApi, 'order').mockResolvedValue(order);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.paymentIncomplete);
  expect(assign).not.toHaveBeenCalled();
  expect(disabled(button(copy.continue))).toBe(false);
  await click(button(copy.continue));
  await settle();

  expect(read).toHaveBeenCalledTimes(2);
  expect(reconcile).toHaveBeenCalledOnce();
  expect(assign).toHaveBeenCalledWith(order.checkoutUrl);
});
it('继续付款前订单已过期时不使用旧URL，保留过期状态', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  vi.spyOn(billingApi, 'order')
    .mockResolvedValueOnce(order)
    .mockResolvedValue({
      ...order,
      status: 'expired',
      checkoutState: 'expired',
      checkoutUrl: null,
    });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();
  await click(button(copy.continue));
  await settle();

  expect(assign).not.toHaveBeenCalled();
  expect(mounted.container.textContent).toContain(copy.expired);
  expect(button(copy.continue)).toBeUndefined();
});
it('继续付款时订单已支付，转到账单成功核验而不再打开Checkout', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  vi.spyOn(billingApi, 'order')
    .mockResolvedValueOnce(order)
    .mockResolvedValue({ ...order, status: 'paid' });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();
  await click(button(copy.continue));

  expect(replace).toHaveBeenCalledWith(`/en/billing-subscription/#orderId=${id}`);
  expect(assign).not.toHaveBeenCalled();
});
it('支付核验等待时换号，停止旧账户轮询且不触发导航', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  const pending = deferred<BillingOrderView>();
  vi.spyOn(billingApi, 'order').mockReturnValueOnce(pending.promise).mockResolvedValue(order);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();
  vi.mocked(billingApi.session).mockResolvedValue(identity('other@example.com'));
  await act(async () => {
    window.dispatchEvent(new Event('pressay:auth-changed'));
  });
  await settle();
  await act(async () => {
    pending.resolve({ ...order, status: 'paid' });
  });

  expect(replace).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  expect(mounted.container.textContent).toContain('other@example.com');
});
it('继续付款读取失败时可重试，不创建新订单', async () => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  vi.spyOn(billingApi, 'order')
    .mockResolvedValueOnce(order)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(order);
  const create = vi.spyOn(billingApi, 'createOrder');
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();
  await click(button(copy.continue));
  await settle();

  expect(mounted.container.textContent).toContain(copy.failed);
  await click(button(copy.continue));
  await settle();

  expect(create).not.toHaveBeenCalled();
  expect(assign).toHaveBeenCalledWith(order.checkoutUrl);
});
it.each([
  { scenario: '迟到请求成功', failure: false },
  { scenario: '迟到请求失败', failure: true },
])('继续付款的迟到回执换号后失效（$scenario）', async ({ failure }) => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search: `?orderId=${id}` },
  });
  vi.spyOn(billingApi, 'reconcile').mockResolvedValue(order);
  let resolve!: (value: BillingOrderView) => void;
  let reject!: (error: Error) => void;
  vi.spyOn(billingApi, 'order')
    .mockResolvedValueOnce(order)
    .mockReturnValueOnce(
      new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      }),
    )
    .mockResolvedValue(order);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'return' });
  await settle();
  await click(button(copy.continue));
  vi.mocked(billingApi.session).mockResolvedValue(identity('new@example.com'));
  await act(async () => window.dispatchEvent(new Event('pressay:auth-changed')));
  await settle();
  await act(async () => (failure ? reject(new BillingError('reauth', 401)) : resolve(order)));
  await settle();

  expect(mounted.container.textContent).toContain('new@example.com');
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

function paymentMarker() {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...window.location,
      hostname: '127.0.0.1',
      pathname: '/en/billing-subscription/',
      search: '',
      hash: `#orderId=${id}`,
    },
  });
  return vi.spyOn(history, 'replaceState');
}
it.each([month, year])(
  '账单页核验已付订单后显示实际周期与当前邮箱，关闭后不重复（$interval）',
  async (offer) => {
    const clear = paymentMarker();
    vi.mocked(billingApi.account).mockResolvedValue(active);
    const read = vi
      .spyOn(billingApi, 'order')
      .mockResolvedValue({ ...order, offer, status: 'paid' });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();

    expect(clear).toHaveBeenCalledWith(history.state, '', '/en/billing-subscription/');
    expect(read).toHaveBeenCalledWith(id, expect.any(AbortSignal));
    const dialog = document.querySelector('[role="dialog"]')!;

    expect(dialog.textContent).toContain(copy.paymentSuccess);
    expect(dialog.textContent).toContain(
      offer.interval === 'year' ? copy.upgradedYearly : copy.upgradedMonthly,
    );
    expect(dialog.textContent).toContain('a@example.com');
    expect(dialog.querySelector('a')?.getAttribute('href')).toBe('pressay-dev://home');
    expect(assign).not.toHaveBeenCalled();
    await click(dialog.querySelector('button[aria-label="Close"]'));
    await settle();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => window.dispatchEvent(new Event('focus')));
    await settle();

    expect(read).toHaveBeenCalledOnce();
  },
);
it.each([month, year])(
  'Android 官网付款成功显示实际周期并提示返回移动端，不展示或自动打开桌面深链（$interval）',
  async (offer) => {
    paymentMarker();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 13)');
    vi.mocked(billingApi.account).mockResolvedValue(active);
    vi.spyOn(billingApi, 'order').mockResolvedValue({ ...order, offer, status: 'paid' });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();
    const dialog = document.querySelector('[data-payment-success]')!;

    expect(dialog.textContent).toContain(copy.paymentSuccess);
    expect(dialog.textContent).toContain(
      offer.interval === 'year' ? copy.upgradedYearly : copy.upgradedMonthly,
    );
    expect(dialog.textContent).toContain(copy.returnMobile);
    expect(dialog.textContent).not.toContain(copy.openDesktop);
    expect(dialog.querySelector('a[href^="pressay:"]')).toBeNull();
    expect(dialog.querySelector('a[href^="pressay-dev:"]')).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  },
);
it.each(['pending', 'expired', 'refunded'] as const)(
  '跳转标记不能把%s订单变成支付成功',
  async (status) => {
    paymentMarker();
    vi.mocked(billingApi.account).mockResolvedValue(active);
    vi.spyOn(billingApi, 'order').mockResolvedValue({ ...order, status });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
    await settle();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);
it('普通账单访问与已无Pro权益的旧已付订单不弹升级成功', async () => {
  vi.mocked(billingApi.account).mockResolvedValue(active);
  const read = vi.spyOn(billingApi, 'order').mockResolvedValue({ ...order, status: 'paid' });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();

  expect(read).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await mounted.unmount();
  paymentMarker();
  vi.mocked(billingApi.account).mockResolvedValue(free);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();

  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it.each(['success', 'failure'])('成功弹窗的迟到订单响应不能影响另一账户（%s）', async (result) => {
  paymentMarker();
  vi.mocked(billingApi.account).mockResolvedValue(active);
  const pending = deferred<BillingOrderView>();
  vi.spyOn(billingApi, 'order')
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValue(new BillingError('reread_then_retry', 404));
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  vi.mocked(billingApi.session).mockResolvedValue(identity('b@example.com'));
  await act(async () => window.dispatchEvent(new Event('pressay:auth-changed')));
  await settle();
  await act(async () => {
    if (result === 'success') pending.resolve({ ...order, status: 'paid' });
    else pending.reject(new Error('旧账户的迟到请求失败'));
  });
  await settle();

  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(mounted.container.textContent).not.toContain('a@example.com');
});
