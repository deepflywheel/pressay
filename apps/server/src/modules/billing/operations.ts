import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hasAdminAccess } from '../../platform/auth/admin-access.js';
import { resolveSessionUser } from '../../platform/http/authenticate.js';
import { withTransaction, type DbClient } from '../../platform/db/database.js';
import { BillingError, integer, type PaymentRow, type RefundRow } from './model.js';
import { billingConfig, billingProvider } from './runtime.js';
import { one, hasLegacyBillingCommands, accountById, enqueue } from './repository.js';
import { settleRefund } from './settlement.js';
import { storeBillingConfig } from './store-runtime.js';
const taskScope = `(left(t.business_key,length($1))=$1 OR
  (left(t.business_key,length($2))=$2 AND (
    EXISTS(SELECT 1 FROM billing_accounts a WHERE a.id=t.target_id AND a.environment=$3) OR
    EXISTS(SELECT 1 FROM billing_store_orders p WHERE p.id=t.target_id AND p.environment=$3) OR
    EXISTS(SELECT 1 FROM billing_store_transactions x WHERE x.id=t.target_id AND x.environment=$3) OR
    EXISTS(SELECT 1 FROM billing_events e WHERE e.id=t.target_id AND e.environment=$3 AND e.provider='revenuecat'))))`;
const base = {
  environment: z.enum(['sandbox', 'live']),
  reason: z.string().min(3).max(500),
};
export const billingOperationSchema = z.discriminatedUnion('operation', [
  z.object({ ...base, operation: z.literal('attention') }).strict(),
  z
    .object({
      ...base,
      operation: z.literal('retry'),
      taskId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      ...base,
      operation: z.literal('refund_decision'),
      paymentId: z.string().uuid(),
      providerRefundId: z.string().min(1),
      decision: z.enum(['retain', 'revoke', 'truncate']),
      effectiveAt: z.string().datetime().nullable(),
      reference: z.string().min(3).max(200),
      refundReason: z.enum(['legal', 'service_discontinued']),
      cancelSubscription: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...base,
      operation: z.literal('tax_correction'),
      paymentId: z.string().uuid(),
      collectedMinor: z.number().int().nonnegative(),
      dueMinor: z.number().int().nonnegative(),
      taxSourceVersion: z.string().min(3).max(200),
      reference: z.string().min(3).max(200),
    })
    .strict(),
  z
    .object({
      ...base,
      operation: z.literal('retention_hold'),
      accountId: z.string().uuid(),
      reference: z.string().min(3).max(200).nullable(),
      reviewAt: z.string().datetime().nullable(),
    })
    .strict(),
  z
    .object({
      ...base,
      operation: z.literal('retention_purge'),
      accountId: z.string().uuid(),
    })
    .strict(),
]);
type Operation = z.infer<typeof billingOperationSchema>;
interface Snapshot {
  environment: 'sandbox' | 'live';
  businessKey: string;
  operation: Operation['operation'];
  state: string;
  amountMinor: number | null;
  effectiveAt: string | null;
  reference: string | null;
}
/** Internal CLI only: authenticates an existing administrative session; it cannot manufacture a payment or grant. */
export async function executeBillingOperation(
  raw: unknown,
  sessionToken: string,
): Promise<unknown> {
  const parsed = billingOperationSchema.safeParse(raw);
  if (!parsed.success) throw new BillingError('invalid_request');
  const command = parsed.data;
  const config = billingConfig();
  const reviewRead =
    command.environment === 'sandbox' &&
    config.environment === 'live' &&
    storeBillingConfig().reviewSandboxEnabled &&
    ['attention', 'retry'].includes(command.operation);
  if (config.realm !== 'global' || (command.environment !== config.environment && !reviewRead))
    throw new BillingError('forbidden');
  const actor = await resolveSessionUser(sessionToken);
  if (!actor || !(await hasAdminAccess(sessionToken, actor.user.email)))
    throw new BillingError('forbidden');
  const key =
    'paymentId' in command
      ? command.paymentId
      : 'accountId' in command
        ? command.accountId
        : 'taskId' in command
          ? command.taskId
          : 'attention';
  const snapshot = (
    state: string,
    amountMinor: number | null = null,
    effectiveAt: string | null = null,
    reference: string | null = null,
  ): Snapshot => ({
    environment: command.environment,
    businessKey: key,
    operation: command.operation,
    state,
    amountMinor,
    effectiveAt,
    reference,
  });
  const audit = async (db: DbClient, before: Snapshot | null, after: Snapshot) => {
    await db.query(
      `INSERT INTO admin_audit_logs (id,actor_user_id,actor_email,target_user_id,target_email,action,before_json,after_json,reason,created_at) VALUES ($1,$2,$3,NULL,NULL,'billing_operation',$4,$5,$6,now())`,
      [
        randomUUID(),
        actor.user.id,
        actor.user.email,
        JSON.stringify(before),
        JSON.stringify(after),
        command.reason,
      ],
    );
  };
  if (command.operation === 'attention')
    return withTransaction(async (db) => {
      const rows = (
        await db.query(
          `SELECT t.id,t.kind,t.target_id,t.last_error,t.attempts,t.updated_at FROM billing_tasks t WHERE t.state='attention' AND ${taskScope} ORDER BY t.updated_at DESC LIMIT 100`,
          [
            `${command.environment}:${config.accountId}:`,
            `store:${storeBillingConfig().projectId}:`,
            command.environment,
          ],
        )
      ).rows;
      await audit(db, null, snapshot('read'));
      return rows;
    });
  if (command.operation === 'retry')
    return withTransaction(async (db) => {
      const task = await one<{ state: string }>(
        `SELECT t.state FROM billing_tasks t WHERE t.id=$4 AND ${taskScope} FOR UPDATE`,
        [
          `${command.environment}:${config.accountId}:`,
          `store:${storeBillingConfig().projectId}:`,
          command.environment,
          command.taskId,
        ],
        db,
      );
      if (!task || task.state === 'running') throw new BillingError('conflict');
      await db.query(
        `UPDATE billing_tasks SET state='pending',attempts=0,last_error=NULL,next_attempt_at=now(),updated_at=now() WHERE id=$1`,
        [command.taskId],
      );
      await audit(db, snapshot(task.state), snapshot('pending'));
      return { state: 'pending' };
    });
  if (command.operation === 'refund_decision') {
    const payment = await one<PaymentRow>('SELECT * FROM billing_transactions WHERE id=$1', [
      command.paymentId,
    ]);
    if (!payment) throw new BillingError('not_found');
    await accountById(payment.billing_account_id);
    const before = await one<RefundRow>(
      'SELECT * FROM billing_refunds WHERE transaction_id=$1 AND provider_refund_id=$2',
      [payment.id, command.providerRefundId],
    );
    const observation = await billingProvider().refund(command.providerRefundId);
    if (observation.chargeId !== payment.provider_charge_id) throw new BillingError('conflict');
    const recorded = await settleRefund(observation, before ? integer(before.revision) : null);
    return withTransaction(async (db) => {
      await accountById(payment.billing_account_id, db, true);
      const refund = (await one<RefundRow>(
        'SELECT * FROM billing_refunds WHERE id=$1 FOR UPDATE',
        [recorded.id],
        db,
      ))!;
      if (refund.decision_reference) throw new BillingError('conflict');
      const grant = await one<{ starts_at: Date; ends_at: Date }>(
        'SELECT starts_at,ends_at FROM billing_grants WHERE transaction_id=$1',
        [payment.id],
        db,
      );
      const full = integer(refund.amount_minor) === integer(payment.amount_minor);
      if (
        (full && command.decision !== 'revoke') ||
        (!full && command.decision === 'revoke') ||
        (command.decision === 'truncate' &&
          (!command.effectiveAt ||
            !grant ||
            new Date(command.effectiveAt) < grant.starts_at ||
            new Date(command.effectiveAt) > grant.ends_at)) ||
        (command.decision !== 'truncate' && command.effectiveAt !== null)
      )
        throw new BillingError('conflict');
      await db.query(
        'UPDATE billing_refunds SET reason=$2,entitlement_action=$3,effective_at=$4,decision_reference=$5,cancel_subscription=$6,revision=revision+1,updated_at=now() WHERE id=$1',
        [
          refund.id,
          command.refundReason,
          command.decision,
          command.effectiveAt,
          command.reference,
          command.cancelSubscription,
        ],
      );
      await enqueue('refund', refund.id, db);
      await db.query(
        `UPDATE billing_tasks SET state='pending',attempts=0,last_error=NULL,next_attempt_at=now(),updated_at=now() WHERE state='attention' AND (target_id=$1 OR target_id IN (SELECT id FROM billing_events WHERE object_type='refund' AND object_id=$2))`,
        [refund.id, command.providerRefundId],
      );
      await audit(
        db,
        snapshot('unclassified', integer(refund.amount_minor)),
        snapshot(
          command.decision,
          integer(refund.amount_minor),
          command.effectiveAt,
          command.reference,
        ),
      );
      return { refundId: refund.id, state: 'pending' };
    });
  }
  if (command.operation === 'tax_correction')
    return withTransaction(async (db) => {
      const payment = await one<PaymentRow>(
        'SELECT * FROM billing_transactions WHERE id=$1 FOR UPDATE',
        [command.paymentId],
        db,
      );
      if (!payment) throw new BillingError('not_found');
      await accountById(payment.billing_account_id, db, true);
      if (
        command.collectedMinor > integer(payment.amount_minor) ||
        command.dueMinor > integer(payment.amount_minor)
      )
        throw new BillingError('conflict');
      const sale = await one<{
        id: string;
        collected_minor: string | null;
        due_minor: string | null;
      }>(
        "SELECT * FROM billing_tax_entries WHERE transaction_id=$1 AND kind='sale'",
        [payment.id],
        db,
      );
      if (
        !sale ||
        sale.due_minor !== null ||
        (sale.collected_minor !== null && integer(sale.collected_minor) !== command.collectedMinor)
      )
        throw new BillingError('conflict');
      const prior = await one(
        'SELECT id FROM billing_tax_entries WHERE reverses_id=$1',
        [sale.id],
        db,
      );
      if (prior) throw new BillingError('conflict');
      await db.query(
        `INSERT INTO billing_tax_entries (id,transaction_id,kind,reverses_id,source_key,currency,gross_minor,collected_minor,due_minor,tax_source_version,buyer_country,buyer_subdivision,seller_entity,tax_registration,occurred_at,created_at) SELECT $1,transaction_id,'correction',id,$2,currency,0,$3,$4,$5,buyer_country,buyer_subdivision,seller_entity,tax_registration,now(),now() FROM billing_tax_entries WHERE id=$6`,
        [
          randomUUID(),
          `tax:${payment.id}:${command.reference}`,
          command.collectedMinor,
          command.dueMinor,
          command.taxSourceVersion,
          sale.id,
        ],
      );
      const reversed =
        integer(payment.refunded_amount_minor) + integer(payment.reversed_amount_minor);
      if (reversed > 0)
        await db.query(
          `INSERT INTO billing_tax_entries (id,transaction_id,kind,source_key,currency,gross_minor,collected_minor,due_minor,tax_source_version,buyer_country,buyer_subdivision,seller_entity,tax_registration,occurred_at,created_at) SELECT $1,transaction_id,'correction',$2,currency,0,$3,$4,$5,buyer_country,buyer_subdivision,seller_entity,tax_registration,now(),now() FROM billing_tax_entries WHERE id=$6`,
          [
            randomUUID(),
            `tax:${payment.id}:${command.reference}:reversal`,
            -Math.round((command.collectedMinor * reversed) / integer(payment.amount_minor)),
            -Math.round((command.dueMinor * reversed) / integer(payment.amount_minor)),
            command.taxSourceVersion,
            sale.id,
          ],
        );
      await audit(
        db,
        snapshot('unknown'),
        snapshot('corrected', command.collectedMinor, null, command.reference),
      );
      return { state: 'corrected' };
    });
  return withTransaction(async (db) => {
    const account = await accountById(command.accountId, db, true);
    if (account.environment !== command.environment) throw new BillingError('forbidden');
    if (command.operation === 'retention_hold') {
      if (
        (command.reference === null) !== (command.reviewAt === null) ||
        (command.reviewAt && new Date(command.reviewAt) <= new Date())
      )
        throw new BillingError('invalid_request');
      const old = await one<{
        retention_hold_reference: string | null;
        retention_review_at: Date | null;
      }>(
        'SELECT retention_hold_reference,retention_review_at FROM billing_accounts WHERE id=$1',
        [account.id],
        db,
      );
      await db.query(
        'UPDATE billing_accounts SET retention_hold_reference=$2,retention_review_at=$3,updated_at=now() WHERE id=$1',
        [account.id, command.reference, command.reviewAt],
      );
      await audit(
        db,
        snapshot(
          old!.retention_hold_reference ? 'held' : 'unheld',
          null,
          old!.retention_review_at?.toISOString() ?? null,
          old!.retention_hold_reference,
        ),
        snapshot(command.reference ? 'held' : 'unheld', null, command.reviewAt, command.reference),
      );
      return { state: command.reference ? 'held' : 'unheld' };
    }
    const eligible = await one(
      `SELECT id FROM billing_accounts a WHERE a.id=$1 AND a.user_id IS NULL AND a.detached_at<now()-interval '7 years' AND a.retention_hold_reference IS NULL AND NOT EXISTS (SELECT 1 FROM billing_orders o WHERE o.billing_account_id=a.id AND (o.status='pending' OR COALESCE(o.paid_at,o.created_at)>now()-interval '7 years')) AND NOT EXISTS (SELECT 1 FROM billing_transactions p WHERE p.billing_account_id=a.id AND p.paid_at>now()-interval '7 years') AND NOT EXISTS (SELECT 1 FROM billing_tax_entries e JOIN billing_transactions p ON p.id=e.transaction_id WHERE p.billing_account_id=a.id AND e.occurred_at>now()-interval '7 years') AND NOT EXISTS (SELECT 1 FROM billing_grants g WHERE g.billing_account_id=a.id AND g.ends_at>now()-interval '7 years') AND NOT EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.billing_account_id=a.id AND s.status NOT IN ('cancelled','incomplete_expired')) AND NOT EXISTS (SELECT 1 FROM billing_refunds r JOIN billing_transactions p ON p.id=r.transaction_id WHERE p.billing_account_id=a.id AND (r.status='pending' OR r.updated_at>now()-interval '7 years')) AND NOT EXISTS (SELECT 1 FROM billing_disputes d JOIN billing_transactions p ON p.id=d.transaction_id WHERE p.billing_account_id=a.id AND (d.status='open' OR d.updated_at>now()-interval '7 years')) AND (a.deletion_accepted_at IS NULL OR a.deletion_cleanup_confirmed_at IS NOT NULL)`,
      [account.id],
      db,
    );
    if (!eligible) throw new BillingError('conflict');
    const storeProtected = await one(
      `SELECT 1 WHERE
      EXISTS(SELECT 1 FROM billing_store_subscriptions s WHERE s.billing_account_id=$1 AND
        (s.status NOT IN ('expired','revoked') OR s.auto_renews IS TRUE OR
         COALESCE(s.access_expires_at,s.period_ends_at,s.created_at)>now()-interval '7 years' OR
         EXISTS(SELECT 1 FROM billing_store_transactions x WHERE x.subscription_id=s.id AND x.billing_account_id<>$1) OR
         EXISTS(SELECT 1 FROM billing_store_orders p WHERE p.subscription_id=s.id AND p.billing_account_id<>$1))) OR
      EXISTS(SELECT 1 FROM billing_store_ownership_transfers h JOIN billing_store_subscriptions s ON s.id=h.subscription_id
        WHERE (h.from_account_id=$1 OR h.to_account_id=$1) AND
        (h.created_at>now()-interval '7 years' OR s.status NOT IN ('expired','revoked') OR s.auto_renews IS TRUE OR
         COALESCE(s.access_expires_at,s.period_ends_at,s.created_at)>now()-interval '7 years')) OR
      EXISTS(SELECT 1 FROM billing_store_transactions x WHERE x.billing_account_id=$1 AND
        GREATEST(x.purchased_at,x.ends_at)>now()-interval '7 years') OR
      EXISTS(SELECT 1 FROM billing_store_orders p WHERE p.billing_account_id=$1 AND
        (p.state IN ('prepared','pending','attention') OR p.accepted_at>now()-interval '7 years')) OR
      EXISTS(SELECT 1 FROM billing_adjustments j JOIN billing_grants g ON g.id=j.grant_id
        WHERE g.billing_account_id=$1 AND j.created_at>now()-interval '7 years')`,
      [account.id],
      db,
    );
    if (storeProtected) throw new BillingError('conflict');
    const ids = (
      await db.query<{ id: string }>(
        `SELECT id FROM billing_accounts WHERE id=$1 UNION SELECT id FROM billing_store_orders WHERE billing_account_id=$1 UNION SELECT id FROM billing_store_subscriptions WHERE billing_account_id=$1 UNION SELECT id FROM billing_store_transactions WHERE billing_account_id=$1 UNION SELECT id FROM billing_orders WHERE billing_account_id=$1 UNION SELECT id FROM billing_subscriptions WHERE billing_account_id=$1 UNION SELECT r.id FROM billing_refunds r JOIN billing_transactions p ON p.id=r.transaction_id WHERE p.billing_account_id=$1 UNION SELECT d.id FROM billing_disputes d JOIN billing_transactions p ON p.id=d.transaction_id WHERE p.billing_account_id=$1`,
        [account.id],
      )
    ).rows.map((row) => row.id);
    const legacyCommandsPresent = await hasLegacyBillingCommands(db);
    if (legacyCommandsPresent) {
      const commands = await db.query<{ id: string; state: string }>(
        'SELECT id,state FROM billing_commands WHERE billing_account_id=$1',
        [account.id],
      );
      if (commands.rows.some((row) => row.state === 'processing'))
        throw new BillingError('conflict');
      ids.push(...commands.rows.map((row) => row.id));
    }
    if (
      ids.length &&
      (await one(
        `SELECT id FROM billing_tasks WHERE target_id=ANY($1::uuid[]) AND state<>'complete'`,
        [ids],
        db,
      ))
    )
      throw new BillingError('conflict');
    await audit(db, snapshot('retained'), snapshot('purged'));
    await db.query('DELETE FROM billing_tasks WHERE target_id=ANY($1::uuid[])', [ids]);
    if (legacyCommandsPresent) {
      await db.query(
        `UPDATE billing_subscriptions SET scheduled_command_id=NULL,processing_command_id=NULL
        WHERE billing_account_id=$1`,
        [account.id],
      );
      await db.query('DELETE FROM billing_commands WHERE billing_account_id=$1', [account.id]);
    }
    await db.query(
      'DELETE FROM billing_store_ownership_transfers WHERE from_account_id=$1 OR to_account_id=$1',
      [account.id],
    );
    await db.query('UPDATE billing_orders SET subscription_id=NULL WHERE billing_account_id=$1', [
      account.id,
    ]);
    await db.query(
      'DELETE FROM billing_adjustments WHERE grant_id IN (SELECT id FROM billing_grants WHERE billing_account_id=$1)',
      [account.id],
    );
    await db.query(
      'DELETE FROM billing_tax_entries WHERE transaction_id IN (SELECT id FROM billing_transactions WHERE billing_account_id=$1)',
      [account.id],
    );
    for (const table of ['billing_refunds', 'billing_disputes'])
      await db.query(
        `DELETE FROM ${table} WHERE transaction_id IN (SELECT id FROM billing_transactions WHERE billing_account_id=$1)`,
        [account.id],
      );
    for (const table of [
      'billing_store_orders',
      'billing_grants',
      'billing_store_transactions',
      'billing_store_subscriptions',
      'billing_transactions',
      'billing_subscriptions',
    ])
      await db.query(`DELETE FROM ${table} WHERE billing_account_id=$1`, [account.id]);
    await db.query(
      'DELETE FROM billing_checkout_attempts WHERE order_id IN (SELECT id FROM billing_orders WHERE billing_account_id=$1)',
      [account.id],
    );
    await db.query('DELETE FROM billing_orders WHERE billing_account_id=$1', [account.id]);
    await db.query('DELETE FROM billing_accounts WHERE id=$1', [account.id]);
    return { state: 'purged' };
  });
}
