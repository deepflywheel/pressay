import { randomUUID } from 'node:crypto';
import type { StripeRefundSnapshot, StripeDisputeSnapshot } from '@deepflywheel/billing/stripe';
import { getPool, withTransaction, type DbClient } from '../../platform/db/database.js';
import {
  BillingError,
  digest,
  integer,
  offerById,
  type PaymentRow,
  type RefundRow,
  type DisputeRow,
  type TaskRow,
  type SubscriptionRow,
} from './model.js';
import { billingConfig } from './runtime.js';
import {
  one,
  confirmedIntervalChange,
  accountById,
  findOrder,
  assertLease,
  enqueue,
} from './repository.js';
import type { ProviderPayment } from './provider.js';

/** The only financial commit: a verified, captured Invoice creates its payment, grant and first-purchase counters together. */
export async function settlePayment(
  subscription: SubscriptionRow,
  value: ProviderPayment,
  task?: TaskRow,
  invoiceKind?: 'initial' | 'renewal',
): Promise<void> {
  const { invoice, intent, charge, balance } = value;
  const line = invoice.lines[0];
  const priceId = line?.priceId;
  const config = billingConfig();
  if (
    invoice.livemode !== (config.environment === 'live') ||
    intent.livemode !== invoice.livemode ||
    charge.livemode !== invoice.livemode ||
    invoice.status !== 'paid' ||
    !invoice.paidAt ||
    invoice.collectionMethod !== 'charge_automatically' ||
    !['subscription_create', 'subscription_cycle'].includes(invoice.billingReason ?? '') ||
    invoice.lines.length !== 1 ||
    !line ||
    !priceId ||
    line.proration !== false ||
    line.quantity !== 1 ||
    line.subscriptionId !== subscription.provider_subscription_id ||
    invoice.subscriptionId !== subscription.provider_subscription_id ||
    line.periodEnd <= line.periodStart ||
    invoice.amountPaid !== invoice.amountDue ||
    invoice.amountPaid <= 0 ||
    invoice.currency !== 'usd' ||
    line.currency !== 'usd' ||
    intent.status !== 'succeeded' ||
    intent.latestChargeId !== charge.id ||
    !charge.paid ||
    intent.amountReceived !== invoice.amountPaid ||
    charge.amount !== invoice.amountPaid ||
    intent.currency !== 'usd' ||
    charge.currency !== 'usd' ||
    charge.paymentIntentId !== intent.id ||
    charge.customerId !== invoice.customerId ||
    intent.customerId !== invoice.customerId ||
    (charge.paymentMethodType !== 'card' && charge.paymentMethodType !== 'alipay') ||
    !intent.paymentMethodTypes.includes(charge.paymentMethodType)
  )
    throw new BillingError('upstream_unavailable');
  await withTransaction(async (db) => {
    const account = await accountById(subscription.billing_account_id, db, true);
    if (task) await assertLease(task, db);
    if (invoice.customerId !== account.provider_customer_id)
      throw new BillingError('upstream_unavailable');
    const initial = await findOrder(subscription.initial_order_id, undefined, db);
    const change =
      priceId === initial.provider_price_id
        ? null
        : await confirmedIntervalChange(account.id, priceId, db);
    const offer = offerById(change?.target_offer_id ?? initial.offer_id);
    const addedTax = offer.taxInclusive ? 0 : invoice.providerTaxAmount;
    const amountMatches =
      addedTax === null
        ? invoice.amountPaid >= offer.amountMinor
        : addedTax >= 0 && invoice.amountPaid === offer.amountMinor + addedTax;
    if (
      (priceId !== initial.provider_price_id && !change) ||
      line.productId !== initial.provider_product_id ||
      (charge.paymentMethodType === 'alipay' && offer.interval !== 'month') ||
      !amountMatches ||
      line.amount !== offer.amountMinor
    )
      throw new BillingError('upstream_unavailable');
    const prior = await one<PaymentRow>(
      'SELECT * FROM billing_transactions WHERE environment=$1 AND provider_account_id=$2 AND provider_invoice_id=$3',
      [account.environment, account.provider_account_id, invoice.id],
      db,
    );
    if (prior) {
      if (
        prior.billing_account_id !== account.id ||
        prior.subscription_id !== subscription.id ||
        prior.provider_charge_id !== charge.id ||
        prior.provider_payment_intent_id !== intent.id ||
        integer(prior.amount_minor) !== invoice.amountPaid
      )
        throw new BillingError('upstream_unavailable');
      if (balance) await saveBalance(prior.id, charge.id, balance, db);
      return;
    }
    const kind =
      invoiceKind ?? (invoice.billingReason === 'subscription_create' ? 'initial' : 'renewal');
    const orderId = kind === 'initial' ? initial.id : null;
    if (orderId && initial.provider_invoice_id && initial.provider_invoice_id !== invoice.id)
      throw new BillingError('conflict');
    const paidAt = new Date(invoice.paidAt! * 1000);
    const start = new Date(line.periodStart * 1000);
    const end = new Date(line.periodEnd * 1000);
    // Unknown tax is recorded explicitly and cannot turn an actual payment into a lost payment.
    const taxObserved =
      invoice.automaticTaxEnabled &&
      invoice.automaticTaxStatus === 'complete' &&
      invoice.providerTaxAmount !== null;
    const tax = taxObserved ? invoice.providerTaxAmount : null;
    // A zero collection does not prove jurisdiction registration or zero tax liability.
    const taxKnown = taxObserved && tax! > 0;
    const due = taxKnown ? tax : null;
    const taxVersion = taxObserved ? 'stripe-tax:invoice:v1' : null;
    const country = invoice.buyerTaxCountry ?? charge.buyerBillingCountry;
    if (orderId) {
      await db.query(
        `UPDATE billing_orders SET status='paid',subscription_id=$2,provider_invoice_id=$3,paid_at=$4,service_starts_at=$5,service_ends_at=$6,buyer_country=$7,buyer_subdivision=$8,tax_collected_minor=$9,tax_due_minor=$10,tax_source_version=$11,tax_registration=$12,updated_at=now() WHERE id=$1`,
        [
          orderId,
          subscription.id,
          invoice.id,
          paidAt,
          start,
          end,
          country,
          invoice.buyerTaxSubdivision,
          tax,
          due,
          taxVersion,
          taxKnown ? 'registered' : 'unknown',
        ],
      );
    }
    const paymentId = randomUUID();
    await db.query(
      `INSERT INTO billing_transactions (id,billing_account_id,provider,environment,provider_account_id,order_id,provider_invoice_id,provider_payment_intent_id,provider_charge_id,method,amount_minor,currency,paid_at,
        subscription_id,offer_id,provider_price_id,quoted_amount_minor,terms_version,refund_policy_version,acceptance_locale,accepted_at,
        created_at,updated_at)
       VALUES ($1,$2,'stripe',$3,$4,$5,$6,$7,$8,$9,$10,'USD',$11,$12,$13,$14,$15,$16,$17,$18,$19,now(),now())`,
      [
        paymentId,
        account.id,
        account.environment,
        account.provider_account_id,
        orderId,
        invoice.id,
        intent.id,
        charge.id,
        charge.paymentMethodType,
        invoice.amountPaid,
        paidAt,
        subscription.id,
        offer.id,
        priceId,
        offer.amountMinor,
        change?.terms_version ?? initial.terms_version,
        change?.refund_policy_version ?? initial.refund_policy_version,
        change?.acceptance_locale ?? initial.acceptance_locale,
        change?.accepted_at ?? initial.accepted_at,
      ],
    );
    if (balance) await saveBalance(paymentId, charge.id, balance, db);
    await db.query(
      `INSERT INTO billing_tax_entries (id,transaction_id,kind,source_key,currency,gross_minor,collected_minor,due_minor,tax_source_version,buyer_country,buyer_subdivision,seller_entity,tax_registration,occurred_at,created_at) VALUES ($1,$2,'sale',$3,'USD',$4,$5,$6,$7,$8,$9,'deepflywheel_hk',$10,$11,now())`,
      [
        randomUUID(),
        paymentId,
        `sale:${paymentId}`,
        invoice.amountPaid,
        tax,
        due,
        taxVersion,
        country,
        invoice.buyerTaxSubdivision,
        taxKnown ? 'registered' : 'unknown',
        paidAt,
      ],
    );
    await db.query(
      `INSERT INTO billing_grants (id,billing_account_id,transaction_id,provider,seller_entity,buyer_country,buyer_subdivision,plan,starts_at,ends_at,source_key,created_at) VALUES ($1,$2,$3,'stripe','deepflywheel_hk',$4,$5,'pro',$6,$7,'stripe:payment:'||$3::uuid::text,now())`,
      [randomUUID(), account.id, paymentId, country, invoice.buyerTaxSubdivision, start, end],
    );
    const column = offer.interval === 'month' ? 'monthly_pro_counted' : 'yearly_pro_counted';
    const counter =
      offer.interval === 'month' ? 'monthly_pro_users_total' : 'yearly_pro_users_total';
    const first = await db.query(
      `UPDATE billing_accounts SET ${column}=true,updated_at=now() WHERE id=$1 AND NOT ${column} RETURNING id`,
      [account.id],
    );
    if (first.rowCount)
      await db.query(
        `INSERT INTO billing_metrics (environment,${counter},updated_at) VALUES ($1,1,now()) ON CONFLICT (environment) DO UPDATE SET ${counter}=billing_metrics.${counter}+1,updated_at=now()`,
        [account.environment],
      );
    if (!taxKnown) {
      await enqueue('subscription', subscription.id, db, `tax:${invoice.id}`);
      await db.query(
        `UPDATE billing_tasks SET state='attention',last_error='tax_unknown',updated_at=now() WHERE business_key=$1`,
        [`${config.environment}:${config.accountId}:tax:${invoice.id}`],
      );
    }
  });
}
async function saveBalance(
  id: string,
  chargeId: string,
  balance: NonNullable<ProviderPayment['balance']>,
  db: DbClient,
): Promise<void> {
  if (balance.sourceId !== chargeId || balance.amount - balance.fee !== balance.net)
    throw new BillingError('upstream_unavailable');
  await db.query(
    'UPDATE billing_transactions SET provider_balance_transaction_id=$2,settlement_currency=$3,settlement_gross_minor=$4,settlement_fee_minor=$5,settlement_net_minor=$6,updated_at=now() WHERE id=$1',
    [id, balance.id, balance.currency.toUpperCase(), balance.amount, balance.fee, balance.net],
  );
}
export async function paymentForCharge(id: string, db: DbClient = getPool()): Promise<PaymentRow> {
  const config = billingConfig();
  const payment = await one<PaymentRow>(
    'SELECT * FROM billing_transactions WHERE environment=$1 AND provider_account_id=$2 AND provider_charge_id=$3',
    [config.environment, config.accountId, id],
    db,
  );
  if (!payment) throw new BillingError('not_found');
  return payment;
}
/** Recompute the total economic reversal so a refund and dispute cannot reverse the same cent twice. */
async function financialDelta(
  payment: PaymentRow,
  source: { refundId?: string; disputeId?: string; key: string },
  db: DbClient,
): Promise<void> {
  const refunds = await one<{ total: string }>(
    `SELECT COALESCE(sum(amount_minor),0)::text AS total FROM billing_refunds WHERE transaction_id=$1 AND status='succeeded'`,
    [payment.id],
    db,
  );
  const disputes = await one<{ total: string }>(
    `SELECT COALESCE(sum(amount_minor),0)::text AS total FROM billing_disputes WHERE transaction_id=$1 AND status='lost'`,
    [payment.id],
    db,
  );
  const refunded = integer(refunds!.total);
  const amount = integer(payment.amount_minor);
  if (refunded > amount) throw new BillingError('upstream_unavailable');
  const reversed = Math.min(amount, refunded + integer(disputes!.total));
  const previous = integer(payment.refunded_amount_minor) + integer(payment.reversed_amount_minor);
  if (reversed !== previous) {
    const sale = await one<{
      collected_minor: string | null;
      due_minor: string | null;
      tax_source_version: string | null;
      buyer_country: string | null;
      buyer_subdivision: string | null;
      tax_registration: string;
    }>(
      `SELECT COALESCE(c.collected_minor,s.collected_minor) AS collected_minor,
              COALESCE(c.due_minor,s.due_minor) AS due_minor,
              COALESCE(c.tax_source_version,s.tax_source_version) AS tax_source_version,
              s.buyer_country,s.buyer_subdivision,s.tax_registration
       FROM billing_tax_entries s LEFT JOIN billing_tax_entries c ON c.reverses_id=s.id AND c.kind='correction'
       WHERE s.transaction_id=$1 AND s.kind='sale'`,
      [payment.id],
      db,
    );
    if (!sale) throw new BillingError('upstream_unavailable');
    const taxDelta = (value: string | number | null) =>
      value === null
        ? null
        : Math.round((integer(value) * previous) / amount) -
          Math.round((integer(value) * reversed) / amount);
    const reversal =
      reversed < previous
        ? await one<{ id: string }>(
            `SELECT e.id FROM billing_tax_entries e WHERE e.transaction_id=$1 AND e.gross_minor<0 AND e.refund_id IS NOT DISTINCT FROM $2 AND e.dispute_id IS NOT DISTINCT FROM $3 AND NOT EXISTS(SELECT 1 FROM billing_tax_entries c WHERE c.reverses_id=e.id) ORDER BY e.created_at DESC LIMIT 1`,
            [payment.id, source.refundId ?? null, source.disputeId ?? null],
            db,
          )
        : null;
    await db.query(
      `INSERT INTO billing_tax_entries (id,transaction_id,refund_id,dispute_id,kind,source_key,currency,gross_minor,collected_minor,due_minor,tax_source_version,buyer_country,buyer_subdivision,seller_entity,tax_registration,reverses_id,occurred_at,created_at) VALUES ($1,$2,$3,$4,$5,$6,'USD',$7,$8,$9,$10,$11,$12,'deepflywheel_hk',$13,$14,now(),now()) ON CONFLICT (source_key) DO NOTHING`,
      [
        randomUUID(),
        payment.id,
        source.refundId ?? null,
        source.disputeId ?? null,
        reversed < previous ? 'correction' : source.refundId ? 'refund' : 'reversal',
        source.key,
        previous - reversed,
        taxDelta(sale.collected_minor),
        taxDelta(sale.due_minor),
        sale.tax_source_version,
        sale.buyer_country,
        sale.buyer_subdivision,
        sale.tax_registration,
        reversal?.id ?? null,
      ],
    );
  }
  await db.query(
    'UPDATE billing_transactions SET refunded_amount_minor=$2,reversed_amount_minor=$3,updated_at=now() WHERE id=$1',
    [payment.id, refunded, reversed - refunded],
  );
  if (payment.order_id) {
    await db.query('UPDATE billing_orders SET status=$2,updated_at=now() WHERE id=$1', [
      payment.order_id,
      refunded === amount
        ? 'refunded'
        : reversed === amount
          ? 'reversed'
          : refunded > 0
            ? 'partially_refunded'
            : 'paid',
    ]);
  }
}
async function adjustment(
  payment: PaymentRow,
  source: { refundId?: string; disputeId?: string; key: string },
  kind: 'retain' | 'revoke' | 'truncate' | 'restore',
  at: Date | null,
  reference: string,
  db: DbClient,
): Promise<void> {
  const grant = await one<{ id: string; starts_at: Date; ends_at: Date }>(
    'SELECT * FROM billing_grants WHERE transaction_id=$1',
    [payment.id],
    db,
  );
  if (!grant) throw new BillingError('upstream_unavailable');
  if (kind === 'truncate' && (!at || at < grant.starts_at || at > grant.ends_at))
    throw new BillingError('conflict');
  if (kind === 'restore') {
    const adjustments = await db.query<{ id: string }>(
      `SELECT a.id FROM billing_adjustments a WHERE a.grant_id=$1 AND a.refund_id IS NOT DISTINCT FROM $2 AND a.dispute_id IS NOT DISTINCT FROM $3 AND a.kind IN ('revoke','truncate') AND NOT EXISTS (SELECT 1 FROM billing_adjustments r WHERE r.reverses_id=a.id)`,
      [grant.id, source.refundId ?? null, source.disputeId ?? null],
    );
    for (const row of adjustments.rows)
      await db.query(
        `INSERT INTO billing_adjustments (id,grant_id,refund_id,dispute_id,kind,reverses_id,decision_reference,source_key,created_at) VALUES ($1,$2,$3,$4,'restore',$5,$6,$7,now()) ON CONFLICT (source_key) DO NOTHING`,
        [
          randomUUID(),
          grant.id,
          source.refundId ?? null,
          source.disputeId ?? null,
          row.id,
          reference,
          `${source.key}:restore:${row.id}`,
        ],
      );
  } else if (
    !(await one(
      `SELECT a.id FROM billing_adjustments a WHERE a.grant_id=$1 AND a.refund_id IS NOT DISTINCT FROM $2 AND a.dispute_id IS NOT DISTINCT FROM $3 AND a.kind=$4 AND NOT EXISTS(SELECT 1 FROM billing_adjustments r WHERE r.reverses_id=a.id)`,
      [grant.id, source.refundId ?? null, source.disputeId ?? null, kind],
      db,
    ))
  )
    await db.query(
      `INSERT INTO billing_adjustments (id,grant_id,refund_id,dispute_id,kind,effective_at,decision_reference,source_key,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()) ON CONFLICT (source_key) DO NOTHING`,
      [
        randomUUID(),
        grant.id,
        source.refundId ?? null,
        source.disputeId ?? null,
        kind,
        at,
        reference,
        `${source.key}:grant`,
      ],
    );
}
export async function settleRefund(
  value: StripeRefundSnapshot,
  expectedRevision: number | null,
  task?: TaskRow,
): Promise<{
  id: string;
  cancelSubscriptionId: string | null;
  decisionRequired: boolean;
}> {
  if (
    !value.chargeId ||
    value.livemode !== (billingConfig().environment === 'live') ||
    value.currency !== 'usd' ||
    value.amount <= 0
  )
    throw new BillingError('upstream_unavailable');
  return withTransaction(async (db) => {
    const found = await paymentForCharge(value.chargeId!, db);
    await accountById(found.billing_account_id, db, true);
    if (task) await assertLease(task, db);
    const payment = (await one<PaymentRow>(
      'SELECT * FROM billing_transactions WHERE id=$1 FOR UPDATE',
      [found.id],
      db,
    ))!;
    if (
      (value.paymentIntentId && value.paymentIntentId !== payment.provider_payment_intent_id) ||
      value.amount > integer(payment.amount_minor)
    )
      throw new BillingError('upstream_unavailable');
    const existing = await one<RefundRow>(
      'SELECT * FROM billing_refunds WHERE environment=$1 AND provider_account_id=$2 AND provider_refund_id=$3',
      [payment.environment, payment.provider_account_id, value.id],
      db,
    );
    if (
      (existing && integer(existing.revision) !== expectedRevision) ||
      (!existing && expectedRevision !== null)
    )
      throw new BillingError('conflict');
    const status =
      value.status === 'canceled'
        ? 'cancelled'
        : value.status === 'succeeded' || value.status === 'failed'
          ? value.status
          : 'pending';
    const key = digest({
      status,
      amount: value.amount,
      charge: value.chargeId,
      failure: value.failureReason,
    });
    const id = existing?.id ?? randomUUID();
    if (!existing)
      await db.query(
        `INSERT INTO billing_refunds (id,environment,provider_account_id,transaction_id,provider_refund_id,amount_minor,status,reason,observation_key,provider_created_at,observed_at,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'unclassified',$8,$9,now(),now(),now())`,
        [
          id,
          payment.environment,
          payment.provider_account_id,
          payment.id,
          value.id,
          value.amount,
          status,
          key,
          new Date(value.createdAt * 1000),
        ],
      );
    else
      await db.query(
        'UPDATE billing_refunds SET status=$2,amount_minor=$3,observation_key=$4,revision=revision+CASE WHEN observation_key IS DISTINCT FROM $4 THEN 1 ELSE 0 END,observed_at=now(),updated_at=CASE WHEN status IS DISTINCT FROM $2 OR amount_minor IS DISTINCT FROM $3 THEN now() ELSE updated_at END WHERE id=$1',
        [id, status, value.amount, key],
      );
    const source = {
      refundId: id,
      key: `refund:${id}:${existing ? integer(existing.revision) + (existing.observation_key === key ? 0 : 1) : 0}:${key}`,
    };
    await financialDelta(payment, source, db);
    const full = value.amount === integer(payment.amount_minor);
    const cumulative = await one<{ amount: string }>(
      `SELECT refunded_amount_minor::text AS amount FROM billing_transactions WHERE id=$1`,
      [payment.id],
      db,
    );
    const revoke = full || integer(cumulative!.amount) === integer(payment.amount_minor);
    if (integer(cumulative!.amount) < integer(payment.amount_minor)) {
      // Older replays could attribute an automatic revocation to the manual
      // decision on a partial refund. Partial decisions can only retain or truncate.
      const obsolete = await db.query<{
        id: string;
        grant_id: string;
        refund_id: string;
      }>(
        `SELECT a.id,a.grant_id,a.refund_id FROM billing_adjustments a JOIN billing_refunds r ON r.id=a.refund_id WHERE r.transaction_id=$1 AND r.amount_minor<$2 AND a.kind='revoke' AND
        (a.decision_reference='policy:full_refund' OR
          (r.entitlement_action IN ('retain','truncate') AND a.decision_reference=r.decision_reference))
        AND NOT EXISTS(SELECT 1 FROM billing_adjustments c WHERE c.reverses_id=a.id)`,
        [payment.id, payment.amount_minor],
      );
      for (const item of obsolete.rows)
        await db.query(
          `INSERT INTO billing_adjustments (id,grant_id,refund_id,kind,reverses_id,decision_reference,source_key,created_at) VALUES ($1,$2,$3,'restore',$4,'provider:cumulative_refund_changed',$5,now())`,
          [
            randomUUID(),
            item.grant_id,
            item.refund_id,
            item.id,
            `${source.key}:cumulative:${item.id}`,
          ],
        );
    }
    if (status === 'succeeded') {
      // Keep the manual action independent of cumulative revocation, including
      // when the decision first arrives while another refund is still successful.
      if (!full && existing?.entitlement_action)
        await adjustment(
          payment,
          { ...source, key: `${source.key}:decision` },
          existing.entitlement_action,
          existing.effective_at ?? null,
          existing.decision_reference!,
          db,
        );
      if (revoke)
        await adjustment(
          payment,
          { ...source, key: `${source.key}:policy` },
          'revoke',
          null,
          'policy:full_refund',
          db,
        );
    } else if (existing?.status === 'succeeded')
      await adjustment(payment, source, 'restore', null, 'provider:refund_reversed', db);
    const subscription = payment.subscription_id
      ? await one<SubscriptionRow>(
          'SELECT * FROM billing_subscriptions WHERE id=$1',
          [payment.subscription_id],
          db,
        )
      : null;
    return {
      id,
      cancelSubscriptionId:
        status === 'succeeded' && (revoke || existing?.cancel_subscription)
          ? (subscription?.provider_subscription_id ?? null)
          : null,
      decisionRequired: status === 'succeeded' && !revoke && !existing?.entitlement_action,
    };
  });
}
export async function settleDispute(
  value: StripeDisputeSnapshot,
  expectedRevision: number | null,
  task?: TaskRow,
): Promise<{ id: string; cancelSubscriptionId: string | null }> {
  if (
    value.livemode !== (billingConfig().environment === 'live') ||
    value.currency !== 'usd' ||
    value.amount <= 0
  )
    throw new BillingError('upstream_unavailable');
  return withTransaction(async (db) => {
    const found = await paymentForCharge(value.chargeId, db);
    await accountById(found.billing_account_id, db, true);
    if (task) await assertLease(task, db);
    const payment = (await one<PaymentRow>(
      'SELECT * FROM billing_transactions WHERE id=$1 FOR UPDATE',
      [found.id],
      db,
    ))!;
    if (
      value.amount > integer(payment.amount_minor) ||
      (value.paymentIntentId && value.paymentIntentId !== payment.provider_payment_intent_id)
    )
      throw new BillingError('upstream_unavailable');
    const existing = await one<DisputeRow>(
      'SELECT * FROM billing_disputes WHERE environment=$1 AND provider_account_id=$2 AND provider_dispute_id=$3',
      [payment.environment, payment.provider_account_id, value.id],
      db,
    );
    if (
      (existing && integer(existing.revision) !== expectedRevision) ||
      (!existing && expectedRevision !== null)
    )
      throw new BillingError('conflict');
    const status =
      value.status === 'lost'
        ? 'lost'
        : ['won', 'warning_closed', 'prevented'].includes(value.status)
          ? 'won'
          : 'open';
    const key = digest({
      status,
      amount: value.amount,
      charge: value.chargeId,
    });
    const id = existing?.id ?? randomUUID();
    if (!existing)
      await db.query(
        `INSERT INTO billing_disputes (id,environment,provider_account_id,transaction_id,provider_dispute_id,amount_minor,status,observation_key,observed_at,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),now(),now())`,
        [
          id,
          payment.environment,
          payment.provider_account_id,
          payment.id,
          value.id,
          value.amount,
          status,
          key,
        ],
      );
    else
      await db.query(
        'UPDATE billing_disputes SET status=$2,amount_minor=$3,observation_key=$4,revision=revision+CASE WHEN observation_key IS DISTINCT FROM $4 THEN 1 ELSE 0 END,observed_at=now(),updated_at=CASE WHEN status IS DISTINCT FROM $2 OR amount_minor IS DISTINCT FROM $3 THEN now() ELSE updated_at END WHERE id=$1',
        [id, status, value.amount, key],
      );
    const source = {
      disputeId: id,
      key: `dispute:${id}:${existing ? integer(existing.revision) + (existing.observation_key === key ? 0 : 1) : 0}:${key}`,
    };
    await financialDelta(payment, source, db);
    if (status === 'lost')
      await adjustment(payment, source, 'revoke', null, 'provider:dispute_lost', db);
    else if (existing?.status === 'lost')
      await adjustment(payment, source, 'restore', null, 'provider:dispute_reversed', db);
    const sub = payment.subscription_id
      ? await one<SubscriptionRow>(
          'SELECT * FROM billing_subscriptions WHERE id=$1',
          [payment.subscription_id],
          db,
        )
      : null;
    return {
      id,
      cancelSubscriptionId: status === 'lost' ? (sub?.provider_subscription_id ?? null) : null,
    };
  });
}
