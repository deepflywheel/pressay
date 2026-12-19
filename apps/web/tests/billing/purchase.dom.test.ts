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

it('CAT-01/02 默认年付仍需主动同意，展示月价10与总价120、省33%', async () => {
  const create = vi.spyOn(billingApi, 'createOrder').mockResolvedValue(order);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(mounted.container.textContent).toContain('a@example.com');
  expect(mounted.container.textContent).toContain(copy.account);
  expect(button(copy.changeAccount)).toBeDefined();
  expect(mounted.container.textContent).toContain(copy.renewalNotice);
  expect(mounted.container.textContent).not.toContain(copy.deletion);
  expect(mounted.container.textContent).toContain('$120.00');
  expect(mounted.container.textContent).toContain('Save 33%');
  expect(mounted.container.querySelector('[data-subscribe-monthly]')?.textContent).toBe(
    '$10.00 USD / month',
  );
  expect(mounted.container.querySelector('[data-subscribe-total]')?.textContent).toBe(
    'Billed as one payment of $120.00 USD + applicable tax',
  );
  expect(mounted.container.querySelector('[data-billing-tax]')?.textContent).toBe(copy.taxNotice);
  expect(
    Array.from(mounted.container.querySelectorAll('input[type="radio"]')).map((el) =>
      el.getAttribute('value'),
    ),
  ).toEqual([year.id, month.id]);
  expect(
    mounted.container.querySelector('input[type="radio"]:checked')?.getAttribute('value'),
  ).toBe(year.id);
  expect(mounted.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
  expect(mounted.container.querySelectorAll('[data-slot="checkbox-content"] a')).toHaveLength(2);
  expect(mounted.container.querySelector('a[href="/en/terms/"]')).not.toBeNull();
  expect(mounted.container.querySelector('a[href="/en/refund/"]')).not.toBeNull();
  expect(disabled(button(copy.continue))).toBe(true);

  await click(mounted.container.querySelector('input[type="radio"]'));

  expect(create).not.toHaveBeenCalled();
  expect(disabled(button(copy.continue))).toBe(true);

  await click(mounted.container.querySelector('input[type="checkbox"]'));

  expect(disabled(button(copy.continue))).toBe(false);
  await click(button(copy.continue));
  await settle();

  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      offerId: year.id,
      expectedUserId: identity().user.id,
      requestId: expect.any(String),
      acceptance: {
        locale: 'en-US',
        termsVersion: '2026-11-02',
        refundPolicyVersion: '2026-11-02',
      },
    }),
    expect.any(AbortSignal),
  );
  expect(assign).toHaveBeenCalledWith(order.checkoutUrl);
});
it('改选月付使用月报价，并清除先前的条款同意', async () => {
  const create = vi.spyOn(billingApi, 'createOrder').mockResolvedValue(order);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  await click(mounted.container.querySelector(`input[value="${month.id}"]`));

  expect(mounted.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
  expect(disabled(button(copy.continue))).toBe(true);
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  await click(button(copy.continue));
  await settle();

  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ offerId: month.id }),
    expect.any(AbortSignal),
  );
});
it('年付不可购时不代选月付，必须主动选择并同意', async () => {
  vi.mocked(billingApi.account).mockResolvedValue({ ...free, purchasableOfferIds: [month.id] });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(mounted.container.querySelector('input[type="radio"]:checked')).toBeNull();

  await click(mounted.container.querySelector('input[type="checkbox"]'));

  expect(disabled(button(copy.continue))).toBe(true);
});
it('API-05 网络重试复用同一购买requestId；在途重复点击不另下单', async () => {
  const pending = deferred<BillingOrderView>();
  const create = vi
    .spyOn(billingApi, 'createOrder')
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(() => pending.promise);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();
  await click(mounted.container.querySelector('input[type="radio"]'));
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  await click(button(copy.continue));
  await settle();
  const original = create.mock.calls[0]![0];
  await click(button(copy.continue));
  await click(button(copy.continue));

  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[1]![0]).toEqual(original);
  await act(async () => pending.resolve(order));
  await settle();

  expect(assign).toHaveBeenCalledOnce();
});
it('API-08 换号后丢弃旧账户Checkout回执，重置默认年付但不沿用同意', async () => {
  const pending = deferred<BillingOrderView>();
  vi.spyOn(billingApi, 'createOrder').mockReturnValue(pending.promise);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();
  await click(mounted.container.querySelector('input[type="radio"]'));
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  await click(button(copy.continue));
  vi.mocked(billingApi.session).mockResolvedValue(identity('b@example.com'));
  await act(async () => window.dispatchEvent(new Event('pressay:auth-changed')));
  await settle();
  await act(async () => pending.resolve(order));
  await settle();

  expect(assign).not.toHaveBeenCalled();
  expect(mounted.container.textContent).toContain('b@example.com');
  expect(mounted.container.textContent).not.toContain('a@example.com');
  expect(billingApi.session).toHaveBeenCalledTimes(2);
  expect(vi.mocked(billingApi.createOrder).mock.calls[0]![1]?.aborted).toBe(true);
  expect(mounted.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
  expect(
    mounted.container.querySelector('input[type="radio"]:checked')?.getAttribute('value'),
  ).toBe(year.id);
});
it('CAT-07 CN购买页不提供选择或购买入口', async () => {
  vi.mocked(billingApi.account).mockResolvedValue({
    ...free,
    purchasableOfferIds: [],
    availability: 'unsupported_realm',
  });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.unsupported);
  expect(mounted.container.querySelector('input')).toBeNull();
  expect(assign).not.toHaveBeenCalled();
});

it('未登录返回当前任务，错误响应不暴露其他账户信息', async () => {
  vi.mocked(billingApi.session).mockRejectedValue(new BillingError('reauth', 401));
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(replace).toHaveBeenCalledWith('/en/login/?next=%2Fen%2Fsubscribe%2F');
  expect(mounted.container.textContent).not.toContain('a@example.com');
});

it('首次加载账户失败时可刷新报价，恢复后仍需主动同意条款', async () => {
  vi.mocked(billingApi.session).mockRejectedValueOnce(new Error('offline'));
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain(copy.failed);
  expect(button(copy.continue)).toBeUndefined();
  await click(button(copy.refresh));
  await settle();

  expect(billingApi.session).toHaveBeenCalledTimes(2);
  expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
  expect(
    mounted.container.querySelector('input[type="radio"]:checked')?.getAttribute('value'),
  ).toBe(year.id);
  expect(disabled(button(copy.continue))).toBe(true);
});

async function subscribe() {
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();
  await click(mounted.container.querySelector('input[type="radio"]'));
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  await click(button(copy.continue));
  await settle();
}
it.each([
  [{ ...order, status: 'paid' as const }, null, '/en/billing-subscription/'],
  [{ ...order, status: 'expired' as const, checkoutState: 'expired' as const }, copy.expired, null],
  [{ ...order, checkoutState: 'expired' as const }, copy.expired, null],
  [{ ...order, checkoutState: 'failed' as const }, copy.failed, null],
  [{ ...order, checkoutState: 'completed' as const }, copy.preparing, null],
])('订单恢复展示真实状态并提供安全下一步 %#', async (value, message, url) => {
  const create = vi.spyOn(billingApi, 'createOrder').mockResolvedValue(value);
  await subscribe();
  if (message) expect(mounted!.container.textContent).toContain(message);
  if (value.status === 'paid')
    expect(replace).toHaveBeenCalledWith(`/en/billing-subscription/#orderId=${id}`);
  else if (url) expect(assign).toHaveBeenCalledWith(url);
  else expect(assign).not.toHaveBeenCalled();
  await click(button(copy.refresh));
  await settle();

  expect(create).toHaveBeenCalledOnce();
});
it('准备中的订单只读轮询，Checkout完成准备后跳转同一订单', async () => {
  vi.spyOn(billingApi, 'createOrder').mockResolvedValue({
    ...order,
    checkoutState: 'preparing',
    checkoutUrl: null,
  });
  const read = vi.spyOn(billingApi, 'order').mockResolvedValue(order);
  await subscribe();

  expect(read).toHaveBeenCalledWith(id, expect.any(AbortSignal));
  expect(assign).toHaveBeenCalledWith(order.checkoutUrl);
});
it('购买冲突重读可购项并清除周期与条款同意，不沿用旧授权', async () => {
  vi.spyOn(billingApi, 'createOrder').mockRejectedValue(new BillingError('reread_then_retry', 409));
  await subscribe();

  expect(mounted!.container.textContent).toContain(copy.conflict);
  expect(mounted!.container.querySelector('input:checked')).toBeNull();
  expect(billingApi.account).toHaveBeenCalledTimes(2);
});
it('新购关闭或没有可购项时不渲染购买表单', async () => {
  vi.mocked(billingApi.account).mockResolvedValue({ ...free, availability: 'disabled' });
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(mounted.container.textContent).toContain(copy.unavailable);
  expect(mounted.container.querySelector('input')).toBeNull();
  await mounted.unmount();
  vi.mocked(billingApi.account).mockResolvedValue(active);
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();

  expect(mounted.container.querySelector('a')?.getAttribute('href')).toBe(
    '/en/billing-subscription/',
  );
  expect(mounted.container.querySelector('input')).toBeNull();
});

it('广播换号与focus都会丢弃旧选择，卸载关闭监听', async () => {
  let listener!: () => void;
  const close = vi.fn();
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      addEventListener(_name: string, callback: () => void) {
        listener = callback;
      }
      close = close;
    },
  );
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();
  await click(mounted.container.querySelector('input[type="radio"]'));
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  await act(async () => listener());
  await settle();

  expect(mounted.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
  expect(
    mounted.container.querySelector('input[type="radio"]:checked')?.getAttribute('value'),
  ).toBe(year.id);
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();

  expect(billingApi.session).toHaveBeenCalledTimes(3);
  await mounted.unmount();
  mounted = undefined;

  expect(close).toHaveBeenCalledOnce();
});

it('购买请求的迟到失败不会使新账户重新登录', async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(billingApi, 'createOrder').mockReturnValue(
    new Promise((_yes, no) => {
      reject = no;
    }),
  );
  await subscribe();
  vi.mocked(billingApi.session).mockResolvedValue(identity('new@example.com'));
  await act(async () => window.dispatchEvent(new Event('pressay:auth-changed')));
  await settle();
  await act(async () => reject(new BillingError('reauth', 401)));
  await settle();

  expect(billingApi.session).toHaveBeenCalledTimes(2);
  expect(mounted!.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
  expect(replace).not.toHaveBeenCalled();
});

it.each([month, year])(
  'RESELECT-01 [pressay-rf-2026-11-03-9] 待付订单不遮挡周期选择，主动确认后按选中报价重新下单（$interval）',
  async (selected) => {
    vi.mocked(billingApi.account).mockResolvedValue({ ...free, pendingOrderId: id });
    const create = vi
      .spyOn(billingApi, 'createOrder')
      .mockResolvedValue({ ...order, offer: selected });
    mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
    await settle();

    expect(mounted.container.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    expect(
      mounted.container.querySelector('input[type="radio"]:checked')?.getAttribute('value'),
    ).toBe(year.id);
    expect(mounted.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
    expect(disabled(button(copy.continue))).toBe(true);
    expect(create).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();

    await click(mounted.container.querySelector(`input[value="${selected.id}"]`));

    expect(create).not.toHaveBeenCalled();
    await click(mounted.container.querySelector('input[type="checkbox"]'));
    await click(button(copy.continue));
    await settle();

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: selected.id }),
      expect.any(AbortSignal),
    );
    expect(assign).toHaveBeenCalledWith(order.checkoutUrl);
  },
);

it('确认页主动换号后清除原条款同意，并重新显示当前购买邮箱', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'subscribe' });
  await settle();
  await click(mounted.container.querySelector('input[type="checkbox"]'));
  vi.mocked(billingApi.session).mockResolvedValue(identity('other@example.com'));
  await click(button(copy.changeAccount));
  await settle();
  expect(replace).toHaveBeenCalled();
  expect(mounted.container.textContent).toContain('other@example.com');
  expect(mounted.container.querySelector('input[type="checkbox"]:checked')).toBeNull();
});
