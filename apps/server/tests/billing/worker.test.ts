import { legacyCommands, useBillingSchemas } from './schema-fixture.js';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type EmbeddedPostgresDatabase } from '../helpers/embedded-postgres.js';

import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { configureBilling } from '../../src/modules/billing/runtime.js';
import {
  installBillingWorker,
  processBillingTask,
  runBillingOnce,
} from '../../src/modules/billing/worker.js';
import { processOrder, processCommand, createOrder } from '../../src/modules/billing/service.js';
import {
  settlePayment,
  settleRefund,
  settleDispute,
} from '../../src/modules/billing/settlement.js';
import {
  accountForUser,
  attemptForOrder,
  createCommand,
  commandView,
  one,
  ingestEvent,
  claimTasks,
  finishTask,
  saveCheckout,
} from '../../src/modules/billing/repository.js';
import {
  BillingError,
  OFFERS,
  type OrderRow,
  type TaskRow,
} from '../../src/modules/billing/model.js';
import {
  configureBillingFixture,
  prepareMonthlyStripePayment,
  prepareMonthlyStripeOrder,
  fakeProvider,
  billingTestConfig,
  billingUser,
  acceptance,
  metadata,
} from './fixture.js';
let db: EmbeddedPostgresDatabase;
useBillingSchemas((selected) => {
  db = selected;
});

beforeEach(async () => {
  await db.pool.query('TRUNCATE users,billing_accounts,billing_tasks,billing_events CASCADE');
  configureBillingFixture();
});
afterEach(() => vi.unstubAllEnvs());
async function claim(target: string): Promise<TaskRow> {
  const task = (
    await claimTasks(100, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
  ).find((value) => value.target_id === target);
  expect(task).toBeDefined();
  return task!;
}
it('启动程序恢复过期租赁，核对本地财务对象，并仅移除完成的 90 天运营记录', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const refund = {
    id: 're_pending',
    livemode: false,
    amount: 500,
    currency: 'usd',
    status: 'pending',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    reason: null,
    failureReason: null,
    metadata,
  };
  const dispute = {
    id: 'dp_open',
    livemode: false,
    amount: 1500,
    currency: 'usd',
    status: 'under_review',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    evidenceDueAt: null,
    metadata,
  };
  await settleRefund(refund, null);
  await settleDispute(dispute, null);
  const provider = fakeProvider({ remote: purchase.remote, payment: purchase.payment });
  provider.refund = vi.fn(async () => refund);
  provider.dispute = vi.fn(async () => dispute);
  configureBillingFixture(provider);
  await db.pool.query(
    "UPDATE billing_tasks SET state='running',lease_token=$2,lease_expires_at=now()-interval '1 minute' WHERE target_id=$1",
    [purchase.order.id, randomUUID()],
  );
  await ingestEvent(
    {
      id: 'evt_old',
      type: 'ignored',
      objectType: 'unknown',
      objectId: null,
      createdAt: new Date(0),
    },
    Buffer.from('old'),
  );
  await db.pool.query(
    "UPDATE billing_events SET received_at=now()-interval '91 days' WHERE provider_event_id='evt_old'",
  );
  const oldTask = randomUUID();
  await db.pool.query(
    "INSERT INTO billing_tasks (id,kind,business_key,state,next_attempt_at,created_at,updated_at) VALUES ($1,'event','sandbox:acct_pressaytest:expired','complete',now(),now()-interval '91 days',now()-interval '91 days')",
    [oldTask],
  );
  const app = Fastify();
  installBillingWorker(app);
  await app.ready();
  // Closing drains the background maintenance sweep without waiting for a timer tick.
  await app.close();
  await db.pool.query(
    "UPDATE billing_tasks SET next_attempt_at=now()-interval '1 second' WHERE state='pending'",
  );
  await runBillingOnce();
  expect(
    (await db.pool.query("SELECT id FROM billing_events WHERE provider_event_id='evt_old'"))
      .rowCount,
  ).toBe(0);
  expect(
    (await db.pool.query('SELECT id FROM billing_tasks WHERE id=$1', [oldTask])).rowCount,
  ).toBe(0);

  const tasks = (await db.pool.query('SELECT kind,state FROM billing_tasks')).rows;
  for (const kind of ['order', 'subscription', 'refund', 'dispute', 'daily_reconciliation'])
    expect(tasks).toContainEqual({ kind, state: 'complete' });

  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  expect((await db.pool.query('SELECT count(*) n FROM billing_transactions')).rows[0].n).toBe('1');
});
it('[billing.http-limit-retention] 维护任务只删除超过一小时的计数', async () => {
  const user = await billingUser();
  await db.pool.query(
    `INSERT INTO billing_http_rate_limits (user_id, minute, used)
     VALUES ($1, date_trunc('minute', now()) - interval '61 minutes', 2),
            ($1, date_trunc('minute', now()), 1)`,
    [user],
  );
  const app = Fastify();
  installBillingWorker(app);
  await app.ready();
  await app.close();
  expect((await db.pool.query('SELECT used FROM billing_http_rate_limits')).rows).toEqual([
    { used: 1 },
  ]);
});
it('双实例同时就绪时仅持锁实例调度，退出后新实例可继续维护', async () => {
  const blocker = await db.pool.connect();
  const first = Fastify();
  const second = Fastify();
  installBillingWorker(first);
  installBillingWorker(second);
  await blocker.query('BEGIN');
  try {
    await blocker.query('LOCK TABLE billing_http_rate_limits IN ACCESS EXCLUSIVE MODE');
    await first.ready();
    await vi.waitFor(async () => {
      const locks = await db.pool.query(
        `SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=740004 AND objid=3
        AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND granted`,
      );
      expect(locks.rowCount).toBe(1);
    });
    await second.ready();
    await second.close();
    expect((await db.pool.query('SELECT id FROM billing_tasks')).rowCount).toBe(0);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await first.close();
    await second.close();
  }
  expect((await db.pool.query('SELECT kind FROM billing_tasks')).rows).toEqual([
    { kind: 'daily_reconciliation' },
  ]);

  const { order } = await prepareMonthlyStripeOrder();
  await db.pool.query('DELETE FROM billing_tasks WHERE target_id=$1', [order.id]);
  const restarted = Fastify();
  installBillingWorker(restarted);
  await restarted.ready();
  await restarted.close();
  expect(
    (await db.pool.query('SELECT kind FROM billing_tasks WHERE target_id=$1', [order.id])).rows,
  ).toEqual([{ kind: 'order' }]);
});
it('未配置的账单启动和停止无提供者工作创建或声明', async () => {
  configureBilling({ ...billingTestConfig, enabled: false, secretKey: '', accountId: '' });
  const app = Fastify();
  installBillingWorker(app);
  await app.ready();
  await app.close();
  expect((await db.pool.query('SELECT count(*) n FROM billing_tasks')).rows[0].n).toBe('0');
});
it('有到期的每日对账时，服务先就绪，首次后台轮询再访问 Stripe', async () => {
  const provider = fakeProvider();
  configureBillingFixture(provider);
  await db.pool.query(
    `INSERT INTO billing_tasks (id,kind,business_key,state,next_attempt_at,created_at,updated_at)
     VALUES ($1,'daily_reconciliation','sandbox:acct_pressaytest:daily:previous','pending',
             now()-interval '1 minute',now(),now())`,
    [randomUUID()],
  );
  const app = Fastify();
  installBillingWorker(app);
  try {
    await app.ready();
    expect(provider.scan).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(provider.scan).toHaveBeenCalled(), { timeout: 5000 });
  } finally {
    await app.close();
  }
});
it('Stripe 不可用时，启动恢复释放订单任务租约并保留待重试任务', async () => {
  const { order } = await prepareMonthlyStripeOrder();
  const provider = fakeProvider();
  vi.mocked(provider.assertAccount).mockRejectedValue(new Error('offline'));
  configureBillingFixture(provider);
  const app = Fastify();
  installBillingWorker(app);
  try {
    await app.ready();

    await vi.waitFor(
      async () => {
        const tasks = await db.pool.query(
          'SELECT state, last_error, lease_token FROM billing_tasks WHERE target_id = $1',
          [order.id],
        );
        expect(tasks.rows).toEqual([
          { state: 'pending', last_error: 'provider_unavailable', lease_token: null },
        ]);
      },
      { timeout: 5000 },
    );
  } finally {
    await app.close();
  }
});
it('已验证对象通知通过同一本地财务处理程序传递，仅保留少量事件参考', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  await db.pool.query(
    "UPDATE billing_subscriptions SET provider_schedule_id='sched_event' WHERE id=$1",
    [purchase.subscription.id],
  );
  const checkout = {
    id: 'cs_event',
    url: null,
    status: 'complete',
    customerId: purchase.customer,
    subscriptionId: purchase.remote.id,
    expiresAt: purchase.attempt.expires_at,
    accountId: purchase.account.id,
    orderId: purchase.order.id,
  };
  const provider = fakeProvider({
    checkout,
    remote: { ...purchase.remote, scheduleId: 'sched_event' },
    payment: purchase.payment,
  });
  provider.refund = vi.fn(async () => ({
    id: 're_event',
    livemode: false,
    amount: 500,
    currency: 'usd',
    status: 'pending',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    reason: null,
    failureReason: null,
    metadata,
  }));
  provider.dispute = vi.fn(async () => ({
    id: 'dp_event',
    livemode: false,
    amount: 500,
    currency: 'usd',
    status: 'under_review',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    evidenceDueAt: null,
    metadata,
  }));
  configureBillingFixture(provider);
  for (const [kind, id] of [
    ['checkout', 'cs_event'],
    ['invoice', purchase.payment.invoice.id],
    ['schedule', 'sched_event'],
    ['refund', 're_event'],
    ['dispute', 'dp_event'],
  ] as const) {
    await ingestEvent(
      {
        id: `evt_${kind}`,
        type: `test.${kind}`,
        objectType: kind,
        objectId: id,
        createdAt: new Date(0),
      },
      Buffer.from(`fixture:${kind}`),
    );
    const event = (await one<{ id: string }>(
      'SELECT id FROM billing_events WHERE provider_event_id=$1',
      [`evt_${kind}`],
    ))!;
    const task = await claim(event.id);
    expect(await processBillingTask(task)).toBe(true);
    await finishTask(task, false);
    expect(
      (await one<{ status: string }>('SELECT status FROM billing_events WHERE id=$1', [event.id]))
        ?.status,
    ).toBe('processed');
  }

  expect((await db.pool.query('SELECT count(*) n FROM billing_transactions')).rows[0].n).toBe('1');
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
});
it('新 checkout 只有在完成耐久准备后，才获取客户，且在返回其 URL 前存储已恢复的绑定', async () => {
  const user = await billingUser();
  const provider = fakeProvider();
  configureBillingFixture(provider);
  const view = await createOrder(user, {
    requestId: randomUUID(),
    offerId: OFFERS[0]!.id,
    acceptance,
  });
  const account = (await accountForUser(user))!;
  const attempt = (await attemptForOrder(view.id))!;
  provider.checkout = vi.fn(async (bound) => ({
    id: 'cs_new',
    url: 'https://checkout.stripe.com/c/pay/cs_new',
    status: 'open',
    customerId: bound.provider_customer_id!,
    subscriptionId: null,
    expiresAt: attempt.expires_at,
    accountId: account.id,
    orderId: view.id,
  }));

  await processOrder(view.id, await claim(view.id));
  expect(provider.customer).toHaveBeenCalledWith(
    expect.objectContaining({ id: account.id, provider_customer_id: null }),
    expect.stringContaining('@example.com'),
  );
  expect((await accountForUser(user))?.provider_customer_id).toBe('cus_recovered');
  expect((await attemptForOrder(view.id))?.checkout_url).toBe(
    'https://checkout.stripe.com/c/pay/cs_new',
  );
});
it('过期的开销订单已关闭并重新读取，待订单过期前', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const past = new Date(Date.now() - 1000);
  await db.pool.query(
    "UPDATE billing_checkout_attempts SET created_at=now()-interval '2 days',expires_at=$2 WHERE id=$1",
    [pendingCheckout.attempt.id, past],
  );
  await db.pool.query(
    "UPDATE billing_orders SET created_at=now()-interval '2 days',expires_at=$2 WHERE id=$1",
    [pendingCheckout.order.id, past],
  );
  const attempt = (await attemptForOrder(pendingCheckout.order.id))!;
  const order = (await one<OrderRow>('SELECT * FROM billing_orders WHERE id=$1', [
    pendingCheckout.order.id,
  ]))!;
  const surface = {
    id: 'cs_old',
    url: 'https://checkout.stripe.com/c/pay/cs_old',
    status: 'open',
    customerId: pendingCheckout.customer,
    subscriptionId: null,
    expiresAt: past,
    accountId: pendingCheckout.account.id,
    orderId: pendingCheckout.order.id,
  };
  await saveCheckout(order, attempt, surface);
  const provider = fakeProvider({ checkout: surface });
  provider.readCheckout = vi
    .fn()
    .mockResolvedValueOnce(surface)
    .mockResolvedValueOnce({ ...surface, status: 'expired', url: null });
  configureBillingFixture(provider);

  expect(await processOrder(pendingCheckout.order.id, await claim(pendingCheckout.order.id))).toBe(
    true,
  );
  expect(provider.expireCheckout).toHaveBeenCalledWith('cs_old');
  expect(provider.readCheckout).toHaveBeenCalledTimes(2);
  expect(
    (
      await one<{ status: string }>('SELECT status FROM billing_orders WHERE id=$1', [
        pendingCheckout.order.id,
      ])
    )?.status,
  ).toBe('expired');
});
it('边界冲突失败，释放订阅高亮槽位', legacyCommands, async () => {
  const purchase = await prepareMonthlyStripePayment();
  const command = await createCommand(purchase.user, {
    requestId: randomUUID(),
    subscriptionId: purchase.subscription.id,
    expectedRevision: 0,
    action: 'cancel_at_period_end',
  });
  const provider = fakeProvider();
  provider.change = vi.fn(async () => {
    throw new BillingError('conflict');
  });
  configureBillingFixture(provider);

  expect(await processCommand(command.id, await claim(command.id))).toBe(true);
  expect((await commandView(command.id)).state).toBe('failed');
  expect(
    (
      await one<{ processing_command_id: string | null }>(
        'SELECT processing_command_id FROM billing_subscriptions WHERE id=$1',
        [purchase.subscription.id],
      )
    )?.processing_command_id,
  ).toBe(null);
});
