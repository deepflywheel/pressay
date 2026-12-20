import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { createOrder, processOrder } from '../../src/modules/billing/service.js';
import {
  accountView,
  claimTasks,
  finishTask,
  orderView,
  findOrder,
} from '../../src/modules/billing/repository.js';
import { OFFERS } from '../../src/modules/billing/model.js';
import type { ProviderCheckout } from '../../src/modules/billing/provider.js';
import {
  acceptance,
  billingUser,
  configureBillingFixture,
  fakeProvider,
  prepareMonthlyStripePayment,
} from './fixture.js';
let db: EmbeddedPostgresDatabase;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 30000);
afterAll(async () => {
  __setPoolForTests(null);
  await db.stop();
});
beforeEach(async () => {
  await db.pool.query('TRUNCATE billing_accounts,billing_tasks,billing_events,users CASCADE');
  configureBillingFixture();
});
afterEach(() => vi.unstubAllEnvs());
const body = (interval = 0) => ({
  requestId: randomUUID(),
  offerId: OFFERS[interval]!.id,
  acceptance,
});
function fixtureProvider() {
  const sessions = new Map<string, ProviderCheckout>();
  const provider = fakeProvider();
  const checkout = vi.fn(
    async (
      account: Parameters<typeof provider.checkout>[0],
      order: Parameters<typeof provider.checkout>[1],
      attempt: Parameters<typeof provider.checkout>[2],
    ) => {
      const id = `cs_${attempt.id}`;
      const previous = sessions.get(id);
      if (previous) return previous;
      const surface: ProviderCheckout = {
        id,
        url: `https://checkout.stripe.com/c/pay/${id}`,
        status: 'open',
        customerId: account.provider_customer_id!,
        subscriptionId: null,
        expiresAt: new Date(Math.floor(attempt.expires_at.getTime() / 1000) * 1000),
        accountId: account.id,
        orderId: order.id,
      };
      sessions.set(id, surface);
      return surface;
    },
  );
  provider.checkout = checkout;
  provider.readCheckout = vi.fn(async (id) => {
    const session = sessions.get(id);
    if (!session) throw new Error('Missing fixture Checkout');
    return session;
  });
  provider.expireCheckout = vi.fn(async (id) => {
    const closed = { ...(await provider.readCheckout(id)), status: 'expired', url: null };
    sessions.set(id, closed);
    return closed;
  });
  configureBillingFixture(provider);
  return { provider, sessions, checkout };
}
async function runCheckoutCreationTask(id: string) {
  const tasks = await claimTasks(
    100,
    randomUUID(),
    new Date(Date.now() + 1),
    new Date(Date.now() + 300000),
  );
  const task = tasks.find((value) => value.target_id === id)!;
  expect(task).toBeDefined();
  await finishTask(task, !(await processOrder(id, task)));
}
it.each([
  {
    previousInterval: '月付',
    previousOfferId: 'pressay_pro_monthly_usd_v2',
    nextInterval: '年付',
    nextPeriod: 'year',
    nextOfferId: 'pressay_pro_yearly_usd_v2',
    nextPriceId: 'price_yearly',
    nextAmountMinor: '12000',
  },
  {
    previousInterval: '年付',
    previousOfferId: 'pressay_pro_yearly_usd_v2',
    nextInterval: '月付',
    nextPeriod: 'month',
    nextOfferId: 'pressay_pro_monthly_usd_v2',
    nextPriceId: 'price_monthly',
    nextAmountMinor: '1500',
  },
  {
    previousInterval: '月付',
    previousOfferId: 'pressay_pro_monthly_usd_v2',
    nextInterval: '月付',
    nextPeriod: 'month',
    nextOfferId: 'pressay_pro_monthly_usd_v2',
    nextPriceId: 'price_monthly',
    nextAmountMinor: '1500',
  },
])(
  '[billing.order-reselection] [pressay-rf-2026-11-03-9] 未付款的 $previousInterval Checkout 关闭后才可换成 $nextInterval',
  async ({ previousOfferId, nextOfferId, nextPeriod, nextPriceId, nextAmountMinor }) => {
    const { provider, sessions } = fixtureProvider();
    const user = await billingUser();
    const originalBody = { requestId: randomUUID(), offerId: previousOfferId, acceptance };
    const original = await createOrder(user, originalBody);
    await runCheckoutCreationTask(original.id);
    expect((await accountView(user, 'free')).purchasableOfferIds).toEqual([
      'pressay_pro_monthly_usd_v2',
      'pressay_pro_yearly_usd_v2',
    ]);

    const nextBody = { requestId: randomUUID(), offerId: nextOfferId, acceptance };

    const replacement = await createOrder(user, nextBody);
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.offer).toMatchObject({
      id: nextOfferId,
      productId: 'pressay_pro',
      plan: 'pro',
      interval: nextPeriod,
      intervalCount: 1,
      amountMinor: Number(nextAmountMinor),
      currency: 'USD',
      taxInclusive: false,
      purchaseMode: 'subscription',
    });
    expect(replacement.checkoutState).toBe('preparing');
    expect((await orderView(original.id)).status).toBe('expired');
    expect((await orderView(original.id)).checkoutUrl).toBeNull();
    expect([...sessions.values()].every((session) => session.status === 'expired')).toBe(true);

    await runCheckoutCreationTask(replacement.id);
    const next = await orderView(replacement.id);
    expect(next.checkoutUrl).not.toBeNull();
    expect(provider.checkout).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        provider_price_id: nextPriceId,
        amount_minor: nextAmountMinor,
      }),
      expect.anything(),
    );
    expect((await createOrder(user, nextBody)).checkoutUrl).toBe(next.checkoutUrl);
    expect((await createOrder(user, originalBody)).status).toBe('expired');
    expect([...sessions.values()].filter((session) => session.status === 'open')).toHaveLength(1);
  },
);
it('无效接受或过时报价不关闭当前结账', async () => {
  const { provider } = fixtureProvider();
  const user = await billingUser();
  const original = await createOrder(user, body());
  await runCheckoutCreationTask(original.id);
  await expect(
    createOrder(user, { ...body(1), acceptance: { ...acceptance, termsVersion: 'old' } }),
  ).rejects.toThrow();

  provider.catalog = vi.fn(async () => {
    throw new Error('catalog mismatch');
  });

  await expect(createOrder(user, body(1))).rejects.toThrow();
  expect(provider.expireCheckout).not.toHaveBeenCalled();
  expect((await orderView(original.id)).checkoutState).toBe('open');
});
it('未知的先前创建被恢复并关闭后替换', async () => {
  const { provider, sessions, checkout } = fixtureProvider();
  const user = await billingUser();
  const original = await createOrder(user, body());
  provider.checkout = vi.fn(async (...args: Parameters<typeof provider.checkout>) => {
    await checkout(...args);
    throw new Error('response lost');
  });
  const nextBody = body(1);

  await expect(createOrder(user, nextBody)).rejects.toThrow('response lost');
  expect([...sessions.values()]).toHaveLength(1);
  expect((await orderView(original.id)).checkoutState).toBe('preparing');

  provider.checkout = checkout;

  const replacement = await createOrder(user, nextBody);
  expect(replacement.id).not.toBe(original.id);
  expect(checkout.mock.calls[0]![2].provider_idempotency_key).toBe(
    checkout.mock.calls[1]![2].provider_idempotency_key,
  );
  expect([...sessions.values()][0]!.status).toBe('expired');
});
it('关闭月付 Checkout 超时后保留原订单，同一个年付请求可以重试', async () => {
  const { provider, sessions } = fixtureProvider();
  const user = await billingUser();
  const monthlyOrder = await createOrder(user, {
    requestId: randomUUID(),
    offerId: 'pressay_pro_monthly_usd_v2',
    acceptance,
  });
  await runCheckoutCreationTask(monthlyOrder.id);
  const [monthlyCheckout] = sessions.values();
  expect(monthlyCheckout).toMatchObject({ orderId: monthlyOrder.id, status: 'open' });

  const yearlyRequest = {
    requestId: randomUUID(),
    offerId: 'pressay_pro_yearly_usd_v2',
    acceptance,
  };
  vi.mocked(provider.expireCheckout).mockRejectedValueOnce(new Error('timeout'));

  await expect(createOrder(user, yearlyRequest)).rejects.toThrow('timeout');

  expect(provider.expireCheckout).toHaveBeenCalledWith(monthlyCheckout!.id);
  expect((await db.pool.query('SELECT id, status FROM billing_orders')).rows).toEqual([
    { id: monthlyOrder.id, status: 'pending' },
  ]);
  expect(sessions.get(monthlyCheckout!.id)?.status).toBe('open');

  const yearlyOrder = await createOrder(user, yearlyRequest);

  expect(yearlyOrder.id).not.toBe(monthlyOrder.id);
  expect(yearlyOrder.offer.id).toBe('pressay_pro_yearly_usd_v2');
  expect(yearlyOrder.checkoutState).toBe('preparing');
  expect((await orderView(monthlyOrder.id)).status).toBe('expired');
  expect(sessions.get(monthlyCheckout!.id)?.status).toBe('expired');
});
it('完成竞标、过期结算支付，拒绝另一次订阅', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await db.pool.query('UPDATE billing_orders SET subscription_id=NULL WHERE id=$1', [
    purchase.order.id,
  ]);
  await db.pool.query('DELETE FROM billing_subscriptions');
  const surface: ProviderCheckout = {
    id: 'cs_race',
    url: 'https://checkout.stripe.com/c/pay/cs_race',
    status: 'open',
    customerId: purchase.customer,
    subscriptionId: null,
    expiresAt: purchase.attempt.expires_at,
    accountId: purchase.account.id,
    orderId: purchase.order.id,
  };
  const provider = fakeProvider({
    checkout: surface,
    remote: purchase.remote,
    payment: purchase.payment,
  });
  provider.expireCheckout = vi.fn(async () => {
    provider.readCheckout = vi.fn(async () => ({
      ...surface,
      status: 'complete',
      subscriptionId: purchase.remote.id,
    }));
    return { ...surface, status: 'expired' };
  });
  configureBillingFixture(provider);

  await expect(createOrder(purchase.user, body(1))).rejects.toMatchObject({ code: 'conflict' });
  expect((await orderView(purchase.order.id)).status).toBe('paid');
  expect((await db.pool.query('SELECT id FROM billing_orders')).rows).toHaveLength(1);
  expect((await db.pool.query('SELECT id FROM billing_grants')).rows).toHaveLength(1);
});
it('工人租赁占用防止竞争替换，保留原尝试', async () => {
  const { provider } = fixtureProvider();
  const user = await billingUser();
  const original = await createOrder(user, body());
  const [task] = await claimTasks(
    1,
    randomUUID(),
    new Date(Date.now() + 1),
    new Date(Date.now() + 300000),
  );
  const nextBody = body(1);

  await expect(createOrder(user, nextBody)).rejects.toMatchObject({ code: 'upstream_unavailable' });
  expect(provider.checkout).not.toHaveBeenCalled();

  await finishTask(task!, !(await processOrder(original.id, task!)));
  expect((await createOrder(user, nextBody)).id).not.toBe(original.id);
});
it('并发重放永不过期新准备订单', async () => {
  fixtureProvider();
  const user = await billingUser();
  const request = body();

  const results = await Promise.all(Array.from({ length: 5 }, () => createOrder(user, request)));
  expect(new Set(results.map((result) => result.id)).size).toBe(1);
  expect((await findOrder(results[0]!.id)).status).toBe('pending');
});
it('已完成但未付款的 Checkout 仍待处理，无法替换', async () => {
  const { provider, sessions } = fixtureProvider();
  const user = await billingUser();
  const original = await createOrder(user, body());
  await runCheckoutCreationTask(original.id);
  for (const [id, surface] of sessions)
    sessions.set(id, { ...surface, status: 'complete', url: null });

  await expect(createOrder(user, body(1))).rejects.toMatchObject({ code: 'conflict' });
  expect(provider.expireCheckout).not.toHaveBeenCalled();
  expect((await orderView(original.id)).status).toBe('pending');
  expect((await db.pool.query('SELECT id FROM billing_orders')).rows).toHaveLength(1);
});
it('重新选择相同区间使用新验证的 Stripe 价格，而非旧绑定', async () => {
  const { provider } = fixtureProvider();
  const user = await billingUser();
  const original = await createOrder(user, body());
  await runCheckoutCreationTask(original.id);
  provider.catalog = vi.fn(async () => ({
    productId: 'prod_pressay',
    priceId: 'price_monthly_current',
    taxCode: 'txcd_10103000',
  }));

  const replacement = await createOrder(user, body());
  expect((await findOrder(replacement.id)).provider_price_id).toBe('price_monthly_current');
  expect((await findOrder(original.id)).provider_price_id).toBe('price_monthly');
  expect((await orderView(original.id)).checkoutUrl).toBeNull();
});
it('两个不同的年付请求同时替换月付订单时，只留下一个待付款订单和一个可支付 Checkout', async () => {
  const { provider, sessions } = fixtureProvider();
  const user = await billingUser();
  const monthlyOrder = await createOrder(user, {
    requestId: randomUUID(),
    offerId: 'pressay_pro_monthly_usd_v2',
    acceptance,
  });
  await runCheckoutCreationTask(monthlyOrder.id);
  expect([...sessions.values()]).toEqual([
    expect.objectContaining({ orderId: monthlyOrder.id, status: 'open' }),
  ]);

  const requestYearly = () =>
    createOrder(user, {
      requestId: randomUUID(),
      offerId: 'pressay_pro_yearly_usd_v2',
      acceptance,
    });

  // Start the competing request while the first still holds the monthly order lease.
  // After the lease is released, a later request can legitimately replace the new order.
  const expire = vi.mocked(provider.expireCheckout);
  const closeCheckout = expire.getMockImplementation()!;
  expire.mockImplementationOnce(async (id) => {
    await expect(requestYearly()).rejects.toMatchObject({ code: 'upstream_unavailable' });
    return closeCheckout(id);
  });

  const winner = await requestYearly();
  expect(expire).toHaveBeenCalledTimes(1);
  expect((await orderView(monthlyOrder.id)).status).toBe('expired');
  const pendingOrders = await db.pool.query<{ id: string }>(
    "SELECT id FROM billing_orders WHERE status = 'pending'",
  );
  expect(pendingOrders.rows).toHaveLength(1);
  const [yearlyOrder] = pendingOrders.rows;
  expect(winner.id).toBe(yearlyOrder!.id);

  await runCheckoutCreationTask(yearlyOrder!.id);

  expect([...sessions.values()].filter((session) => session.status === 'open')).toEqual([
    expect.objectContaining({ orderId: yearlyOrder!.id }),
  ]);
});
