import { legacyCommands, useBillingSchemas } from './schema-fixture.js';
import { randomUUID } from 'node:crypto';
import * as logger from '../../src/platform/logger.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EmbeddedPostgresDatabase } from '../helpers/embedded-postgres.js';
import { withTransaction } from '../../src/platform/db/database.js';
import { configureBilling } from '../../src/modules/billing/runtime.js';
import { OFFERS, integer, type TaskRow, type RefundRow } from '../../src/modules/billing/model.js';
import {
  prepareOrder,
  recoverOrder,
  orderView,
  claimTasks,
  finishTask,
  enqueue,
  ingestEvent,
  readBillingMetrics,
  accountView,
  createCommand,
  commandView,
  recordBillingDeletionIntent,
  hasBillingDeletionIntent,
  saveSubscription,
  one,
} from '../../src/modules/billing/repository.js';
import {
  createOrder,
  processOrder,
  processCommand,
  processSubscription,
  processRefund,
  processDispute,
  prepareBillingAccountDeletion,
  reconcileOrder,
} from '../../src/modules/billing/service.js';
import { processBillingTask, runBillingOnce } from '../../src/modules/billing/worker.js';
import { settlePayment } from '../../src/modules/billing/settlement.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { ForeignBillingObject, type ProviderCheckout } from '../../src/modules/billing/provider.js';
import {
  configureBillingFixture,
  billingTestConfig,
  billingUser,
  prepareMonthlyStripeOrder,
  prepareMonthlyStripePayment,
  fakeProvider,
  acceptance,
  metadata,
  legacyChangeFixture,
} from './fixture.js';
let database: EmbeddedPostgresDatabase;
useBillingSchemas((selected) => {
  database = selected;
});

beforeEach(async () => {
  await database.pool.query('TRUNCATE billing_accounts,billing_tasks,billing_events,users CASCADE');
  await database.pool.query('DELETE FROM billing_metrics');
  configureBillingFixture();
});
afterEach(() => vi.unstubAllEnvs());
async function taskFor(target: string): Promise<TaskRow> {
  const claims = await claimTasks(
    100,
    randomUUID(),
    new Date(Date.now() + 1),
    new Date(Date.now() + 300000),
  );
  const task = claims.find((value) => value.target_id === target);
  expect(task).toBeDefined();
  return task!;
}
function checkout(
  f: Awaited<ReturnType<typeof prepareMonthlyStripeOrder>>,
  status = 'open',
): ProviderCheckout {
  return {
    id: `cs_${randomUUID()}`,
    url: 'https://checkout.stripe.com/c/pay/cs_fixture',
    status,
    customerId: f.customer,
    subscriptionId: null,
    expiresAt: new Date(Math.floor(f.attempt.expires_at.getTime() / 1000) * 1000),
    accountId: f.account.id,
    orderId: f.order.id,
  };
}
describe('Billing durable lifecycle', () => {
  it('[billing.order-concurrent-intent] 并发重放共享一条预备订单，改请求体或发起第二个请求均冲突', async () => {
    const user = await billingUser();
    const body = {
      requestId: randomUUID(),
      offerId: OFFERS[0]!.id,
      acceptance,
    };
    const binding = {
      productId: 'prod_pressay',
      priceId: 'price_monthly',
      taxCode: 'txcd_10103000',
    };

    const orders = await Promise.all(
      Array.from({ length: 5 }, () => prepareOrder(user, body, binding)),
    );
    expect(new Set(orders.map((value) => value.id)).size).toBe(1);
    expect((await recoverOrder(user, body))?.id).toBe(orders[0]!.id);
    await expect(recoverOrder(user, { ...body, offerId: OFFERS[1]!.id })).rejects.toThrow();
    await expect(
      prepareOrder(user, { ...body, requestId: randomUUID() }, binding),
    ).rejects.toThrow();
  });
  it('[billing.order-replay-paused] 关闭交易后仍可恢复原请求，且仅订单所属账号可访问', async () => {
    const pendingCheckout = await prepareMonthlyStripeOrder();
    const provider = fakeProvider();
    configureBilling({ ...billingTestConfig, enabled: false }, provider);

    expect((await createOrder(pendingCheckout.user, pendingCheckout.body)).id).toBe(
      pendingCheckout.order.id,
    );
    await expect(
      createOrder(await billingUser(), { ...pendingCheckout.body, requestId: randomUUID() }),
    ).rejects.toThrow();
    await expect(orderView(pendingCheckout.order.id, await billingUser())).rejects.toThrow();
    expect(provider.catalog).not.toHaveBeenCalled();
    expect(provider.customer).not.toHaveBeenCalled();
    expect(provider.checkout).not.toHaveBeenCalled();
  });
  it('异步准备，验证版本，阻断 CN 和删除账号', async () => {
    const provider = fakeProvider();
    configureBillingFixture(provider);

    const user = await billingUser();
    await expect(
      createOrder(user, {
        requestId: randomUUID(),
        offerId: OFFERS[0]!.id,
        acceptance: { ...acceptance, termsVersion: 'old' },
      }),
    ).rejects.toThrow();

    const view = await createOrder(user, {
      requestId: randomUUID(),
      offerId: OFFERS[0]!.id,
      acceptance,
    });
    expect(view.checkoutState).toBe('preparing');
    expect(view.checkoutUrl).toBe(null);
    expect(provider.checkout).not.toHaveBeenCalled();

    configureBilling({ ...billingTestConfig, realm: 'cn' }, provider);

    await expect(
      createOrder(await billingUser(), {
        requestId: randomUUID(),
        offerId: OFFERS[0]!.id,
        acceptance,
      }),
    ).rejects.toThrow();
  });
  it('共享结账配置连接了一个托管表面和待支付状态，这不是故障', async () => {
    const pendingCheckout = await prepareMonthlyStripeOrder();
    const surface = checkout(pendingCheckout);
    const provider = fakeProvider({ checkout: surface });
    configureBillingFixture(provider);

    const task = await taskFor(pendingCheckout.order.id);
    expect(await processOrder(pendingCheckout.order.id, task)).toBe(false);

    await finishTask(task, true);
    expect((await orderView(pendingCheckout.order.id, pendingCheckout.user)).checkoutUrl).toBe(
      surface.url,
    );
    expect((await readPaidEntitlement(pendingCheckout.user)).active).toBe(false);
    expect(
      (await database.pool.query('SELECT attempts,state FROM billing_tasks WHERE id=$1', [task.id]))
        .rows[0],
    ).toMatchObject({ attempts: 0, state: 'pending' });
  });
  it('[billing.checkout-unknown-recovery] 状态不明的过期 Checkout 在执行过期处理前先查询，且不重新创建', async () => {
    const pendingCheckout = await prepareMonthlyStripeOrder();
    await database.pool.query(
      "UPDATE billing_checkout_attempts SET expires_at=now()-interval '1 second' WHERE id=$1",
      [pendingCheckout.attempt.id],
    );
    const provider = fakeProvider();
    configureBillingFixture(provider);

    expect(
      await processOrder(pendingCheckout.order.id, await taskFor(pendingCheckout.order.id)),
    ).toBe(true);
    expect(provider.lookupCheckout).toHaveBeenCalledOnce();
    expect(provider.checkout).not.toHaveBeenCalled();
    expect((await orderView(pendingCheckout.order.id)).status).toBe('expired');
  });
  it('[billing.event-verified-settlement] 已完成 Checkout 需要核实付款并收回所有发票历史', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const surface = { ...checkout(purchase, 'complete'), subscriptionId: purchase.remote.id };
    const provider = fakeProvider({
      checkout: surface,
      remote: purchase.remote,
      payment: purchase.payment,
    });
    configureBillingFixture(provider);

    expect(await processOrder(purchase.order.id, await taskFor(purchase.order.id))).toBe(true);
    expect((await orderView(purchase.order.id)).status).toBe('paid');
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);

    const refund = {
      id: 're_verified',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'pending',
      chargeId: purchase.payment.charge.id,
      paymentIntentId: purchase.payment.intent.id,
      createdAt: purchase.start,
      reason: null,
      failureReason: null,
      metadata,
    };
    provider.refund = vi.fn(async () => refund);
    const wake = async (
      id: string,
      type: 'refund' | 'dispute',
      objectId: string,
      payload: unknown,
    ) => {
      await ingestEvent(
        { id, type: `${type}.updated`, objectType: type, objectId, createdAt: new Date() },
        Buffer.from(JSON.stringify(payload)),
      );
      const event = (await one<{ id: string }>(
        'SELECT id FROM billing_events WHERE provider_event_id=$1',
        [id],
      ))!;
      return taskFor(event.id);
    };

    const pending = await wake('evt_claimed_success', 'refund', refund.id, {
      status: 'succeeded',
      amount: 99999,
    });
    expect(provider.refund).not.toHaveBeenCalled();
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);

    await processBillingTask(pending);
    expect(provider.refund).toHaveBeenCalledWith(refund.id);
    expect(
      (
        await one<{ status: string }>(
          'SELECT status FROM billing_refunds WHERE provider_refund_id=$1',
          [refund.id],
        )
      )?.status,
    ).toBe('pending');
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);

    provider.refund = vi.fn(async () => ({ ...refund, status: 'succeeded' }));

    await processBillingTask(
      await wake('evt_claimed_failure', 'refund', refund.id, { status: 'failed' }),
    );
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

    provider.dispute = vi.fn(async () => ({
      id: 'dp_verified',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'won',
      chargeId: purchase.payment.charge.id,
      paymentIntentId: purchase.payment.intent.id,
      createdAt: purchase.start,
      evidenceDueAt: null,
      metadata,
    }));

    const warning = await wake('evt_claimed_loss', 'dispute', 'dp_verified', { status: 'lost' });
    expect(provider.dispute).not.toHaveBeenCalled();

    await processBillingTask(warning);
    expect(
      (
        await one<{ status: string }>(
          "SELECT status FROM billing_disputes WHERE provider_dispute_id='dp_verified'",
        )
      )?.status,
    ).toBe('won');
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_adjustments')).rows[0].n,
    ).toBe('1');
  });
  it('支付方式配置更新失败仍先兑现可信实收，后台重试后不会重复授权', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const provider = fakeProvider({ remote: purchase.remote, payment: purchase.payment });
    provider.configureSubscriptionPayments = vi
      .fn()
      .mockRejectedValueOnce(new Error('payment-settings-unavailable'))
      .mockResolvedValue(undefined);
    configureBillingFixture(provider);

    await expect(processSubscription(purchase.remote.id)).rejects.toThrow(
      'payment-settings-unavailable',
    );
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect((await orderView(purchase.order.id)).status).toBe('paid');

    await processSubscription(purchase.remote.id);
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
    expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
      '1',
    );
    expect(provider.configureSubscriptionPayments).toHaveBeenCalledWith(purchase.remote, OFFERS[0]);
  });
  it('[billing.subscription-no-grant] 有效订阅，无收讫发票，从不给予应享待遇', async () => {
    const purchase = await prepareMonthlyStripePayment();
    configureBillingFixture(fakeProvider({ remote: purchase.remote }));

    await processSubscription(purchase.remote.id, await taskFor(purchase.order.id));
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
    expect((await orderView(purchase.order.id)).status).toBe('pending');
  });
  it(
    '[admin.billing-counts-on-payment] 月度至年度创建一个未来命令，保持当前周期，仅在计费时计年',
    legacyCommands,
    async () => {
      const purchase = await prepareMonthlyStripePayment();
      await settlePayment(purchase.subscription, purchase.payment);
      const provider = fakeProvider({ remote: purchase.remote });
      provider.change = vi.fn(async () => ({
        ...purchase.remote,
        scheduleId: 'sched_future',
      }));
      configureBillingFixture(provider);
      const body = {
        requestId: randomUUID(),
        subscriptionId: purchase.subscription.id,
        expectedRevision: 0,
        action: 'switch_interval' as const,
        offerId: OFFERS[1]!.id,
        acceptance,
      };

      const pending = await legacyChangeFixture(purchase.user, body);
      expect(pending.state).toBe('processing');

      const command = await one<{ id: string }>(
        'SELECT id FROM billing_commands WHERE request_id=$1',
        [body.requestId],
      );
      expect(await processCommand(command!.id, await taskFor(command!.id))).toBe(true);

      const state = await accountView(purchase.user, 'pro');
      expect(state.subscription?.scheduledChange?.offer.interval).toBe('year');
      expect(state.subscription?.periodEndsAt).toBe(purchase.remote.periodEnd.toISOString());
      expect((await readBillingMetrics()).yearlyProUsersTotal).toBe(0);
      expect((await legacyChangeFixture(purchase.user, body)).id).toBe(pending.id);
      await expect(
        legacyChangeFixture(purchase.user, { ...body, offerId: OFFERS[0]!.id }),
      ).rejects.toThrow();

      const invoice = {
        ...purchase.payment.invoice,
        id: 'in_year',
        billingReason: 'subscription_cycle',
        amountDue: 12000,
        amountPaid: 12000,
        lines: [
          {
            ...purchase.payment.invoice.lines[0]!,
            priceId: 'price_yearly',
            amount: 12000,
            periodStart: purchase.end,
            periodEnd: purchase.end + 365 * 86400,
          },
        ],
      };

      await settlePayment(purchase.subscription, {
        ...purchase.payment,
        invoice,
        intent: {
          ...purchase.payment.intent,
          id: 'pi_year',
          amount: 12000,
          amountReceived: 12000,
          latestChargeId: 'ch_year',
        },
        charge: {
          ...purchase.payment.charge,
          id: 'ch_year',
          amount: 12000,
          paymentIntentId: 'pi_year',
        },
      });
      expect(await readBillingMetrics()).toEqual({
        monthlyProUsersTotal: 1,
        yearlyProUsersTotal: 1,
      });
    },
  );
  it('取消后继续运行可保持付费服务，永不复活已清空的开关', legacyCommands, async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const provider = fakeProvider({ remote: purchase.remote });
    provider.change = vi.fn(async (_sub, command) => ({
      ...purchase.remote,
      cancelAtPeriodEnd: command.action === 'cancel_at_period_end',
      scheduleId: null,
    }));
    configureBillingFixture(provider);
    const cancel = await createCommand(purchase.user, {
      requestId: randomUUID(),
      subscriptionId: purchase.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end',
    });
    await processCommand(cancel.id, await taskFor(cancel.id));
    let state = await accountView(purchase.user, 'pro');
    expect(state.subscription?.renews).toBe(false);
    expect(state.actions).toEqual(['open_portal']);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);

    const resume = await createCommand(purchase.user, {
      requestId: randomUUID(),
      subscriptionId: purchase.subscription.id,
      expectedRevision: state.subscription!.revision,
      action: 'resume',
    });
    await processCommand(resume.id, await taskFor(resume.id));
    state = await accountView(purchase.user, 'pro');

    expect(state.subscription?.renews).toBe(true);
    expect(state.subscription?.scheduledChange).toBe(null);
    expect((await commandView(resume.id, purchase.user)).state).toBe('confirmed');
  });
  it(
    '[billing.command-serialization] 拒绝旧修订号，并发修改在 PostgreSQL 内串行化',
    legacyCommands,
    async () => {
      const purchase = await prepareMonthlyStripePayment();
      const body = {
        requestId: randomUUID(),
        subscriptionId: purchase.subscription.id,
        expectedRevision: 99,
        action: 'cancel_at_period_end' as const,
      };

      await expect(createCommand(purchase.user, body)).rejects.toThrow();

      const result = await Promise.allSettled([
        createCommand(purchase.user, {
          ...body,
          requestId: randomUUID(),
          expectedRevision: 0,
        }),
        createCommand(purchase.user, {
          ...body,
          requestId: randomUUID(),
          expectedRevision: 0,
        }),
      ]);
      expect(result.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    },
  );
  it('[billing.task-lease-fencing] 过期租赁无法承担或解除替换工人的任务', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const old = await taskFor(purchase.order.id);
    await database.pool.query(
      "UPDATE billing_tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
      [old.id],
    );
    const replacement = await taskFor(purchase.order.id);
    await expect(settlePayment(purchase.subscription, purchase.payment, old)).rejects.toThrow();

    await finishTask(old, false);
    expect(
      (
        await one<{ lease_token: string }>('SELECT lease_token FROM billing_tasks WHERE id=$1', [
          old.id,
        ])
      )?.lease_token,
    ).toBe(replacement.lease_token);

    await settlePayment(purchase.subscription, purchase.payment, replacement);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  });
  it('[billing.task-bounded-retry] 重复处理失败，引起注意，一个只读视图从不查询提供者', async () => {
    const pendingCheckout = await prepareMonthlyStripeOrder();
    const provider = fakeProvider();
    configureBillingFixture(provider);
    const log = vi.spyOn(logger, 'logServerEvent');
    try {
      const expectedRetries = [
        { attempt: 1, delayMs: 2_000, state: 'pending' },
        { attempt: 2, delayMs: 4_000, state: 'pending' },
        { attempt: 3, delayMs: 8_000, state: 'pending' },
        { attempt: 4, delayMs: 16_000, state: 'pending' },
        { attempt: 5, delayMs: 32_000, state: 'pending' },
        { attempt: 6, delayMs: 64_000, state: 'pending' },
        { attempt: 7, delayMs: 128_000, state: 'pending' },
        { attempt: 8, delayMs: 256_000, state: 'attention' },
      ];
      for (const { attempt, delayMs, state } of expectedRetries) {
        await database.pool.query(
          "UPDATE billing_tasks SET next_attempt_at=now()-interval '1 second' WHERE target_id=$1",
          [pendingCheckout.order.id],
        );
        const before = Date.now();
        await runBillingOnce();
        const row = (await one<{
          state: string;
          attempts: number;
          next_attempt_at: Date;
          last_error: string;
        }>(
          'SELECT state,attempts,next_attempt_at,last_error FROM billing_tasks WHERE target_id=$1',
          [pendingCheckout.order.id],
        ))!;
        expect(row, `第 ${attempt} 次 Stripe 处理失败后`).toMatchObject({
          attempts: attempt,
          last_error: 'provider_unavailable',
          state,
        });
        const retryDelay = row.next_attempt_at.getTime() - before;
        expect(retryDelay).toBeGreaterThanOrEqual(delayMs);
        expect(retryDelay).toBeLessThan(delayMs + 5_000);
      }

      expect(log).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({
          eventName: 'billing.task.attention',
          entityType: 'billing_task',
          attrs: { kind: 'order', reason: 'provider_unavailable' },
          retryable: false,
        }),
      );
      expect(
        log.mock.calls.filter((call) => call[1].eventName === 'billing.task.attention'),
      ).toHaveLength(1);
      expect(
        new Set(
          vi.mocked(provider.checkout).mock.calls.map((call) => call[2].provider_idempotency_key),
        ).size,
      ).toBe(1);

      await orderView(pendingCheckout.order.id);
      expect(provider.readCheckout).not.toHaveBeenCalled();

      await reconcileOrder(pendingCheckout.user, pendingCheckout.order.id);
      expect(
        (
          await one<{ state: string }>('SELECT state FROM billing_tasks WHERE target_id=$1', [
            pendingCheckout.order.id,
          ])
        )?.state,
      ).toBe('attention');
    } finally {
      log.mockRestore();
    }
  });
  it('Webhook 收件箱的重复，探测有效载荷冲突，完成外国产品任务', async () => {
    const event = {
      id: 'evt_1',
      type: 'customer.subscription.updated',
      objectType: 'subscription' as const,
      objectId: 'sub_other_product',
      createdAt: new Date(0),
    };
    await ingestEvent(event, Buffer.from('one'));
    await ingestEvent(event, Buffer.from('one'));
    expect((await database.pool.query('SELECT count(*) n FROM billing_events')).rows[0].n).toBe(
      '1',
    );
    await expect(ingestEvent(event, Buffer.from('other'))).rejects.toThrow();

    const provider = fakeProvider();
    provider.subscription = vi.fn(async () => {
      throw new ForeignBillingObject();
    });
    configureBillingFixture(provider);
    const eventId = (await database.pool.query('SELECT id FROM billing_events')).rows[0]
      .id as string;

    expect(await processBillingTask(await taskFor(eventId))).toBe(true);
    expect((await database.pool.query('SELECT status FROM billing_events')).rows[0].status).toBe(
      'processed',
    );
  });
  it('[billing.deletion-explicit-intent] 已删除账号意向是明确的，取消后会持续未知的响应', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);

    expect(await prepareBillingAccountDeletion(purchase.user)).toBe(false);
    await expect(
      withTransaction((db) => recordBillingDeletionIntent(purchase.user, '', db)),
    ).rejects.toThrow();

    await withTransaction((db) =>
      recordBillingDeletionIntent(purchase.user, 'verified-challenge', db),
    );
    expect(await hasBillingDeletionIntent(purchase.user)).toBe(true);

    provider.cancel = vi.fn(async () => {
      throw new Error('temporary unavailable');
    });

    expect(await prepareBillingAccountDeletion(purchase.user)).toBe(false);
    expect(
      (await database.pool.query('SELECT id FROM users WHERE id=$1', [purchase.user])).rowCount,
    ).toBe(1);

    provider.cancel = vi.fn(async () => ({ ...purchase.remote, status: 'cancelled' }));

    expect(await prepareBillingAccountDeletion(purchase.user)).toBe(true);
    expect(await prepareBillingAccountDeletion(purchase.user)).toBe(true);
  });
  it('退款取消尝试即使财务事实已提交仍继续；未解决的部分决定需关注', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const provider = fakeProvider({ remote: purchase.remote });
    provider.refund = vi.fn(async () => ({
      id: 're_retry',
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
    }));
    provider.cancel = vi.fn(async () => {
      throw new Error('unknown');
    });
    configureBillingFixture(provider);

    const task = await taskFor(purchase.order.id);
    await expect(processRefund('re_retry', task)).rejects.toThrow('unknown');
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

    provider.cancel = vi.fn(async () => ({ ...purchase.remote, status: 'cancelled' }));

    await processRefund('re_retry', task);
    expect(provider.cancel).toHaveBeenCalledOnce();

    const refund = await one<RefundRow>(
      "SELECT * FROM billing_refunds WHERE provider_refund_id='re_retry'",
    );
    expect(integer(refund!.revision)).toBe(0);
  });
  it('争议任务仅在确认损失后取消', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const provider = fakeProvider({ remote: purchase.remote });
    provider.dispute = vi.fn(async () => ({
      id: 'dp_task',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'lost',
      chargeId: purchase.payment.charge.id,
      paymentIntentId: purchase.payment.intent.id,
      createdAt: purchase.start,
      evidenceDueAt: null,
      metadata,
    }));
    configureBillingFixture(provider);

    await processDispute('dp_task', await taskFor(purchase.order.id));
    expect(provider.cancel).toHaveBeenCalledWith(purchase.remote.id);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
  });
  it('[billing.subscription-revision] 本地订阅快照仅对可观察到的变化进行预先修改', async () => {
    const purchase = await prepareMonthlyStripePayment();
    expect(integer((await saveSubscription(purchase.remote)).revision)).toBe(0);

    const changed = await saveSubscription({ ...purchase.remote, cancelAtPeriodEnd: true }, 0);
    expect(integer(changed.revision)).toBe(1);
    await expect(saveSubscription(purchase.remote, 0)).rejects.toThrow();
  });
  it('[billing.daily-checkpoint] 每天核对每个供应商网页', async () => {
    const provider = fakeProvider();
    provider.scan = vi.fn(async () => ({
      events: [
        {
          id: 'scan_invoice',
          type: 'scan.invoice',
          objectType: 'invoice' as const,
          objectId: 'in_scan',
          createdAt: new Date(0),
        },
      ],
      cursor: 'invoices:in_next',
    }));
    configureBillingFixture(provider);
    await enqueue('daily_reconciliation', null, undefined, 'testscan');
    const task = (
      await claimTasks(10, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
    )[0]!;

    expect(await processBillingTask(task)).toBe(false);
    expect(
      (
        await one<{ scan_cursor: string }>('SELECT scan_cursor FROM billing_tasks WHERE id=$1', [
          task.id,
        ])
      )?.scan_cursor,
    ).toBe('invoices:in_next');
    expect((await database.pool.query('SELECT count(*) n FROM billing_events')).rows[0].n).toBe(
      '1',
    );

    await finishTask(task, true);
    await database.pool.query(
      "UPDATE billing_tasks SET next_attempt_at=now()-interval '1 second' WHERE id=$1",
      [task.id],
    );
    const replacement = (
      await claimTasks(10, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
    ).find((value) => value.id === task.id)!;

    expect(replacement.lease_token).not.toBe(task.lease_token);
    expect(replacement.scan_cursor).toBe('invoices:in_next');

    provider.scan = vi.fn(async () => ({ events: [], cursor: null }));

    expect(await processBillingTask(replacement)).toBe(true);
    expect(provider.scan).toHaveBeenCalledWith('invoices:in_next');
  });
});

it('[billing.history-fallback] 缺少首次账单历史时，已核验的周期账单补记原首购订单，不新增首购', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const payment = {
    ...purchase.payment,
    invoice: { ...purchase.payment.invoice, billingReason: 'subscription_cycle' },
  };
  configureBillingFixture(fakeProvider({ remote: purchase.remote, payment }));

  await processSubscription(purchase.remote.id, await taskFor(purchase.order.id));
  expect((await orderView(purchase.order.id)).status).toBe('paid');
  expect((await database.pool.query('SELECT count(*) n FROM billing_orders')).rows[0].n).toBe('1');
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
});
it(
  '[billing.switch-after-boundary-recovery] 跨周期恢复未知切换命令时，确认远端已生效的新周期，不重复扣款或发放权益',
  legacyCommands,
  async () => {
    const purchase = await prepareMonthlyStripePayment();
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);
    const command = await createCommand(
      purchase.user,
      {
        requestId: randomUUID(),
        subscriptionId: purchase.subscription.id,
        expectedRevision: 0,
        action: 'switch_interval',
        offerId: OFFERS[1]!.id,
        acceptance,
      },
      { productId: 'prod_pressay', priceId: 'price_yearly', taxCode: 'txcd_10103000' },
    );
    provider.change = vi.fn(async () => ({
      ...purchase.remote,
      priceId: 'price_yearly',
      periodStart: purchase.remote.periodEnd,
      periodEnd: new Date(purchase.remote.periodEnd.getTime() + 365 * 86400000),
      scheduleId: null,
    }));
    await processCommand(command.id, await taskFor(command.id));
    const account = await accountView(purchase.user, 'free');
    expect(account.subscription?.offer.interval).toBe('year');
    expect(account.subscription?.scheduledChange).toBe(null);
    expect(account.subscription?.processingChangeId).toBe(null);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
    expect((await readBillingMetrics()).yearlyProUsersTotal).toBe(0);
  },
);

it('关闭支付宝新购后复核已付月费、结算银行卡续费并在注销时停止订阅', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const first = {
    ...purchase.payment,
    intent: { ...purchase.payment.intent, paymentMethodTypes: ['alipay'] },
    charge: { ...purchase.payment.charge, paymentMethodType: 'alipay' },
  };
  configureBilling({ ...billingTestConfig, alipayRecurringEnabled: true });
  await settlePayment(purchase.subscription, first);
  const renewal = {
    ...purchase.payment,
    invoice: {
      ...purchase.payment.invoice,
      id: 'in_card_renewal',
      billingReason: 'subscription_cycle',
      paidAt: purchase.end,
      lines: [
        {
          ...first.invoice.lines[0]!,
          periodStart: purchase.end,
          periodEnd: purchase.end + 30 * 86400,
        },
      ],
    },
    intent: {
      ...purchase.payment.intent,
      id: 'pi_card_renewal',
      latestChargeId: 'ch_card_renewal',
    },
    charge: {
      ...purchase.payment.charge,
      id: 'ch_card_renewal',
      paymentIntentId: 'pi_card_renewal',
    },
  };
  const provider = fakeProvider({ remote: purchase.remote });
  provider.invoices = vi.fn(async () => [renewal.invoice, first.invoice]);
  provider.payment = vi.fn(async (invoice: typeof first.invoice) =>
    invoice.id === first.invoice.id ? first : renewal,
  );
  configureBillingFixture(provider);
  await processSubscription(purchase.remote.id);
  expect((await database.pool.query('SELECT id FROM billing_transactions')).rowCount).toBe(2);
  await withTransaction((db) =>
    recordBillingDeletionIntent(purchase.user, 'verified-challenge', db),
  );
  expect(await prepareBillingAccountDeletion(purchase.user)).toBe(true);
  expect(provider.cancel).toHaveBeenCalledWith(purchase.remote.id);
});

it.each(['open', 'expired', 'unprovisioned'])(
  '注销时远端 Checkout 为 %s，确认未支付后同步关闭订单并清除入口',
  async (status) => {
    const pending = await prepareMonthlyStripeOrder();
    const surface = checkout(pending);
    const provider = fakeProvider(status === 'unprovisioned' ? {} : { checkout: surface });
    configureBillingFixture(provider);
    if (status !== 'unprovisioned') {
      const task = await taskFor(pending.order.id);
      await processOrder(pending.order.id, task);
      await finishTask(task, true);
      if (status === 'expired') surface.status = 'expired';
      provider.expireCheckout = vi.fn(async () => {
        surface.status = 'expired';
        return surface;
      });
    }
    await withTransaction((db) =>
      recordBillingDeletionIntent(pending.user, 'verified-challenge', db),
    );
    expect(await prepareBillingAccountDeletion(pending.user)).toBe(true);
    expect(await prepareBillingAccountDeletion(pending.user)).toBe(true);
    expect(provider.expireCheckout).toHaveBeenCalledTimes(status === 'open' ? 1 : 0);
    expect((await database.pool.query('SELECT status FROM billing_orders')).rows).toEqual([
      { status: 'expired' },
    ]);
    expect(
      (await database.pool.query('SELECT status,checkout_url FROM billing_checkout_attempts')).rows,
    ).toEqual([{ status: 'expired', checkout_url: null }]);
  },
);
it('注销时过期回执与回读不符，保持清理未完成直至核对成功', async () => {
  const pending = await prepareMonthlyStripeOrder();
  const surface = checkout(pending);
  const provider = fakeProvider({ checkout: surface });
  configureBillingFixture(provider);
  await withTransaction((db) =>
    recordBillingDeletionIntent(pending.user, 'verified-challenge', db),
  );
  expect(await prepareBillingAccountDeletion(pending.user)).toBe(false);
  expect((await orderView(pending.order.id)).status).toBe('pending');
  surface.status = 'expired';
  const task = await taskFor(pending.order.id);
  expect(await processOrder(pending.order.id, task)).toBe(true);
  expect((await orderView(pending.order.id)).status).toBe('expired');
});
it('注销关单时结账先完成，按回读结果结算实收并停止订阅', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const surface = checkout(purchase);
  const provider = fakeProvider({
    checkout: surface,
    remote: purchase.remote,
    payment: purchase.payment,
  });
  provider.expireCheckout = vi.fn(async () => {
    surface.status = 'complete';
    surface.subscriptionId = purchase.remote.id;
    return { ...surface, status: 'expired', subscriptionId: null };
  });
  configureBillingFixture(provider);
  await withTransaction((db) =>
    recordBillingDeletionIntent(purchase.user, 'verified-challenge', db),
  );
  expect(await prepareBillingAccountDeletion(purchase.user)).toBe(true);
  expect((await orderView(purchase.order.id)).status).toBe('paid');
  expect(
    (await database.pool.query('SELECT status,checkout_url FROM billing_checkout_attempts')).rows,
  ).toEqual([{ status: 'completed', checkout_url: null }]);
  expect(provider.cancel).toHaveBeenCalledWith(purchase.remote.id);
});

it.each([
  { status: 'incomplete_expired', invoice: 'void', closed: true },
  { status: 'cancelled', invoice: 'none', closed: true },
  { status: 'cancelled', invoice: 'open', closed: false },
  { status: 'active', invoice: 'void', closed: false },
])(
  '结账完成但未收款，订阅 $status、发票 $invoice 时是否允许重新购买为 $closed',
  async ({ status, invoice, closed }) => {
    const purchase = await prepareMonthlyStripePayment();
    const surface = { ...checkout(purchase, 'complete'), subscriptionId: purchase.remote.id };
    const provider = fakeProvider({ checkout: surface, remote: { ...purchase.remote, status } });
    provider.invoices = vi.fn(async () =>
      invoice === 'none'
        ? []
        : [
            {
              ...purchase.payment.invoice,
              status: invoice,
              amountPaid: 0,
              paidAt: null,
              payments: [],
            },
          ],
    );
    configureBillingFixture(provider);
    const task = await taskFor(purchase.order.id);
    expect(await processOrder(purchase.order.id, task)).toBe(closed);
    await finishTask(task, !closed);
    expect((await orderView(purchase.order.id)).status).toBe(closed ? 'expired' : 'pending');
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
    const another = prepareOrder(
      purchase.user,
      { ...purchase.body, requestId: randomUUID() },
      { productId: 'prod_pressay', priceId: 'price_monthly', taxCode: 'txcd_10103000' },
    );
    if (closed) await expect(another).resolves.toMatchObject({ status: 'pending' });
    else await expect(another).rejects.toMatchObject({ code: 'conflict' });
  },
);
