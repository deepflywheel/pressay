import { legacyCommands, useBillingSchemas } from './schema-fixture.js';
import { randomUUID } from 'node:crypto';
import { PRO_OFFERS } from '@pressay/billing-catalog';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getPool, withTransaction } from '../../src/platform/db/database.js';
import { registerBillingRoutes } from '../../src/modules/billing/routes.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { betaProRepository } from '../../src/data-access/beta-pro.repository.js';
import { quotaPolicyRepository } from '../../src/data-access/quota-policy.repository.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { configureBilling } from '../../src/modules/billing/runtime.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import {
  createOrder,
  processOrder,
  processCommand,
  reconcileOrder,
} from '../../src/modules/billing/service.js';
import { settlePayment, settleRefund } from '../../src/modules/billing/settlement.js';
import {
  accountForUser,
  accountView,
  saveSubscription,
  saveCheckout,
  findOrder,
  orderView,
  createCommand,
  commandView,
  claimTasks,
  finishTask,
  ingestEvent,
  recordBillingDeletionIntent,
  readBillingMetrics,
} from '../../src/modules/billing/repository.js';
import { processBillingTask } from '../../src/modules/billing/worker.js';
import { BillingError, OFFERS, type TaskRow } from '../../src/modules/billing/model.js';
import {
  billingTestConfig,
  configureBillingFixture,
  billingUser,
  prepareMonthlyStripeOrder,
  prepareMonthlyStripePayment,
  fakeProvider,
  acceptance,
  metadata,
  legacyChangeFixture,
} from './fixture.js';

let app: FastifyInstance;
useBillingSchemas(() => {});
beforeEach(async () => {
  configureBillingFixture(fakeProvider());
  await getPool().query(
    'TRUNCATE users,billing_accounts,billing_metrics,billing_events,billing_tasks CASCADE',
  );
  app = Fastify();
  await app.register(async (routes) => registerBillingRoutes(routes), { prefix: '/api' });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});

async function headers(user: string) {
  return { authorization: `Bearer ${(await sessionRepository.create(user, 3600)).token}` };
}
async function taskFor(id: string): Promise<TaskRow> {
  // The enqueue moment in PostgreSQL is in microseconds; the retrieval occurs in the next millisecond tick, ensuring that new tasks are not misinterpreted as not yet due.
  const tasks = await claimTasks(
    100,
    randomUUID(),
    new Date(Date.now() + 1),
    new Date(Date.now() + 300000),
  );
  const task = tasks.find((t) => t.target_id === id);
  if (!task) throw new Error('Missing task');
  return task;
}

it('[billing.catalog-local] 供应商离线或停购不改变公开牌价，也不会访问Provider', async () => {
  const provider = fakeProvider();
  configureBilling({ ...billingTestConfig, enabled: false }, provider);

  const response = await app.inject('/api/v1/billing/offers');
  expect(response.statusCode).toBe(200);
  expect(response.json().offers).toEqual(OFFERS);
  expect(response.json().offers).toEqual(PRO_OFFERS);

  for (const fn of Object.values(provider)) expect(fn).not.toHaveBeenCalled();

  expect((await accountView(await billingUser(), 'free')).purchasableOfferIds).toEqual([]);
});
it('[billing.recurring-prices] Pro月价1500美分、年价12000美分均为实际自动续订总价', async () => {
  const response = await app.inject('/api/v1/billing/offers');
  expect(response.json().offers).toHaveLength(2);
  expect(
    response
      .json()
      .offers.map((o: Record<string, unknown>) => [
        o.plan,
        o.interval,
        o.amountMinor,
        o.currency,
        o.purchaseMode,
      ]),
  ).toEqual([
    ['pro', 'month', 1500, 'USD', 'subscription'],
    ['pro', 'year', 12000, 'USD', 'subscription'],
  ]);
});
it('[billing.enterprise-display-only] Enterprise仅联系销售且拒绝构造可购买套餐', async () => {
  expect((await app.inject('/api/v1/billing/plans')).json().plans[2]).toEqual({
    id: 'enterprise',
    action: 'contact_sales',
  });

  const user = await billingUser();
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/orders',
    headers: await headers(user),
    payload: { requestId: randomUUID(), offerId: 'enterprise', acceptance },
  });
  expect(response.statusCode).toBe(409);
  expect(await accountForUser(user)).toBeNull();
  expect((await getPool().query('SELECT id FROM billing_orders')).rows).toHaveLength(0);
});
it('[billing.order-read-isolated] 订单读取仅查本地，错误账户与不存在订单同为404', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const provider = fakeProvider();
  configureBillingFixture(provider);

  expect(
    (
      await app.inject({
        url: `/api/v1/billing/orders/${pendingCheckout.order.id}`,
        headers: await headers(pendingCheckout.user),
      })
    ).statusCode,
  ).toBe(200);

  const other = await headers(await billingUser());
  for (const id of [pendingCheckout.order.id, randomUUID()])
    expect(
      (await app.inject({ url: `/api/v1/billing/orders/${id}`, headers: other })).statusCode,
    ).toBe(404);
  for (const fn of Object.values(provider)) expect(fn).not.toHaveBeenCalled();
});
it('[billing.reconcile-coalesced] 重复主动对账复用同一任务与已实收grant', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  await Promise.all(
    Array.from({ length: 4 }, () => reconcileOrder(purchase.user, purchase.order.id)),
  );
  expect(
    (await getPool().query('SELECT id FROM billing_tasks WHERE target_id=$1', [purchase.order.id]))
      .rows,
  ).toHaveLength(1);

  const task = await taskFor(purchase.order.id);
  expect(await processOrder(purchase.order.id, task)).toBe(true);

  for (const table of ['billing_transactions', 'billing_grants'])
    expect((await getPool().query(`SELECT id FROM ${table}`)).rows).toHaveLength(1);

  expect((await orderView(purchase.order.id)).status).toBe('paid');
});
it('[billing.reconcile-accepted] Provider离线仍以202接收对账，任务可在恢复后处理', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const provider = fakeProvider();
  configureBillingFixture(provider);

  const result = await app.inject({
    method: 'POST',
    url: `/api/v1/billing/orders/${pendingCheckout.order.id}/reconcile`,
    headers: await headers(pendingCheckout.user),
  });
  expect(result.statusCode).toBe(202);
  expect(result.json().status).toBe('pending');

  const task = await taskFor(pendingCheckout.order.id);
  await expect(processOrder(pendingCheckout.order.id, task)).rejects.toThrow();

  await finishTask(task, true, 'provider_unavailable');
  expect(
    (await getPool().query('SELECT state FROM billing_tasks WHERE id=$1', [task.id])).rows[0].state,
  ).toBe('pending');
  expect((await readPaidEntitlement(pendingCheckout.user)).active).toBe(false);
});
it(
  '[billing.command-before-provider] 先持久化命令，未来安排核验确认不产生实收或新权益',
  legacyCommands,
  async () => {
    const purchase = await prepareMonthlyStripePayment();
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);

    const change = await legacyChangeFixture(purchase.user, {
      requestId: randomUUID(),
      subscriptionId: purchase.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end',
    });
    expect(change.state).toBe('processing');
    expect(provider.change).not.toHaveBeenCalled();

    provider.change = vi.fn(async () => ({ ...purchase.remote, cancelAtPeriodEnd: true }));

    await processCommand(change.id, await taskFor(change.id));
    expect((await commandView(change.id, purchase.user)).state).toBe('confirmed');
    expect((await getPool().query('SELECT id FROM billing_transactions')).rows).toHaveLength(0);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
  },
);
it(
  '[billing.command-input-guard] 退役路由拒绝旧动作及立即生效、金额和供应商字段',
  legacyCommands,
  async () => {
    const purchase = await prepareMonthlyStripePayment();
    const auth = await headers(purchase.user);
    for (const patch of [
      { action: 'resume' },
      { action: 'cancel_at_period_end', effectiveAt: 'now' },
      { action: 'cancel_at_period_end', amountMinor: 1 },
      { action: 'cancel_at_period_end', providerSubscriptionId: purchase.remote.id },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/billing/subscription-changes',
        headers: auth,
        payload: {
          requestId: randomUUID(),
          subscriptionId: purchase.subscription.id,
          expectedRevision: 0,
          ...patch,
        },
      });
      expect(response.statusCode).toBe(404);
    }

    expect((await getPool().query('SELECT id FROM billing_commands')).rows).toHaveLength(0);
  },
);
it(
  '[billing.command-read-only] 命令读取不访问Provider，后台完成后读取confirmed',
  legacyCommands,
  async () => {
    const purchase = await prepareMonthlyStripePayment();
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);

    const c = await createCommand(purchase.user, {
      requestId: randomUUID(),
      subscriptionId: purchase.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end',
    });
    expect((await commandView(c.id, purchase.user)).state).toBe('processing');

    for (const fn of Object.values(provider)) expect(fn).not.toHaveBeenCalled();
    provider.change = vi.fn(async () => ({ ...purchase.remote, cancelAtPeriodEnd: true }));

    await processCommand(c.id, await taskFor(c.id));
    expect((await commandView(c.id, purchase.user)).state).toBe('confirmed');
    expect(provider.change).toHaveBeenCalledOnce();

    const next = await prepareMonthlyStripePayment();
    const body = {
      requestId: randomUUID(),
      subscriptionId: next.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end' as const,
    };
    const rejected = await createCommand(next.user, body);
    provider.change = vi.fn(async () => {
      throw new BillingError('conflict');
    });

    await processCommand(rejected.id, await taskFor(rejected.id));
    expect(await commandView(rejected.id, next.user)).toMatchObject({
      state: 'failed',
      failureCode: 'conflict',
    });
    await expect(createCommand(next.user, { ...body, requestId: randomUUID() })).rejects.toThrow();

    const refreshed = await accountView(next.user, 'free');
    expect(refreshed.actions).toEqual(['open_portal']);

    const retried = await createCommand(next.user, {
      ...body,
      requestId: randomUUID(),
      expectedRevision: refreshed.subscription!.revision,
    });
    expect(retried.id).not.toBe(rejected.id);
    expect(retried.state).toBe('processing');
  },
);
it('[billing.subscription-owner] 订阅不得借同Provider标识重新绑定另一账户或外部订单', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const other = await prepareMonthlyStripeOrder();
  for (const patch of [
    { accountId: other.account.id },
    { initialOrderId: other.order.id },
    { accountId: other.account.id, customerId: other.customer, initialOrderId: other.order.id },
  ]) {
    await expect(saveSubscription({ ...purchase.remote, ...patch })).rejects.toThrow();
  }

  expect(
    (
      await getPool().query('SELECT billing_account_id FROM billing_subscriptions WHERE id=$1', [
        purchase.subscription.id,
      ])
    ).rows[0].billing_account_id,
  ).toBe(purchase.account.id);
});
it('[billing.checkout-session-unique] Stripe Session不能被另一个账户的订单复用', async () => {
  const a = await prepareMonthlyStripeOrder();
  const b = await prepareMonthlyStripeOrder();
  const value = (f: typeof a) => ({
    id: 'cs_shared',
    url: 'https://checkout.stripe.com/c/pay/test',
    status: 'open',
    customerId: f.customer,
    subscriptionId: null,
    expiresAt: f.attempt.expires_at,
    accountId: f.account.id,
    orderId: f.order.id,
  });

  await saveCheckout(a.order, a.attempt, value(a));
  await expect(saveCheckout(b.order, b.attempt, value(b))).rejects.toMatchObject({ code: '23505' });
  expect((await orderView(b.order.id)).checkoutUrl).toBeNull();
});
it('[billing.deletion-identity-detach] 删除账户事务解除财务身份，新注册账户无旧权益', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  await userRepository.deleteAccount(purchase.user);
  const row = (
    await getPool().query('SELECT user_id,detached_at FROM billing_accounts WHERE id=$1', [
      purchase.account.id,
    ])
  ).rows[0];

  expect(row.user_id).toBeNull();
  expect(row.detached_at).toBeInstanceOf(Date);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
  expect(await accountForUser(await billingUser())).toBeNull();
});
it('[billing.deletion-cleanup-authorization] 清理确认必须有已受理的账户注销授权', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await expect(
    getPool().query('UPDATE billing_accounts SET deletion_cleanup_confirmed_at=now() WHERE id=$1', [
      purchase.account.id,
    ]),
  ).rejects.toMatchObject({ code: '23514' });

  await withTransaction((tx) =>
    recordBillingDeletionIntent(purchase.user, 'verified-challenge', tx),
  );
  const row = (
    await getPool().query(
      'SELECT deletion_accepted_at,deletion_cleanup_confirmed_at FROM billing_accounts WHERE id=$1',
      [purchase.account.id],
    )
  ).rows[0];

  expect(row.deletion_accepted_at).toBeInstanceOf(Date);
  expect(row.deletion_cleanup_confirmed_at).toBeNull();
});
it('[billing.event-task-atomic] 事件任务写入失败时事件也回滚，原事件可安全重试', async () => {
  const event = {
    id: 'evt_atomic',
    type: 'invoice.paid',
    objectType: 'invoice' as const,
    objectId: 'in_atomic',
    createdAt: new Date(),
  };
  await getPool().query(
    "CREATE FUNCTION reject_task_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'task unavailable'; END $$",
  );
  await getPool().query(
    'CREATE TRIGGER reject_task BEFORE INSERT ON billing_tasks FOR EACH ROW EXECUTE FUNCTION reject_task_insert()',
  );
  try {
    await expect(ingestEvent(event, Buffer.from('same'))).rejects.toThrow();
    expect((await getPool().query('SELECT id FROM billing_events')).rows).toHaveLength(0);
  } finally {
    await getPool().query('DROP TRIGGER reject_task ON billing_tasks');
    await getPool().query('DROP FUNCTION reject_task_insert()');
  }

  await ingestEvent(event, Buffer.from('same'));
  expect((await getPool().query('SELECT id FROM billing_events')).rows).toHaveLength(1);
  expect((await getPool().query('SELECT id FROM billing_tasks')).rows).toHaveLength(1);
});
it('[billing.old-event-current-facts] 很旧的通知仍主动核验当前订阅与Invoice并履约', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const provider = fakeProvider({ remote: purchase.remote, payment: purchase.payment });
  configureBillingFixture(provider);
  await ingestEvent(
    {
      id: 'evt_old',
      type: 'customer.subscription.created',
      objectType: 'subscription',
      objectId: purchase.remote.id,
      createdAt: new Date(0),
    },
    Buffer.from('old'),
  );
  const event = (
    await getPool().query("SELECT id FROM billing_events WHERE provider_event_id='evt_old'")
  ).rows[0];

  await processBillingTask(await taskFor(event.id));
  expect(provider.subscription).toHaveBeenCalledWith(purchase.remote.id);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
});
it('[billing.event-expired-lease] 已接收事件重投可恢复过期任务，不重复创建工作', async () => {
  const event = {
    id: 'evt_retry',
    type: 'invoice.paid',
    objectType: 'invoice' as const,
    objectId: 'in_retry',
    createdAt: new Date(),
  };
  await ingestEvent(event, Buffer.from('same'));
  const id = (await getPool().query('SELECT id FROM billing_events')).rows[0].id;
  const old = await taskFor(id);
  await getPool().query(
    "UPDATE billing_tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
    [old.id],
  );
  await ingestEvent(event, Buffer.from('same'));
  const replacement = await taskFor(id);
  expect(replacement.id).toBe(old.id);
  expect(replacement.lease_token).not.toBe(old.lease_token);
  expect((await getPool().query('SELECT id FROM billing_tasks')).rows).toHaveLength(1);
});
it(
  '[billing.command-unknown-recovery] Provider变更响应未知保持原processing命令，以相同键恢复确认',
  legacyCommands,
  async () => {
    const purchase = await prepareMonthlyStripePayment();
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);
    const c = await createCommand(purchase.user, {
      requestId: randomUUID(),
      subscriptionId: purchase.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end',
    });
    provider.change = vi
      .fn()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValue({ ...purchase.remote, cancelAtPeriodEnd: true });

    const task = await taskFor(c.id);
    await expect(processCommand(c.id, task)).rejects.toThrow('response lost');
    expect((await commandView(c.id)).state).toBe('processing');

    await processCommand(c.id, task);
    expect(
      vi.mocked(provider.change).mock.calls.map((call) => call[1].provider_idempotency_key),
    ).toEqual([c.provider_idempotency_key, c.provider_idempotency_key]);
    expect((await commandView(c.id)).state).toBe('confirmed');
  },
);
it(
  '[billing.command-offer-snapshot] 切换保存目标报价和法律确认，取消动作不伪造目标或挑战',
  legacyCommands,
  async () => {
    const purchase = await prepareMonthlyStripePayment();
    const c = await createCommand(
      purchase.user,
      {
        requestId: randomUUID(),
        subscriptionId: purchase.subscription.id,
        expectedRevision: 0,
        action: 'switch_interval',
        offerId: OFFERS[1]!.id,
        acceptance,
      },
      { productId: 'prod_pressay', priceId: 'price_yearly', taxCode: 'txcd_fixture' },
    );
    expect(c).toMatchObject({
      target_offer_id: OFFERS[1]!.id,
      target_provider_price_id: 'price_yearly',
      terms_version: acceptance.termsVersion,
      refund_policy_version: acceptance.refundPolicyVersion,
      acceptance_locale: acceptance.locale,
      verification_challenge_digest: null,
    });
    expect(c.accepted_at).toBeInstanceOf(Date);

    const other = await prepareMonthlyStripePayment();
    const cancel = await createCommand(other.user, {
      requestId: randomUUID(),
      subscriptionId: other.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end',
    });
    expect(cancel).toMatchObject({
      target_offer_id: null,
      target_provider_price_id: null,
      accepted_at: null,
      verification_challenge_digest: null,
    });
  },
);
it('[billing.grant-original-period] 取消与全额退款保留原grant区间，通过追加调整撤权', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const before = (await getPool().query('SELECT * FROM billing_grants')).rows;
  await saveSubscription({ ...purchase.remote, cancelAtPeriodEnd: true });
  await settleRefund(
    {
      id: 're_immutable',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'succeeded',
      chargeId: purchase.payment.charge.id,
      paymentIntentId: purchase.payment.intent.id,
      createdAt: purchase.start,
      reason: null,
      failureReason: null,
      metadata,
    },
    null,
  );
  expect((await getPool().query('SELECT * FROM billing_grants')).rows).toEqual(before);
  expect((await getPool().query('SELECT kind FROM billing_adjustments')).rows).toEqual([
    { kind: 'revoke' },
  ]);
});
it('[billing.order-catalog-immutable] Catalog变化后重放保持原金额周期和法律确认快照', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const before = await findOrder(pendingCheckout.order.id);
  const provider = fakeProvider();
  provider.catalog = vi.fn(async () => ({
    productId: 'prod_changed',
    priceId: 'price_changed',
    taxCode: 'txcd_changed',
  }));
  configureBillingFixture(provider);

  await createOrder(pendingCheckout.user, pendingCheckout.body);
  expect(await findOrder(pendingCheckout.order.id)).toEqual(before);

  const paid = await prepareMonthlyStripePayment();
  await settlePayment(paid.subscription, {
    ...paid.payment,
    invoice: { ...paid.payment.invoice, providerTaxAmount: null, automaticTaxStatus: 'failed' },
  });
  const paidSnapshot = await findOrder(paid.order.id);
  const paymentId = (
    await getPool().query('SELECT id FROM billing_transactions WHERE order_id=$1', [paid.order.id])
  ).rows[0].id as string;
  const grantSnapshot = (
    await getPool().query('SELECT * FROM billing_grants WHERE transaction_id=$1', [paymentId])
  ).rows;
  const saleSnapshot = (
    await getPool().query(
      "SELECT * FROM billing_tax_entries WHERE transaction_id=$1 AND kind='sale'",
      [paymentId],
    )
  ).rows[0];

  expect(paidSnapshot).toMatchObject({
    status: 'paid',
    tax_collected_minor: null,
    tax_due_minor: null,
  });

  const replay = await createOrder(paid.user, paid.body);
  expect(replay).toMatchObject({
    status: 'paid',
    serviceStartsAt: new Date(paid.start * 1000).toISOString(),
    serviceEndsAt: new Date(paid.end * 1000).toISOString(),
  });
  expect(await findOrder(paid.order.id)).toEqual(paidSnapshot);

  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', 'finance-snapshot@example.com');
  resetServerEnvForTests();
  const actor = await userRepository.findOrCreateByEmail('finance-snapshot@example.com');
  const session = await withTransaction((client) =>
    sessionRepository.createAdmin(actor.id, 3600, client),
  );
  const { executeBillingOperation } = await import('../../src/modules/billing/operations.js');
  await executeBillingOperation(
    {
      environment: 'sandbox',
      operation: 'tax_correction',
      reason: '补足原成交未知税额',
      paymentId,
      collectedMinor: 100,
      dueMinor: 120,
      taxSourceVersion: 'authority:2026-11',
      reference: 'tax:immutable-order',
    },
    session.token,
  );
  expect(await findOrder(paid.order.id)).toEqual(paidSnapshot);
  expect(
    (await getPool().query('SELECT * FROM billing_grants WHERE transaction_id=$1', [paymentId]))
      .rows,
  ).toEqual(grantSnapshot);
  expect(
    (await getPool().query('SELECT * FROM billing_tax_entries WHERE id=$1', [saleSnapshot.id]))
      .rows[0],
  ).toEqual(saleSnapshot);
  expect(
    (
      await getPool().query(
        "SELECT reverses_id,gross_minor,collected_minor,due_minor,tax_source_version,buyer_country,buyer_subdivision FROM billing_tax_entries WHERE transaction_id=$1 AND kind='correction'",
        [paymentId],
      )
    ).rows[0],
  ).toEqual({
    reverses_id: saleSnapshot.id,
    gross_minor: '0',
    collected_minor: '100',
    due_minor: '120',
    tax_source_version: 'authority:2026-11',
    buyer_country: saleSnapshot.buyer_country,
    buyer_subdivision: saleSnapshot.buyer_subdivision,
  });
  expect(
    (
      await getPool().query('SELECT amount_minor,currency FROM billing_transactions WHERE id=$1', [
        paymentId,
      ])
    ).rows[0],
  ).toEqual({ amount_minor: '1500', currency: 'USD' });
  expect((await readPaidEntitlement(paid.user)).paidThrough).toBe(
    new Date(paid.end * 1000).toISOString(),
  );

  await createOrder(paid.user, paid.body);
  expect(await findOrder(paid.order.id)).toEqual(paidSnapshot);
  expect(provider.catalog).not.toHaveBeenCalled();
  expect(provider.customer).not.toHaveBeenCalled();
});
it('[billing.metrics-environment-first-payment] 同一环境指标唯一，第一次实收只增加当前环境', async () => {
  await getPool().query(
    "INSERT INTO billing_metrics(environment,monthly_pro_users_total,yearly_pro_users_total,updated_at) VALUES ('live',7,8,now())",
  );
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 1, yearlyProUsersTotal: 0 });
  expect(
    (
      await getPool().query(
        "SELECT monthly_pro_users_total FROM billing_metrics WHERE environment='live'",
      )
    ).rows[0].monthly_pro_users_total,
  ).toBe('7');
  await expect(
    getPool().query("INSERT INTO billing_metrics(environment,updated_at) VALUES ('sandbox',now())"),
  ).rejects.toMatchObject({ code: '23505' });
});
it('[billing.beta-commercial-cutover] 收费关闭公测权益但保留领取事实，不转换为付费授权', async () => {
  const user = await billingUser();
  await betaProRepository.claim(user);
  expect(
    (await getPool().query('SELECT user_id FROM beta_pro_grants WHERE user_id=$1', [user])).rows,
  ).toHaveLength(1);
  expect((await quotaPolicyRepository.effectivePolicy(user, 'free')).source).toBe('free');
  expect((await readPaidEntitlement(user)).active).toBe(false);
  expect(await accountForUser(user)).toBeNull();
});

it('[admin.billing-metrics-snapshot] 两个指标始终来自同一提交快照，更新不能撕裂读值', async () => {
  await getPool().query(
    "INSERT INTO billing_metrics(environment,monthly_pro_users_total,yearly_pro_users_total,updated_at) VALUES ('sandbox',2,1,now())",
  );
  await Promise.all([
    (async () => {
      for (let n = 2; n < 12; n++)
        await getPool().query(
          "UPDATE billing_metrics SET monthly_pro_users_total=$1,yearly_pro_users_total=$2 WHERE environment='sandbox'",
          [n * 2, n],
        );
    })(),
    (async () => {
      for (let n = 0; n < 15; n++) {
        const metrics = await readBillingMetrics();
        expect(metrics.monthlyProUsersTotal).toBe(metrics.yearlyProUsersTotal * 2);
      }
    })(),
  ]);
});
it('[billing.order-unknown-checkout] Session响应未知不换本地身份或幂等键，重试恢复原Checkout', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();

  const auth = await headers(pendingCheckout.user);
  for (const extra of [
    { amountMinor: 1 },
    { currency: 'EUR' },
    { returnUrl: 'https://attacker.test/' },
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/orders',
      headers: auth,
      payload: { ...pendingCheckout.body, ...extra },
    });
    expect(response.statusCode).toBe(400);
  }
  const provider = fakeProvider();
  configureBillingFixture(provider);
  const result = {
    id: 'cs_recovered',
    url: 'https://checkout.stripe.com/c/pay/test',
    status: 'open',
    customerId: pendingCheckout.customer,
    subscriptionId: null,
    expiresAt: pendingCheckout.attempt.expires_at,
    accountId: pendingCheckout.account.id,
    orderId: pendingCheckout.order.id,
  };
  provider.checkout = vi
    .fn()
    .mockRejectedValueOnce(new Error('response lost'))
    .mockResolvedValue(result);

  const task = await taskFor(pendingCheckout.order.id);
  await expect(processOrder(pendingCheckout.order.id, task)).rejects.toThrow('response lost');
  expect((await orderView(pendingCheckout.order.id)).checkoutState).toBe('preparing');

  await processOrder(pendingCheckout.order.id, task);
  expect(
    vi.mocked(provider.checkout).mock.calls.map((call) => call[2].provider_idempotency_key),
  ).toEqual([
    pendingCheckout.attempt.provider_idempotency_key,
    pendingCheckout.attempt.provider_idempotency_key,
  ]);
  expect(
    (
      await getPool().query('SELECT id FROM billing_checkout_attempts WHERE order_id=$1', [
        pendingCheckout.order.id,
      ])
    ).rows,
  ).toEqual([{ id: pendingCheckout.attempt.id }]);
  expect((await orderView(pendingCheckout.order.id)).checkoutUrl).toBe(result.url);
});

it('没有Stripe Customer时Portal按契约返回409，已有Customer只打开本账户Portal', async () => {
  const provider = fakeProvider();
  configureBillingFixture(provider);
  const auth = await headers(await billingUser());
  const request = {
    method: 'POST' as const,
    url: '/api/v1/billing/portal-sessions',
    headers: auth,
    payload: { locale: 'en-US' },
  };

  const response = await app.inject(request);
  expect(response.statusCode).toBe(409);
  expect(response.json().code).toBe('conflict');
  expect(provider.portal).not.toHaveBeenCalled();

  const pendingCheckout = await prepareMonthlyStripeOrder();
  const result = await app.inject({ ...request, headers: await headers(pendingCheckout.user) });
  expect(result.statusCode).toBe(200);
  expect(provider.portal).toHaveBeenCalledWith(pendingCheckout.customer, 'en-US');
});
