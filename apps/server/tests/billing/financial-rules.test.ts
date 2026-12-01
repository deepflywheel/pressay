import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import {
  settlePayment,
  settleRefund,
  settleDispute,
} from '../../src/modules/billing/settlement.js';
import { claimTasks, one } from '../../src/modules/billing/repository.js';
import { processRefund, processDispute } from '../../src/modules/billing/service.js';
import {
  configureBillingFixture,
  prepareMonthlyStripePayment,
  fakeProvider,
  metadata,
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
  await db.pool.query('TRUNCATE users,billing_accounts,billing_tasks,billing_events CASCADE');
  configureBillingFixture();
});
afterEach(() => vi.unstubAllEnvs());
function refund(f: Awaited<ReturnType<typeof prepareMonthlyStripePayment>>, amount = 1500) {
  return {
    id: `re_${randomUUID()}`,
    livemode: false,
    amount,
    currency: 'usd',
    status: 'succeeded',
    chargeId: f.payment.charge.id,
    paymentIntentId: f.payment.intent.id,
    createdAt: f.start,
    reason: null,
    failureReason: null,
    metadata,
  };
}
function dispute(f: Awaited<ReturnType<typeof prepareMonthlyStripePayment>>) {
  return {
    id: `dp_${randomUUID()}`,
    livemode: false,
    amount: 1500,
    currency: 'usd',
    status: 'lost',
    chargeId: f.payment.charge.id,
    paymentIntentId: f.payment.intent.id,
    createdAt: f.start,
    evidenceDueAt: null,
    metadata,
  };
}
it('[billing.tax-sale-atomic] 拒绝写入权益时同时回滚销售、付款和已付款订单', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await db.pool.query(
    `CREATE FUNCTION reject_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'grant unavailable'; END $$`,
  );
  await db.pool.query(
    'CREATE TRIGGER test_grant BEFORE INSERT ON billing_grants FOR EACH ROW EXECUTE FUNCTION reject_grant()',
  );
  try {
    await expect(settlePayment(purchase.subscription, purchase.payment)).rejects.toThrow(
      'grant unavailable',
    );

    for (const table of ['billing_transactions', 'billing_tax_entries', 'billing_grants'])
      expect((await db.pool.query(`SELECT count(*) n FROM ${table}`)).rows[0].n).toBe('0');

    expect(
      (await db.pool.query('SELECT status FROM billing_orders WHERE id=$1', [purchase.order.id]))
        .rows[0].status,
    ).toBe('pending');
  } finally {
    await db.pool.query('DROP TRIGGER test_grant ON billing_grants');
    await db.pool.query('DROP FUNCTION reject_grant()');
  }
  await settlePayment(purchase.subscription, purchase.payment);
  await settlePayment(purchase.subscription, purchase.payment);
  expect(
    (await db.pool.query("SELECT count(*) n FROM billing_tax_entries WHERE kind='sale'")).rows[0].n,
  ).toBe('1');
});
it('[billing.tax-append-only] 退款追加原税率的负税额，失败时追加引用原记录的更正，不改写旧行', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await db.pool.query(
    "UPDATE billing_orders SET offer_id='pressay_pro_monthly_usd_v1' WHERE id=$1",
    [purchase.order.id],
  );
  await settlePayment(purchase.subscription, {
    ...purchase.payment,
    invoice: { ...purchase.payment.invoice, providerTaxAmount: 100 },
  });
  const sale = (await db.pool.query("SELECT * FROM billing_tax_entries WHERE kind='sale'")).rows[0];
  const value = refund(purchase);
  await settleRefund(value, null);
  const negative = (await db.pool.query("SELECT * FROM billing_tax_entries WHERE kind='refund'"))
    .rows[0];

  expect(negative.gross_minor).toBe('-1500');
  expect(negative.collected_minor).toBe('-100');

  await settleRefund({ ...value, status: 'failed' }, 0);
  expect(
    (await db.pool.query('SELECT * FROM billing_tax_entries WHERE id=$1', [sale.id])).rows[0],
  ).toEqual(sale);
  expect(
    (await db.pool.query('SELECT * FROM billing_tax_entries WHERE id=$1', [negative.id])).rows[0],
  ).toEqual(negative);
  expect(
    (
      await db.pool.query(
        "SELECT gross_minor,collected_minor,reverses_id FROM billing_tax_entries WHERE kind='correction'",
      )
    ).rows[0],
  ).toMatchObject({ gross_minor: '1500', collected_minor: '100', reverses_id: negative.id });
});
it('零税实际征收与未知税负债及管辖注册区分开', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, {
    ...purchase.payment,
    invoice: { ...purchase.payment.invoice, providerTaxAmount: 0 },
  });
  const sale = (
    await db.pool.query(
      "SELECT collected_minor,due_minor,tax_registration FROM billing_tax_entries WHERE kind='sale'",
    )
  ).rows[0];

  expect(sale).toEqual({ collected_minor: '0', due_minor: null, tax_registration: 'unknown' });
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  expect(
    (await db.pool.query("SELECT last_error FROM billing_tasks WHERE state='attention'")).rows[0]
      .last_error,
  ).toBe('tax_unknown');
});
it('[billing.payment-captured-only] 扣款验证失败时，手工标记已付款的账单和有效订阅均无法绕过验证', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await expect(
    settlePayment(purchase.subscription, {
      ...purchase.payment,
      intent: { ...purchase.payment.intent, status: 'requires_action' },
    }),
  ).rejects.toThrow();
  expect((await db.pool.query('SELECT count(*) n FROM billing_transactions')).rows[0].n).toBe('0');
  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

  await settlePayment(purchase.subscription, purchase.payment);
  expect(
    (
      await db.pool.query(
        'SELECT provider_payment_intent_id,provider_charge_id FROM billing_transactions',
      )
    ).rows[0],
  ).toEqual({
    provider_payment_intent_id: purchase.payment.intent.id,
    provider_charge_id: purchase.payment.charge.id,
  });
});
it('[billing.payment-reversal-totals] 分别记录累计退款和争议净冲销，并保留不可变的原始扣款', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  await settleRefund(refund(purchase, 500), null);
  await settleDispute(dispute(purchase), null);
  expect(
    (
      await db.pool.query(
        'SELECT amount_minor,refunded_amount_minor,reversed_amount_minor,currency,provider_charge_id FROM billing_transactions',
      )
    ).rows[0],
  ).toEqual({
    amount_minor: '1500',
    refunded_amount_minor: '500',
    reversed_amount_minor: '1000',
    currency: 'USD',
    provider_charge_id: purchase.payment.charge.id,
  });
});
it('[billing.refund-total-lock] 两个不同 Refund ID 并发退款时，总额不得超过实际扣款', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const result = await Promise.allSettled([
    settleRefund(refund(purchase, 1000), null),
    settleRefund(refund(purchase, 1000), null),
  ]);
  expect(result.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
  expect(
    (await db.pool.query('SELECT refunded_amount_minor FROM billing_transactions')).rows[0]
      .refunded_amount_minor,
  ).toBe('1000');
  expect((await db.pool.query('SELECT count(*) n FROM billing_refunds')).rows[0].n).toBe('1');
  expect(
    (await db.pool.query('SELECT sum(gross_minor) n FROM billing_tax_entries')).rows[0].n,
  ).toBe('500');
});
it('[billing.refund-decision-attention] 外部部分退款落库后，未决定的权益处理生成持久待办', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const provider = fakeProvider({ remote: purchase.remote });
  const value = refund(purchase, 500);
  provider.refund = vi.fn(async () => value);
  configureBillingFixture(provider);
  const task = (
    await claimTasks(10, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
  )[0]!;

  await processRefund(value.id, task);
  expect(
    await one<{ state: string; last_error: string }>(
      'SELECT state,last_error FROM billing_tasks WHERE id=$1',
      [task.id],
    ),
  ).toEqual({ state: 'attention', last_error: 'refund_decision_required' });
  expect(
    (await db.pool.query('SELECT refunded_amount_minor FROM billing_transactions')).rows[0]
      .refunded_amount_minor,
  ).toBe('500');
  expect((await readPaidEntitlement(purchase.user)).paidThrough).toBe(
    new Date(purchase.end * 1000).toISOString(),
  );
});
it('[billing.dispute-lost-atomic] 确认争议败诉后只取消关联权益，财务记录提交后再重试取消订阅', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const provider = fakeProvider({ remote: purchase.remote });
  const value = dispute(purchase);
  provider.dispute = vi.fn(async () => value);
  provider.cancel = vi.fn(async () => {
    throw new Error('unknown cancel result');
  });
  configureBillingFixture(provider);
  const task = (
    await claimTasks(10, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
  )[0]!;

  await expect(processDispute(value.id, task)).rejects.toThrow('unknown cancel result');
  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

  provider.cancel = vi.fn(async () => ({ ...purchase.remote, status: 'cancelled' }));

  await processDispute(value.id, task);
  expect(provider.cancel).toHaveBeenCalledWith(purchase.remote.id);
  expect((await db.pool.query('SELECT count(*) n FROM billing_adjustments')).rows[0].n).toBe('1');
});
it('[billing.dispute-provisional] 争议待处理或胜诉时不冲销收入也不取消已付费时长', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const value = dispute(purchase);

  await settleDispute({ ...value, status: 'under_review' }, null);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);

  await settleDispute({ ...value, status: 'won' }, 0);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  expect((await db.pool.query('SELECT count(*) n FROM billing_adjustments')).rows[0].n).toBe('0');
  expect(
    (await db.pool.query('SELECT sum(gross_minor) n FROM billing_tax_entries')).rows[0].n,
  ).toBe('1500');
});
it('[billing.dispute-environment] 拒绝其他环境或付款的争议记录，旧修订不能覆盖新结果', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const value = dispute(purchase);

  await expect(settleDispute({ ...value, livemode: true }, null)).rejects.toThrow();
  await expect(settleDispute({ ...value, paymentIntentId: 'pi_other' }, null)).rejects.toThrow();

  await settleDispute({ ...value, status: 'under_review' }, null);
  await settleDispute({ ...value, status: 'won' }, 0);
  await expect(settleDispute(value, 0)).rejects.toThrow();
  expect(
    (await db.pool.query('SELECT status,revision,environment FROM billing_disputes')).rows[0],
  ).toEqual({ status: 'won', revision: '1', environment: 'sandbox' });
});
it('[billing.adjustment-append-only] 重放返回同一调整记录，恢复时保留原处置决定', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const value = refund(purchase);
  await settleRefund(value, null);
  const first = (await db.pool.query('SELECT * FROM billing_adjustments')).rows[0];

  await settleRefund(value, 0);
  expect((await db.pool.query('SELECT * FROM billing_adjustments')).rows).toEqual([first]);

  await settleRefund({ ...value, status: 'failed' }, 0);
  expect(
    (await db.pool.query('SELECT * FROM billing_adjustments WHERE id=$1', [first.id])).rows[0],
  ).toEqual(first);
  expect(
    (await db.pool.query("SELECT reverses_id FROM billing_adjustments WHERE kind='restore'"))
      .rows[0].reverses_id,
  ).toBe(first.id);
});
it('[billing.adjustment-truncate-bounds] 无效截断不能改写或延长原权益', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const value = refund(purchase, 500);
  const recorded = await settleRefund(value, null);
  await db.pool.query(
    "UPDATE billing_refunds SET entitlement_action='truncate',effective_at=$2,decision_reference='legal:outside' WHERE id=$1",
    [recorded.id, new Date((purchase.end + 1) * 1000)],
  );
  await expect(settleRefund(value, 0)).rejects.toThrow();
  expect((await db.pool.query('SELECT count(*) n FROM billing_adjustments')).rows[0].n).toBe('0');
  expect((await readPaidEntitlement(purchase.user)).paidThrough).toBe(
    new Date(purchase.end * 1000).toISOString(),
  );
});
it('[billing.adjustment-restore-owned] 撤销退款不能恢复仍因争议败诉而取消的时长', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const ref = refund(purchase);
  const dis = dispute(purchase);
  await settleRefund(ref, null);
  await settleDispute(dis, null);
  await settleRefund({ ...ref, status: 'failed' }, 0);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

  await settleDispute({ ...dis, status: 'won' }, 0);
  expect((await readPaidEntitlement(purchase.user)).paidThrough).toBe(
    new Date(purchase.end * 1000).toISOString(),
  );
  expect((await readPaidEntitlement(purchase.user, new Date(purchase.end * 1000))).active).toBe(
    false,
  );
});
