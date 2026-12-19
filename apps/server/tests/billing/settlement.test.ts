import { legacyCommands, useBillingSchemas } from './schema-fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EmbeddedPostgresDatabase } from '../helpers/embedded-postgres.js';

import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import {
  settlePayment,
  settleRefund,
  settleDispute,
} from '../../src/modules/billing/settlement.js';
import {
  readBillingMetrics,
  orderView,
  one,
  prepareOrder,
  accountView,
  createCommand,
} from '../../src/modules/billing/repository.js';
import {
  configureBillingFixture,
  prepareMonthlyStripePayment,
  metadata,
  billingTestConfig,
} from './fixture.js';
import { configureBilling } from '../../src/modules/billing/runtime.js';
import type { ProviderPayment } from '../../src/modules/billing/provider.js';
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
describe('Billing real PostgreSQL financial commit', () => {
  it('Alipay 月付实收成功、重复通知及退款只履约一次', async () => {
    const purchase = await prepareMonthlyStripePayment();
    configureBilling({ ...billingTestConfig, alipayRecurringEnabled: true });
    const payment: ProviderPayment = {
      ...purchase.payment,
      intent: { ...purchase.payment.intent, paymentMethodTypes: ['alipay'] },
      charge: { ...purchase.payment.charge, paymentMethodType: 'alipay' },
    };

    await Promise.all([
      settlePayment(purchase.subscription, payment),
      settlePayment(purchase.subscription, payment),
    ]);
    expect((await orderView(purchase.order.id)).status).toBe('paid');
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 1, yearlyProUsersTotal: 0 });

    for (const table of ['billing_transactions', 'billing_grants', 'billing_tax_entries']) {
      expect((await database.pool.query(`SELECT count(*) n FROM ${table}`)).rows[0].n).toBe('1');
    }

    await settleRefund(
      {
        id: 're_alipay',
        livemode: false,
        amount: 1500,
        currency: 'usd',
        status: 'succeeded',
        chargeId: payment.charge.id,
        paymentIntentId: payment.intent.id,
        createdAt: purchase.start,
        reason: null,
        failureReason: null,
        metadata,
      },
      null,
    );
    expect((await orderView(purchase.order.id)).status).toBe('refunded');
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
  });

  it.each([
    { reason: '需要付款方式', intentStatus: 'requires_payment_method', chargePaid: true },
    { reason: '需要用户操作', intentStatus: 'requires_action', chargePaid: true },
    { reason: '付款处理中', intentStatus: 'processing', chargePaid: true },
    { reason: '付款已取消', intentStatus: 'canceled', chargePaid: true },
    { reason: '付款意图成功但扣款未支付', intentStatus: 'succeeded', chargePaid: false },
  ] as const)(
    'Alipay 首购$reason时保留待付款订单，稍后成功履约',
    async ({ intentStatus, chargePaid }) => {
      const purchase = await prepareMonthlyStripePayment();
      configureBilling({ ...billingTestConfig, alipayRecurringEnabled: true });
      const paid: ProviderPayment = {
        ...purchase.payment,
        intent: { ...purchase.payment.intent, paymentMethodTypes: ['alipay'] },
        charge: { ...purchase.payment.charge, paymentMethodType: 'alipay' },
      };
      const failed: ProviderPayment = {
        ...paid,
        intent: { ...paid.intent, status: intentStatus },
        charge: { ...paid.charge, paid: chargePaid },
      };

      await expect(settlePayment(purchase.subscription, failed)).rejects.toThrow();
      expect((await orderView(purchase.order.id)).status).toBe('pending');
      expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
      expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
        '0',
      );
      expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(0);

      await settlePayment(purchase.subscription, paid);
      expect((await orderView(purchase.order.id)).status).toBe('paid');
      expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
      expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
    },
  );

  it('Alipay 续费失败不延长原权益，恢复付款只补原账期', async () => {
    const purchase = await prepareMonthlyStripePayment();
    configureBilling({ ...billingTestConfig, alipayRecurringEnabled: true });
    const first: ProviderPayment = {
      ...purchase.payment,
      intent: { ...purchase.payment.intent, paymentMethodTypes: ['alipay'] },
      charge: { ...purchase.payment.charge, paymentMethodType: 'alipay' },
    };
    await settlePayment(purchase.subscription, first);
    const renewal: ProviderPayment = {
      ...first,
      invoice: {
        ...first.invoice,
        id: 'in_alipay_renewal',
        billingReason: 'subscription_cycle',
        lines: [
          {
            ...first.invoice.lines[0]!,
            periodStart: purchase.end,
            periodEnd: purchase.end + 30 * 86400,
          },
        ],
      },
      intent: { ...first.intent, id: 'pi_alipay_renewal', latestChargeId: 'ch_alipay_renewal' },
      charge: { ...first.charge, id: 'ch_alipay_renewal', paymentIntentId: 'pi_alipay_renewal' },
    };

    await expect(
      settlePayment(purchase.subscription, {
        ...renewal,
        invoice: { ...renewal.invoice, status: 'open', amountPaid: 0, paidAt: null },
        intent: { ...renewal.intent, status: 'requires_payment_method', amountReceived: 0 },
        charge: { ...renewal.charge, paid: false },
      }),
    ).rejects.toThrow();
    expect((await readPaidEntitlement(purchase.user, new Date(purchase.end * 1000))).active).toBe(
      false,
    );
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_transactions')).rows[0].n,
    ).toBe('1');

    await settlePayment(purchase.subscription, renewal);
    await settlePayment(purchase.subscription, renewal);
    expect(
      (await readPaidEntitlement(purchase.user, new Date(purchase.end * 1000))).paidThrough,
    ).toBe(new Date((purchase.end + 30 * 86400) * 1000).toISOString());
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
  });

  it('年付拒绝 Alipay 实收证明，card 年付按原价格履约', async () => {
    const purchase = await prepareMonthlyStripePayment();
    configureBilling({ ...billingTestConfig, alipayRecurringEnabled: true });
    await database.pool.query(
      "UPDATE billing_orders SET offer_id='pressay_pro_yearly_usd_v2',interval='year',amount_minor=12000 WHERE id=$1",
      [purchase.order.id],
    );
    await database.pool.query(
      "UPDATE billing_subscriptions SET offer_id='pressay_pro_yearly_usd_v2' WHERE id=$1",
      [purchase.subscription.id],
    );
    const annual: ProviderPayment = {
      ...purchase.payment,
      invoice: {
        ...purchase.payment.invoice,
        amountDue: 12000,
        amountPaid: 12000,
        lines: [
          {
            ...purchase.payment.invoice.lines[0]!,
            amount: 12000,
            periodEnd: purchase.start + 366 * 86400,
          },
        ],
      },
      intent: { ...purchase.payment.intent, amount: 12000, amountReceived: 12000 },
      charge: { ...purchase.payment.charge, amount: 12000 },
    };

    await expect(
      settlePayment(purchase.subscription, {
        ...annual,
        intent: { ...annual.intent, paymentMethodTypes: ['alipay'] },
        charge: { ...annual.charge, paymentMethodType: 'alipay' },
      }),
    ).rejects.toThrow();
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

    await settlePayment(purchase.subscription, annual);
    expect((await orderView(purchase.order.id)).offer.amountMinor).toBe(12000);
    expect((await readBillingMetrics()).yearlyProUsersTotal).toBe(1);
  });
  it('billing-tax-exclusive-settlement: 标价与含税实收分别落账，重复首购及续费仅履约一次', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const taxed: ProviderPayment = {
      ...purchase.payment,
      invoice: {
        ...purchase.payment.invoice,
        amountDue: 1650,
        amountPaid: 1650,
        providerTaxAmount: 150,
      },
      intent: { ...purchase.payment.intent, amount: 1650, amountReceived: 1650 },
      charge: { ...purchase.payment.charge, amount: 1650 },
    };
    await settlePayment(purchase.subscription, taxed);
    await settlePayment(purchase.subscription, taxed);
    expect((await orderView(purchase.order.id)).offer).toMatchObject({
      amountMinor: 1500,
      taxInclusive: false,
    });
    expect(
      (await database.pool.query('SELECT amount_minor FROM billing_transactions')).rows[0]
        .amount_minor,
    ).toBe('1650');
    expect(
      (
        await database.pool.query(
          "SELECT gross_minor,collected_minor FROM billing_tax_entries WHERE kind='sale'",
        )
      ).rows[0],
    ).toEqual({ gross_minor: '1650', collected_minor: '150' });

    const renewal: ProviderPayment = {
      ...taxed,
      invoice: {
        ...taxed.invoice,
        id: 'in_tax_renewal',
        billingReason: 'subscription_cycle',
        lines: [
          {
            ...taxed.invoice.lines[0]!,
            periodStart: purchase.end,
            periodEnd: purchase.end + 86400 * 30,
          },
        ],
      },
      intent: { ...taxed.intent, id: 'pi_tax_renewal', latestChargeId: 'ch_tax_renewal' },
      charge: { ...taxed.charge, id: 'ch_tax_renewal', paymentIntentId: 'pi_tax_renewal' },
    };

    await settlePayment(purchase.subscription, renewal);
    expect(
      (
        await database.pool.query(
          'SELECT quoted_amount_minor AS amount_minor FROM billing_transactions WHERE order_id IS NULL',
        )
      ).rows[0].amount_minor,
    ).toBe('1500');
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);

    await settleRefund(
      {
        id: 're_tax',
        livemode: false,
        amount: 1650,
        currency: 'usd',
        status: 'succeeded',
        chargeId: taxed.charge.id,
        paymentIntentId: taxed.intent.id,
        createdAt: purchase.start,
        reason: null,
        failureReason: null,
        metadata,
      },
      null,
    );
    expect(
      (
        await database.pool.query(
          "SELECT gross_minor,collected_minor FROM billing_tax_entries WHERE kind='refund'",
        )
      ).rows[0],
    ).toEqual({ gross_minor: '-1650', collected_minor: '-150' });
  });

  it('billing-tax-missing-after-payment: 含税实收已核验而税额未知时仍履约并告警', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, {
      ...purchase.payment,
      invoice: {
        ...purchase.payment.invoice,
        amountDue: 1650,
        amountPaid: 1650,
        providerTaxAmount: null,
        automaticTaxStatus: 'failed',
      },
      intent: { ...purchase.payment.intent, amount: 1650, amountReceived: 1650 },
      charge: { ...purchase.payment.charge, amount: 1650 },
    });
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect(
      (
        await database.pool.query(
          "SELECT gross_minor,collected_minor FROM billing_tax_entries WHERE kind='sale'",
        )
      ).rows[0],
    ).toEqual({ gross_minor: '1650', collected_minor: null });
    expect(
      (await database.pool.query("SELECT last_error FROM billing_tasks WHERE state='attention'"))
        .rows[0].last_error,
    ).toBe('tax_unknown');
  });

  it('billing-tax-history: v1 续费仍按含税报价履约，新购拒绝历史报价', legacyCommands, async () => {
    const purchase = await prepareMonthlyStripePayment();
    await database.pool.query(
      "UPDATE billing_orders SET offer_id='pressay_pro_monthly_usd_v1' WHERE id=$1",
      [purchase.order.id],
    );
    await database.pool.query(
      "UPDATE billing_subscriptions SET offer_id='pressay_pro_monthly_usd_v1' WHERE id=$1",
      [purchase.subscription.id],
    );
    await settlePayment(purchase.subscription, {
      ...purchase.payment,
      invoice: { ...purchase.payment.invoice, providerTaxAmount: 100 },
    });
    expect((await orderView(purchase.order.id)).offer).toMatchObject({
      id: 'pressay_pro_monthly_usd_v1',
      amountMinor: 1500,
      taxInclusive: true,
    });

    const renewal: ProviderPayment = {
      ...purchase.payment,
      invoice: {
        ...purchase.payment.invoice,
        id: 'in_legacy_renewal',
        providerTaxAmount: 100,
        billingReason: 'subscription_cycle',
        lines: [
          {
            ...purchase.payment.invoice.lines[0]!,
            periodStart: purchase.end,
            periodEnd: purchase.end + 86400 * 30,
          },
        ],
      },
      intent: {
        ...purchase.payment.intent,
        id: 'pi_legacy_renewal',
        latestChargeId: 'ch_legacy_renewal',
      },
      charge: {
        ...purchase.payment.charge,
        id: 'ch_legacy_renewal',
        paymentIntentId: 'pi_legacy_renewal',
      },
    };

    await settlePayment(purchase.subscription, renewal);
    expect(
      (
        await database.pool.query(
          'SELECT offer_id,quoted_amount_minor AS amount_minor FROM billing_transactions WHERE order_id IS NULL',
        )
      ).rows[0],
    ).toEqual({ offer_id: 'pressay_pro_monthly_usd_v1', amount_minor: '1500' });
    expect((await accountView(purchase.user, 'pro')).switchableOfferIds).toEqual([]);
    await expect(
      createCommand(
        purchase.user,
        {
          requestId: purchase.body.requestId,
          subscriptionId: purchase.subscription.id,
          expectedRevision: Number(purchase.subscription.revision),
          action: 'switch_interval',
          offerId: 'pressay_pro_monthly_usd_v2',
          acceptance: purchase.body.acceptance,
        },
        { productId: 'prod_pressay', priceId: 'price_monthly_v2', taxCode: 'txcd_10105003' },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      prepareOrder(
        purchase.user,
        { ...purchase.body, offerId: 'pressay_pro_yearly_usd_v1' },
        { productId: 'prod_pressay', priceId: 'price_legacy', taxCode: 'txcd_10105003' },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it.each([1499, 1500, 1651])(
    'billing-tax-total-mismatch: 实收 %i 与标价加税不符时不授权',
    async (amount) => {
      const purchase = await prepareMonthlyStripePayment();
      const payment: ProviderPayment = {
        ...purchase.payment,
        invoice: {
          ...purchase.payment.invoice,
          amountDue: amount,
          amountPaid: amount,
          providerTaxAmount: 150,
        },
        intent: { ...purchase.payment.intent, amount, amountReceived: amount },
        charge: { ...purchase.payment.charge, amount },
      };

      await expect(settlePayment(purchase.subscription, payment)).rejects.toThrow();
      expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
    },
  );
  it('[billing.metrics-atomic-deduplication] 同一张首购发票并发结算六次，只登记一笔交易、销售税记录、授权和累计月付用户', async () => {
    const { user, order, subscription, payment, start, end } = await prepareMonthlyStripePayment();
    const duringBillingPeriod = new Date((start + 1) * 1000);
    const billingPeriodEnd = new Date(end * 1000);
    expect((await orderView(order.id)).status).toBe('pending');
    expect(await readPaidEntitlement(user, duringBillingPeriod)).toEqual({
      active: false,
      paidThrough: null,
    });
    expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 0, yearlyProUsersTotal: 0 });

    await Promise.all(Array.from({ length: 6 }, () => settlePayment(subscription, payment)));

    expect((await orderView(order.id)).status).toBe('paid');
    const transactions = await database.pool.query<{ id: string }>(
      'SELECT id, order_id, provider_invoice_id, amount_minor FROM billing_transactions',
    );
    expect(transactions.rows).toEqual([
      {
        id: expect.any(String),
        order_id: order.id,
        provider_invoice_id: payment.invoice.id,
        amount_minor: '1500',
      },
    ]);
    const [transaction] = transactions.rows;

    const taxEntries = await database.pool.query(
      'SELECT transaction_id, kind, gross_minor, collected_minor FROM billing_tax_entries',
    );
    expect(taxEntries.rows).toEqual([
      {
        transaction_id: transaction!.id,
        kind: 'sale',
        gross_minor: '1500',
        collected_minor: '0',
      },
    ]);

    const grants = await database.pool.query(
      'SELECT transaction_id, starts_at, ends_at FROM billing_grants',
    );
    expect(grants.rows).toEqual([
      {
        transaction_id: transaction!.id,
        starts_at: new Date(start * 1000),
        ends_at: billingPeriodEnd,
      },
    ]);
    expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 1, yearlyProUsersTotal: 0 });
    expect(await readPaidEntitlement(user, duringBillingPeriod)).toEqual({
      active: true,
      paidThrough: billingPeriodEnd.toISOString(),
    });
    expect(await readPaidEntitlement(user, billingPeriodEnd)).toEqual({
      active: false,
      paidThrough: null,
    });
  });
  it('[billing.account-counter-atomic] 一个真实的 SQL 失败，包括累积计数器在内的每个事实都会反弹', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await database.pool.query(
      `CREATE FUNCTION reject_billing_metric() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback'; END $$`,
    );
    await database.pool.query(
      'CREATE TRIGGER test_rollback BEFORE INSERT ON billing_metrics FOR EACH ROW EXECUTE FUNCTION reject_billing_metric()',
    );
    try {
      await expect(settlePayment(purchase.subscription, purchase.payment)).rejects.toThrow(
        'test rollback',
      );
      expect((await orderView(purchase.order.id)).status).toBe('pending');
      expect(await readPaidEntitlement(purchase.user)).toEqual({
        active: false,
        paidThrough: null,
      });
      expect(
        (await database.pool.query('SELECT count(*) n FROM billing_transactions')).rows[0].n,
      ).toBe('0');
    } finally {
      await database.pool.query('DROP TRIGGER test_rollback ON billing_metrics');
      await database.pool.query('DROP FUNCTION reject_billing_metric()');
    }

    await settlePayment(purchase.subscription, purchase.payment);
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
  });
  it.each<{
    reason: string;
    change: (payment: ProviderPayment) => ProviderPayment;
  }>([
    {
      reason: 'Sandbox 收到 Live 发票',
      change: (payment) => ({
        ...payment,
        invoice: { ...payment.invoice, livemode: true },
      }),
    },
    {
      reason: '发票实收少一美分',
      change: (payment) => ({
        ...payment,
        invoice: { ...payment.invoice, amountPaid: 1499 },
      }),
    },
    {
      reason: '发票属于其他客户',
      change: (payment) => ({
        ...payment,
        invoice: { ...payment.invoice, customerId: 'cus_foreign' },
      }),
    },
    {
      reason: '发票使用其他价格',
      change: (payment) => ({
        ...payment,
        invoice: {
          ...payment.invoice,
          lines: [{ ...payment.invoice.lines[0]!, priceId: 'price_foreign' }],
        },
      }),
    },
    {
      reason: '发票明细按比例计费',
      change: (payment) => ({
        ...payment,
        invoice: { ...payment.invoice, lines: [{ ...payment.invoice.lines[0]!, proration: true }] },
      }),
    },
    {
      reason: '付款仍需支付方式',
      change: (payment) => ({
        ...payment,
        intent: { ...payment.intent, status: 'requires_payment_method' },
      }),
    },
    {
      reason: '发票明细数量是二',
      change: (payment) => ({
        ...payment,
        invoice: { ...payment.invoice, lines: [{ ...payment.invoice.lines[0]!, quantity: 2 }] },
      }),
    },
    {
      reason: '账期起止相同',
      change: (payment) => {
        const line = payment.invoice.lines[0]!;
        return {
          ...payment,
          invoice: { ...payment.invoice, lines: [{ ...line, periodEnd: line.periodStart }] },
        };
      },
    },
    {
      reason: '扣款尚未支付',
      change: (payment) => ({
        ...payment,
        charge: { ...payment.charge, paid: false },
      }),
    },
    {
      reason: '扣款币种是欧元',
      change: (payment) => ({
        ...payment,
        charge: { ...payment.charge, currency: 'eur' },
      }),
    },
  ])('[billing.payment-bound-observation] $reason时拒绝结算且不授予权益', async ({ change }) => {
    const { user, subscription, payment } = await prepareMonthlyStripePayment();
    const unverifiedPayment = change(payment);

    await expect(settlePayment(subscription, unverifiedPayment)).rejects.toThrow();

    expect((await readPaidEntitlement(user)).active).toBe(false);
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(0);
  });
  it('[billing.tax-unknown] 税额未知时保留付款和权益，并持久记录税务待处理事项', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, {
      ...purchase.payment,
      invoice: {
        ...purchase.payment.invoice,
        automaticTaxStatus: 'failed',
        providerTaxAmount: null,
      },
    });
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect(
      (await database.pool.query('SELECT collected_minor FROM billing_tax_entries')).rows[0]
        .collected_minor,
    ).toBe(null);
    expect(
      (await database.pool.query("SELECT last_error FROM billing_tasks WHERE state='attention'"))
        .rows[0].last_error,
    ).toBe('tax_unknown');
  });
  it('[billing.renewal-period-snapshot] 延迟更新使用原始服务间隔，且不计算买方两次', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const invoice = {
      ...purchase.payment.invoice,
      id: 'in_late',
      billingReason: 'subscription_cycle',
      lines: [
        {
          ...purchase.payment.invoice.lines[0]!,
          periodStart: purchase.end,
          periodEnd: purchase.end + 86400 * 30,
        },
      ],
      paidAt: purchase.end + 86400 * 10,
    };
    const renewal = {
      ...purchase.payment,
      invoice,
      intent: { ...purchase.payment.intent, id: 'pi_late', latestChargeId: 'ch_late' },
      charge: {
        ...purchase.payment.charge,
        id: 'ch_late',
        paymentIntentId: 'pi_late',
      },
    };

    await Promise.all([
      settlePayment(purchase.subscription, renewal),
      settlePayment(purchase.subscription, renewal),
    ]);
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
    expect(
      (await readPaidEntitlement(purchase.user, new Date((purchase.end + 1) * 1000))).paidThrough,
    ).toBe(new Date((purchase.end + 86400 * 30) * 1000).toISOString());
    expect(
      (await database.pool.query("SELECT count(*) n FROM billing_orders WHERE kind='renewal'"))
        .rows[0].n,
    ).toBe('0');

    const periods = await database.pool.query(
      `SELECT t.order_id,t.subscription_id,g.starts_at,e.gross_minor
       FROM billing_transactions t JOIN billing_grants g ON g.transaction_id=t.id
       JOIN billing_tax_entries e ON e.transaction_id=t.id AND e.kind='sale' ORDER BY g.starts_at`,
    );
    expect(periods.rows).toEqual([
      {
        order_id: purchase.order.id,
        subscription_id: purchase.subscription.id,
        starts_at: new Date(purchase.start * 1000),
        gross_minor: '1500',
      },
      {
        order_id: null,
        subscription_id: purchase.subscription.id,
        starts_at: new Date(purchase.end * 1000),
        gross_minor: '1500',
      },
    ]);

    const reversal = await settleRefund(
      {
        id: 're_late',
        livemode: false,
        amount: 1500,
        currency: 'usd',
        status: 'succeeded',
        chargeId: renewal.charge.id,
        paymentIntentId: renewal.intent.id,
        createdAt: purchase.end + 1,
        reason: null,
        failureReason: null,
        metadata,
      },
      null,
    );
    expect(reversal.cancelSubscriptionId).toBe(purchase.remote.id);
    expect((await orderView(purchase.order.id)).status).toBe('paid');
    expect(
      (await readPaidEntitlement(purchase.user, new Date((purchase.start + 1) * 1000))).active,
    ).toBe(true);
    expect(
      (await readPaidEntitlement(purchase.user, new Date((purchase.end + 1) * 1000))).active,
    ).toBe(false);
  });
});
describe('Refund and dispute conservation', () => {
  it('[billing.adjustment-restore-period] 全额退款待处理时保留权益，成功后撤权，随后报告失败时只恢复原账期', async () => {
    const { user, subscription, payment, remote, start, end } = await prepareMonthlyStripePayment();
    const billingPeriodEnd = new Date(end * 1000);
    await settlePayment(subscription, payment);

    const fullRefund = {
      id: 're_full',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'pending',
      chargeId: payment.charge.id,
      paymentIntentId: payment.intent.id,
      createdAt: start + 1,
      reason: null,
      failureReason: null,
      metadata,
    };

    const pendingRefund = await settleRefund(fullRefund, null);

    expect((await readPaidEntitlement(user)).active).toBe(true);

    const successfulRefund = await settleRefund({ ...fullRefund, status: 'succeeded' }, 0);

    expect(successfulRefund.id).toBe(pendingRefund.id);
    expect(successfulRefund.cancelSubscriptionId).toBe(remote.id);
    expect((await readPaidEntitlement(user)).active).toBe(false);

    await settleRefund({ ...fullRefund, status: 'failed', failureReason: 'declined' }, 1);

    expect(await readPaidEntitlement(user)).toEqual({
      active: true,
      paidThrough: billingPeriodEnd.toISOString(),
    });
    expect((await readPaidEntitlement(user, billingPeriodEnd)).active).toBe(false);
    expect((await readPaidEntitlement(user, new Date((end + 1) * 1000))).active).toBe(false);
    expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
    expect(
      (
        await database.pool.query(
          'SELECT sum(gross_minor) AS net_gross_minor FROM billing_tax_entries',
        )
      ).rows,
    ).toEqual([{ net_gross_minor: '1500' }]);
  });
  it('部分退款记录，需要作出决定，无需猜测应享待遇的期限', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const result = await settleRefund(
      {
        id: 're_partial',
        livemode: false,
        amount: 500,
        currency: 'usd',
        status: 'succeeded',
        chargeId: purchase.payment.charge.id,
        paymentIntentId: purchase.payment.intent.id,
        createdAt: purchase.start + 1,
        reason: null,
        failureReason: null,
        metadata,
      },
      null,
    );
    expect(result.decisionRequired).toBe(true);
    expect((await readPaidEntitlement(purchase.user)).paidThrough).toBe(
      new Date(purchase.end * 1000).toISOString(),
    );
    expect((await orderView(purchase.order.id)).refundedAmountMinor).toBe(500);

    await database.pool.query(
      "UPDATE billing_refunds SET entitlement_action='truncate',effective_at=$2,decision_reference='legal:case1' WHERE id=$1",
      [result.id, new Date((purchase.start + 10) * 1000)],
    );
    await settleRefund(
      {
        id: 're_partial',
        livemode: false,
        amount: 500,
        currency: 'usd',
        status: 'succeeded',
        chargeId: purchase.payment.charge.id,
        paymentIntentId: purchase.payment.intent.id,
        createdAt: purchase.start + 1,
        reason: null,
        failureReason: null,
        metadata,
      },
      0,
    );
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
  });
  it('[billing.dispute-overlap] 退款加上损失的纠纷不能逆转超过原钱，胜诉只恢复争议调整', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    await settleRefund(
      {
        id: 're_overlap',
        livemode: false,
        amount: 500,
        currency: 'usd',
        status: 'succeeded',
        chargeId: purchase.payment.charge.id,
        paymentIntentId: purchase.payment.intent.id,
        createdAt: purchase.start + 1,
        reason: null,
        failureReason: null,
        metadata,
      },
      null,
    );
    const dispute = {
      id: 'dp_overlap',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'needs_response',
      chargeId: purchase.payment.charge.id,
      paymentIntentId: purchase.payment.intent.id,
      createdAt: purchase.start + 2,
      evidenceDueAt: null,
      metadata,
    };

    await settleDispute(dispute, null);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);

    await settleDispute({ ...dispute, status: 'lost' }, 0);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
    expect(
      (await database.pool.query('SELECT sum(gross_minor) n FROM billing_tax_entries')).rows[0].n,
    ).toBe('0');

    await settleDispute({ ...dispute, status: 'won' }, 1);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect(
      (await database.pool.query('SELECT sum(gross_minor) n FROM billing_tax_entries')).rows[0].n,
    ).toBe('1000');
  });
  it('[billing.refund-observation-race] 粘贴供应商的观察无法覆盖更新的已持久化的退款', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const refund = {
      id: 're_stale',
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
    };
    await settleRefund(refund, null);
    await settleRefund({ ...refund, status: 'failed' }, 0);
    await expect(settleRefund(refund, 0)).rejects.toThrow();
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect(
      (
        await one<{ status: string }>(
          "SELECT status FROM billing_refunds WHERE provider_refund_id='re_stale'",
        )
      )?.status,
    ).toBe('failed');
  });
});

it('[billing.refund-repeated-reversal] 重复成功/失败过渡，保留财务金额和原始赠款界限', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const refund = {
    id: 're_toggle',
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
  };
  await settleRefund(refund, null);
  await settleRefund({ ...refund, status: 'failed' }, 0);
  await settleRefund(refund, 1);
  await settleRefund({ ...refund, status: 'failed' }, 2);
  expect(
    (await database.pool.query('SELECT sum(gross_minor) n FROM billing_tax_entries')).rows[0].n,
  ).toBe('1500');
  expect((await readPaidEntitlement(purchase.user)).paidThrough).toBe(
    new Date(purchase.end * 1000).toISOString(),
  );
  expect(
    (
      await database.pool.query(
        "SELECT count(*) n FROM billing_tax_entries WHERE kind='correction' AND reverses_id IS NOT NULL",
      )
    ).rows[0].n,
  ).toBe('2');
});
it('[billing.cumulative-refund-reversal] 反复一个部分退款可恢复被先前全退款撤销的赠款', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const refund = {
    id: 're_first_half',
    livemode: false,
    amount: 750,
    currency: 'usd',
    status: 'succeeded',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    reason: null,
    failureReason: null,
    metadata,
  };
  await settleRefund(refund, null);
  await settleRefund({ ...refund, id: 're_second_half' }, null);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);

  await settleRefund({ ...refund, status: 'failed' }, 0);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  expect((await orderView(purchase.order.id)).refundedAmountMinor).toBe(750);
});

it.each(['retain', 'truncate'])(
  '累计全退时重放先前的 %s 决策，第二笔退款逆转后只恢复被自动撤销的权益',
  async (action) => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const a = {
      id: 're_first',
      livemode: false,
      amount: 750,
      currency: 'usd',
      status: 'succeeded',
      chargeId: purchase.payment.charge.id,
      paymentIntentId: purchase.payment.intent.id,
      createdAt: purchase.start,
      reason: null,
      failureReason: null,
      metadata,
    };
    const b = { ...a, id: 're_second' };
    const first = await settleRefund(a, null);
    const end = new Date(Date.now() + 3600000);
    await database.pool.query(
      "UPDATE billing_refunds SET entitlement_action=$2, effective_at=$3, decision_reference='legal:partial', revision=revision+1 WHERE id=$1",
      [first.id, action, action === 'truncate' ? end : null],
    );
    await settleRefund(b, null);
    await settleRefund(a, 1);
    await settleRefund(a, 1);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
    const adjustments = await database.pool.query(
      'SELECT kind,decision_reference,effective_at FROM billing_adjustments WHERE refund_id=$1 ORDER BY kind',
      [first.id],
    );
    expect(adjustments.rows).toEqual(
      expect.arrayContaining([
        { kind: 'revoke', decision_reference: 'policy:full_refund', effective_at: null },
        {
          kind: action,
          decision_reference: 'legal:partial',
          effective_at: action === 'truncate' ? end : null,
        },
      ]),
    );
    expect(adjustments.rowCount).toBe(2);
    // Model an old replay recorded with the manual reference before the fix.
    await database.pool.query(
      `INSERT INTO billing_adjustments(id,grant_id,refund_id,kind,decision_reference,source_key,created_at)
       SELECT gen_random_uuid(),grant_id,refund_id,'revoke','legal:partial','legacy:policy',now()
       FROM billing_adjustments WHERE refund_id=$1 AND kind='revoke'`,
      [first.id],
    );
    await settleRefund({ ...b, status: 'failed' }, 0);
    await settleRefund(a, 1);
    expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
    expect((await readPaidEntitlement(purchase.user, end)).active).toBe(action === 'retain');
    expect((await orderView(purchase.order.id)).refundedAmountMinor).toBe(750);
  },
);
