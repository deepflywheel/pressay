import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { registerBillingRoutes, registerBillingWebhook } from '../../src/modules/billing/routes.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import {
  acceptance,
  configureBillingFixture,
  billingUser,
  fakeProvider,
  prepareMonthlyStripeOrder,
  prepareMonthlyStripePayment,
} from './fixture.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { OFFERS } from '../../src/modules/billing/model.js';
import { settlePayment } from '../../src/modules/billing/settlement.js';
import { saveSubscription } from '../../src/modules/billing/repository.js';
let db: EmbeddedPostgresDatabase;
let app: FastifyInstance;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 30000);
afterAll(async () => {
  __setPoolForTests(null);
  await db.stop();
});
beforeEach(async () => {
  await db.pool.query('TRUNCATE users,billing_accounts,billing_events,billing_tasks CASCADE');
  configureBillingFixture(fakeProvider());
  app = Fastify();
  await app.register(async (routes) => registerBillingRoutes(routes), { prefix: '/api' });
  await registerBillingWebhook(app);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
});
it('[billing.plan-tiers] 公共计划 API 暴露了三个层次，仅第二页就暴露了两个重复的报价', async () => {
  const plans = await app.inject('/api/v1/billing/plans');
  expect(plans.statusCode).toBe(200);
  expect(plans.json().plans).toEqual([
    { id: 'free', action: 'use_free' },
    { id: 'pro', action: 'choose_pro' },
    { id: 'enterprise', action: 'contact_sales' },
  ]);

  const offers = await app.inject('/api/v1/billing/offers');
  expect(offers.json().offers.map((value: { amountMinor: number }) => value.amountMinor)).toEqual([
    1500, 12000,
  ]);
  expect(plans.json().salesEmail).toBe('pressay@deepflywheel.com');
  expect(plans.json()).not.toHaveProperty('offers');
});
it('[billing.stripe-interval-retired] Stripe 月年切换及命令查询路由退役，账户只返回 Portal 管理动作', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const provider = fakeProvider({ remote: purchase.remote });
  configureBillingFixture(provider);
  const session = await sessionRepository.create(purchase.user, 3600);
  const headers = { authorization: `Bearer ${session.token}` };
  const payload = {
    requestId: randomUUID(),
    subscriptionId: purchase.subscription.id,
    expectedRevision: 0,
    action: 'switch_interval',
    offerId: OFFERS[1]!.id,
    acceptance,
  };

  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/billing/subscription-changes',
        headers,
        payload,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (await app.inject({ url: `/api/v1/billing/subscription-changes/${randomUUID()}`, headers }))
      .statusCode,
  ).toBe(404);
  expect((await app.inject({ url: '/api/v1/billing/account', headers })).json()).toMatchObject({
    switchableOfferIds: [],
    actions: ['open_portal'],
    purchasableOfferIds: [],
  });
  expect((await db.pool.query("SELECT to_regclass('billing_commands') AS legacy")).rows).toEqual([
    { legacy: null },
  ]);
  expect(provider.change).not.toHaveBeenCalled();
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/billing/portal-sessions',
        headers,
        payload: { locale: 'en-US' },
      })
    ).statusCode,
  ).toBe(200);
});

it('Stripe 当前已付期和续订中的原订阅阻止重购，期满终止后可重新选购年付', async () => {
  const current = await prepareMonthlyStripePayment();
  await settlePayment(current.subscription, current.payment);
  const session = await sessionRepository.create(current.user, 3600);
  const headers = { authorization: `Bearer ${session.token}` };
  const payload = { requestId: randomUUID(), offerId: OFFERS[1]!.id, acceptance };

  expect(
    (await app.inject({ method: 'POST', url: '/api/v1/billing/orders', headers, payload }))
      .statusCode,
  ).toBe(409);

  await saveSubscription({ ...current.remote, status: 'cancelled', cancelAtPeriodEnd: false });
  expect(
    (await app.inject({ method: 'POST', url: '/api/v1/billing/orders', headers, payload }))
      .statusCode,
  ).toBe(409);

  const expired = await prepareMonthlyStripePayment();
  const end = Math.floor(Date.now() / 1000) - 1;
  const start = end - 30 * 86400;
  await settlePayment(expired.subscription, {
    ...expired.payment,
    invoice: {
      ...expired.payment.invoice,
      lines: [{ ...expired.payment.invoice.lines[0]!, periodStart: start, periodEnd: end }],
    },
  });
  const expiredSession = await sessionRepository.create(expired.user, 3600);
  const expiredHeaders = { authorization: `Bearer ${expiredSession.token}` };

  expect(
    (await app.inject({ url: '/api/v1/billing/account', headers: expiredHeaders })).json()
      .purchasableOfferIds,
  ).toEqual([]);

  await saveSubscription({
    ...expired.remote,
    status: 'cancelled',
    cancelAtPeriodEnd: false,
    periodStart: new Date(start * 1000),
    periodEnd: new Date(end * 1000),
  });
  expect(
    (await app.inject({ url: '/api/v1/billing/account', headers: expiredHeaders })).json()
      .purchasableOfferIds,
  ).toEqual(OFFERS.map((offer) => offer.id));

  const purchased = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/orders',
    headers: expiredHeaders,
    payload,
  });
  expect(purchased.statusCode).toBe(202);
  expect(purchased.json().offer).toMatchObject({ interval: 'year', amountMinor: 12000 });
});
it('[billing.order-accepted] 认证创建返回 202 并验证不可更改的请求形状', async () => {
  const user = await billingUser();
  const session = await sessionRepository.create(user, 3600);
  const headers = { authorization: `Bearer ${session.token}` };
  const payload = { requestId: randomUUID(), offerId: OFFERS[0]!.id, acceptance };

  const result = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/orders',
    headers,
    payload,
  });
  expect(result.statusCode).toBe(202);
  expect(result.json()).toMatchObject({
    status: 'pending',
    checkoutState: 'preparing',
    checkoutUrl: null,
  });
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/billing/orders',
        headers,
        payload: { ...payload, amountMinor: 1 },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: 'GET',
        url: `/api/v1/billing/orders/${result.json().id}`,
        headers,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `/api/v1/billing/orders/${result.json().id}/reconcile`,
        headers,
      })
    ).statusCode,
  ).toBe(202);
});
it('[billing.order-authentication]私人订单匿名退回 401 份，404 份退回另一个经认证的账号', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  expect((await app.inject(`/api/v1/billing/orders/${pendingCheckout.order.id}`)).statusCode).toBe(
    401,
  );

  const other = await sessionRepository.create(await billingUser(), 3600);
  expect(
    (
      await app.inject({
        url: `/api/v1/billing/orders/${pendingCheckout.order.id}`,
        headers: { authorization: `Bearer ${other.token}` },
      })
    ).statusCode,
  ).toBe(404);
});
it('[billing.shared-stripe-http-limit] 跨实例和接口共享 10 次额度，并发超限时先于业务操作返回 429', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const provider = fakeProvider();
  configureBillingFixture(provider);
  const session = await sessionRepository.create(pendingCheckout.user, 3600);
  const headers = { authorization: `Bearer ${session.token}` };
  const other = await sessionRepository.create(await billingUser(), 3600);
  const second = Fastify();
  await second.register(
    async (routes) => {
      registerBillingRoutes(routes);
      registerMeRoutes(routes);
    },
    { prefix: '/api' },
  );
  await second.ready();
  try {
    const portal = {
      method: 'POST' as const,
      url: '/api/v1/billing/portal-sessions',
      headers,
      payload: { locale: 'en-US' },
    };
    const reconcile = {
      method: 'POST' as const,
      url: `/api/v1/billing/orders/${pendingCheckout.order.id}/reconcile`,
      headers,
    };
    const order = {
      method: 'POST' as const,
      url: '/api/v1/billing/orders',
      headers,
      payload: pendingCheckout.body,
    };
    const deletion = {
      method: 'DELETE' as const,
      url: '/api/v1/me',
      headers,
      payload: { challengeToken: 'invalid', emailOtpCode: '000000' },
    };
    // Let the concurrent requests of this case fall into the same database naturally for minutes.
    await db.pool.query(
      'SELECT pg_sleep(60 - s) FROM (SELECT extract(second FROM now()) AS s) t WHERE s > 57',
    );
    expect(
      (await app.inject({ url: `/api/v1/billing/orders/${pendingCheckout.order.id}`, headers }))
        .statusCode,
    ).toBe(200);
    expect((await app.inject({ ...portal, headers: {} })).statusCode).toBe(401);
    expect(
      (await app.inject({ url: `/api/v1/billing/store-orders/${randomUUID()}`, headers }))
        .statusCode,
    ).toBe(404);
    expect((await db.pool.query('SELECT used FROM billing_http_rate_limits')).rows).toEqual([]);

    expect((await app.inject(order)).statusCode).toBe(202);
    expect((await second.inject(deletion)).statusCode).toBe(400);

    const reconciled = await Promise.all(Array.from({ length: 7 }, () => second.inject(reconcile)));
    expect(reconciled.map((r) => r.statusCode)).toEqual(Array(7).fill(202));

    const results = await Promise.all([app.inject(portal), second.inject(portal)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 429]);

    const denied = results.find((r) => r.statusCode === 429)!;

    expect(denied.headers['retry-after']).toBe('60');
    expect(denied.json().code).toBe('rate_limited');
    expect(provider.portal).toHaveBeenCalledTimes(1);

    for (const input of [order, reconcile, deletion]) {
      expect((await second.inject(input)).statusCode).toBe(429);
    }

    expect(
      (
        await db.pool.query('SELECT used FROM billing_http_rate_limits WHERE user_id=$1', [
          pendingCheckout.user,
        ])
      ).rows,
    ).toEqual([{ used: 14 }]);
    expect(
      (await second.inject({ ...portal, headers: { authorization: `Bearer ${other.token}` } }))
        .statusCode,
    ).toBe(409);

    await db.pool.query(
      "UPDATE billing_http_rate_limits SET minute=minute-interval '1 minute' WHERE user_id=$1",
      [pendingCheckout.user],
    );
    expect((await second.inject(portal)).statusCode).toBe(200);
  } finally {
    await second.close();
  }
});

it('限流存储故障时返回 503 并跳过 Stripe 调用', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const session = await sessionRepository.create(pendingCheckout.user, 3600);
  const provider = fakeProvider();
  configureBillingFixture(provider);
  await db.pool.query('ALTER TABLE billing_http_rate_limits RENAME TO unavailable_counts');
  try {
    const result = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/portal-sessions',
      headers: { authorization: `Bearer ${session.token}` },
      payload: { locale: 'en-US' },
    });
    expect(result.statusCode).toBe(503);
    expect(result.json().code).toBe('upstream_unavailable');
    expect(provider.portal).not.toHaveBeenCalled();
  } finally {
    await db.pool.query('ALTER TABLE unavailable_counts RENAME TO billing_http_rate_limits');
  }
});
it('[billing.webhook-raw-route] [pressay-rf-2026-11-03-10] Webhook 使用新路径和原始字节，退出旧路径，承认重复，拒绝相互冲突的有效载荷', async () => {
  const provider = fakeProvider();
  configureBillingFixture(provider);
  const raw = '{ "id" : "evt_fixture", "spacing" :  1 }';

  const retired = await app.inject({
    method: 'POST',
    url: '/api/billing/stripe-events',
    headers: { 'content-type': 'application/json', 'stripe-signature': 'fixture' },
    payload: raw,
  });
  expect(retired.statusCode).toBe(404);
  expect(provider.event).not.toHaveBeenCalled();

  const first = await app.inject({
    method: 'POST',
    url: '/api/billing/stripe-webhook',
    headers: { 'content-type': 'application/json', 'stripe-signature': 'fixture' },
    payload: raw,
  });
  expect(first.statusCode).toBe(204);
  expect(provider.event).toHaveBeenCalledWith(Buffer.from(raw), 'fixture');
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/billing/stripe-webhook',
        headers: { 'content-type': 'application/json', 'stripe-signature': 'fixture' },
        payload: raw,
      })
    ).statusCode,
  ).toBe(204);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/billing/stripe-webhook',
        headers: { 'content-type': 'application/json', 'stripe-signature': 'fixture' },
        payload: '{"different":true}',
      })
    ).statusCode,
  ).toBe(400);
});
it('[billing.webhook-durable-ack] Webhook 签名无效返回 400，供应商或持久化失败返回 500', async () => {
  const provider = fakeProvider();
  provider.event = vi.fn(() => {
    throw new Error('signature');
  });
  configureBillingFixture(provider);
  const input = {
    method: 'POST' as const,
    url: '/api/billing/stripe-webhook',
    headers: { 'content-type': 'application/json', 'stripe-signature': 'fixture' },
    payload: '{}',
  };

  expect((await app.inject(input)).statusCode).toBe(400);

  configureBillingFixture(fakeProvider());
  await db.pool.query(
    `CREATE FUNCTION reject_billing_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'database unavailable'; END $$`,
  );
  await db.pool.query(
    'CREATE TRIGGER test_event_failure BEFORE INSERT ON billing_events FOR EACH ROW EXECUTE FUNCTION reject_billing_event()',
  );
  try {
    expect((await app.inject(input)).statusCode).toBe(500);
  } finally {
    await db.pool.query('DROP TRIGGER test_event_failure ON billing_events');
    await db.pool.query('DROP FUNCTION reject_billing_event()');
  }

  expect(
    (await app.inject({ ...input, headers: { 'content-type': 'application/json' } })).statusCode,
  ).toBe(400);
});

it('[billing.pending-order-recovery]未完成的 Checkout 是私有的，可回收，并留下两个可选择的报价', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const provider = fakeProvider();
  configureBillingFixture(provider);
  const { saveCheckout } = await import('../../src/modules/billing/repository.js');
  await saveCheckout(pendingCheckout.order, pendingCheckout.attempt, {
    id: 'cs_resumable',
    url: 'https://checkout.stripe.com/c/pay/cs_resumable',
    status: 'open',
    customerId: pendingCheckout.customer,
    subscriptionId: null,
    expiresAt: pendingCheckout.attempt.expires_at,
    accountId: pendingCheckout.account.id,
    orderId: pendingCheckout.order.id,
  });
  const owner = await sessionRepository.create(pendingCheckout.user, 3600);
  const headers = { authorization: `Bearer ${owner.token}` };

  const account = await app.inject({ url: '/api/v1/billing/account', headers });
  expect(account.statusCode).toBe(200);
  expect(account.json()).toMatchObject({
    pendingOrderId: pendingCheckout.order.id,
    purchasableOfferIds: OFFERS.map((offer) => offer.id),
  });

  const replay = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/orders',
    headers,
    payload: pendingCheckout.body,
  });
  expect(replay.statusCode).toBe(202);
  expect(replay.json()).toMatchObject({
    id: pendingCheckout.order.id,
    status: 'pending',
    checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_resumable',
  });

  const resumed = await app.inject({
    method: 'POST',
    url: `/api/v1/billing/orders/${account.json().pendingOrderId}/reconcile`,
    headers,
  });
  expect(resumed.statusCode).toBe(202);
  expect(resumed.json()).toMatchObject({
    id: pendingCheckout.order.id,
    checkoutUrl: replay.json().checkoutUrl,
  });

  const other = await sessionRepository.create(await billingUser(), 3600);
  const otherHeaders = { authorization: `Bearer ${other.token}` };

  const otherAccount = await app.inject({ url: '/api/v1/billing/account', headers: otherHeaders });
  expect(otherAccount.statusCode).toBe(200);
  expect(otherAccount.json().pendingOrderId).toBe(null);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `/api/v1/billing/orders/${pendingCheckout.order.id}/reconcile`,
        headers: otherHeaders,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await db.pool.query('SELECT id FROM billing_orders WHERE billing_account_id=$1', [
        pendingCheckout.account.id,
      ])
    ).rows,
  ).toEqual([{ id: pendingCheckout.order.id }]);
  expect(provider.customer).not.toHaveBeenCalled();
  expect(provider.checkout).not.toHaveBeenCalled();
});

it('确认后切换会话的建单请求返回冲突且不创建订单，使用确认账户重试才可下单', async () => {
  const a = await billingUser();
  const b = await billingUser();
  const payload = {
    requestId: randomUUID(),
    offerId: OFFERS[0]!.id,
    acceptance,
    expectedUserId: a,
  };
  const submit = async (user: string) => {
    const session = await sessionRepository.create(user, 3600);
    return app.inject({
      method: 'POST',
      url: '/api/v1/billing/orders',
      headers: { authorization: `Bearer ${session.token}` },
      payload,
    });
  };
  expect((await submit(b)).statusCode).toBe(409);
  expect((await db.pool.query('SELECT id FROM billing_orders')).rowCount).toBe(0);
  expect((await submit(a)).statusCode).toBe(202);
  expect((await submit(a)).statusCode).toBe(202);
  expect((await db.pool.query('SELECT id FROM billing_orders')).rowCount).toBe(1);
});
