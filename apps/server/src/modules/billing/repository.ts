import {
  storeEnvironmentForUser,
  storePurchaseBlocking,
  storeSubscriptionViews,
} from './store-repository.js';
import { storeBillingConfig } from './store-runtime.js';
import { randomUUID, createHash } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import type {
  BillingOrderView,
  BillingChangeView,
  GetBillingAccountResponse,
  CreateBillingOrderBody,
} from '@pressay/contracts';
import { ingestVerifiedBillingEvent } from '@deepflywheel/billing';
import { getPool, withTransaction, type DbClient } from '../../platform/db/database.js';
import { readPaidEntitlement } from '../../data-access/paid-entitlement.repository.js';
import {
  BillingError,
  OFFERS,
  acceptanceValid,
  offerById,
  currentOfferById,
  integer,
  iso,
  digest,
  terminalSubscription,
  type AccountRow,
  type OrderRow,
  type AttemptRow,
  type SubscriptionRow,
  type CommandRow,
  type BillingCommandRequest,
  type TaskRow,
} from './model.js';
import { logServerEvent } from '../../platform/logger.js';
import { billingConfig } from './runtime.js';
import type {
  CatalogBinding,
  ProviderCheckout,
  ProviderEvent,
  ProviderSubscription,
} from './provider.js';
export async function one<T extends QueryResultRow>(
  sql: string,
  values: unknown[] = [],
  db: DbClient = getPool(),
): Promise<T | null> {
  return (await db.query<T>(sql, values)).rows[0] ?? null;
}
export async function accountForUser(
  userId: string,
  db: DbClient = getPool(),
  lock = false,
): Promise<AccountRow | null> {
  return one<AccountRow>(
    `SELECT * FROM billing_accounts WHERE user_id=$1 AND realm=$2 AND environment=$3 AND (provider_account_id=$4 OR provider_account_id IS NULL)${lock ? ' FOR UPDATE' : ''}`,
    [
      userId,
      billingConfig().realm,
      await storeEnvironmentForUser(userId, db),
      billingConfig().accountId,
    ],
    db,
  );
}
export async function accountById(
  id: string,
  db: DbClient = getPool(),
  lock = false,
): Promise<AccountRow> {
  const row = await one<AccountRow>(
    `SELECT * FROM billing_accounts WHERE id=$1${lock ? ' FOR UPDATE' : ''}`,
    [id],
    db,
  );
  if (!row) throw new BillingError('not_found');
  const config = billingConfig();
  if (
    config.realm !== 'global' ||
    row.realm !== config.realm ||
    (row.environment !== config.environment &&
      !(
        row.environment === 'sandbox' &&
        config.environment === 'live' &&
        row.provider_account_id === null &&
        storeBillingConfig().reviewSandboxEnabled
      )) ||
    (row.provider_account_id !== null && row.provider_account_id !== config.accountId)
  )
    throw new BillingError('upstream_unavailable');
  return row;
}
export async function ensureAccount(userId: string, db: DbClient): Promise<AccountRow> {
  const config = billingConfig();
  if (config.realm !== 'global' || !config.accountId)
    throw new BillingError('upstream_unavailable');
  if (!(await one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId], db)))
    throw new BillingError('not_found');
  await db.query(
    `INSERT INTO billing_accounts (id,user_id,realm,provider,environment,provider_account_id,created_at,updated_at) VALUES ($1,$2,'global','stripe',$3,$4,now(),now()) ON CONFLICT (user_id) DO NOTHING`,
    [randomUUID(), userId, config.environment, config.accountId],
  );
  const row = await accountForUser(userId, db, true);
  if (!row) throw new BillingError('not_found');
  if (row.provider_account_id === null && row.environment === config.environment) {
    await db.query(
      'UPDATE billing_accounts SET provider_account_id=$2,updated_at=now() WHERE id=$1',
      [row.id, config.accountId],
    );
    row.provider_account_id = config.accountId;
  }
  if (row.environment !== config.environment) throw new BillingError('forbidden');
  return row;
}
export const TASK_CONFLICT = `ON CONFLICT (business_key) DO UPDATE SET
    state=CASE WHEN billing_tasks.state='complete' THEN 'pending' ELSE billing_tasks.state END,
    next_attempt_at=CASE WHEN billing_tasks.state='complete' THEN now() ELSE billing_tasks.next_attempt_at END,
    updated_at=now()`;
export async function enqueue(
  kind: TaskRow['kind'],
  id: string | null,
  db: DbClient = getPool(),
  customKey?: string,
): Promise<void> {
  const config = billingConfig();
  const key = `${config.environment}:${config.accountId}:${customKey ?? `${kind}:${id}`}`;
  await db.query(
    `INSERT INTO billing_tasks (id,kind,target_id,business_key,state,next_attempt_at,created_at,updated_at) VALUES ($1,$2,$3,$4,'pending',now(),now(),now()) ${TASK_CONFLICT}`,
    [randomUUID(), kind, id, key],
  );
}
export async function findOrder(
  id: string,
  userId?: string,
  db: DbClient = getPool(),
): Promise<OrderRow> {
  const row = await one<OrderRow>(
    `SELECT o.* FROM billing_orders o JOIN billing_accounts a ON a.id=o.billing_account_id WHERE o.id=$1 AND a.realm=$3 AND a.environment=$4 AND a.provider_account_id=$5 AND ($2::uuid IS NULL OR a.user_id=$2)`,
    [
      id,
      userId ?? null,
      billingConfig().realm,
      billingConfig().environment,
      billingConfig().accountId,
    ],
    db,
  );
  if (!row) throw new BillingError('not_found');
  return row;
}
export async function attemptForOrder(
  id: string,
  db: DbClient = getPool(),
): Promise<AttemptRow | null> {
  return one<AttemptRow>(
    'SELECT * FROM billing_checkout_attempts WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1',
    [id],
    db,
  );
}
export async function orderView(id: string, userId?: string): Promise<BillingOrderView> {
  const order = await findOrder(id, userId);
  const attempt = await attemptForOrder(id);
  const payment = await one<{ refunded_amount_minor: string }>(
    'SELECT refunded_amount_minor FROM billing_transactions WHERE order_id=$1',
    [id],
  );
  const open =
    attempt?.status === 'open' && attempt.expires_at > new Date() && order.status === 'pending';
  return {
    id: order.id,
    offer: {
      ...offerById(order.offer_id),
      amountMinor: integer(order.amount_minor),
    },
    status: order.status,
    checkoutState: attempt?.status ?? null,
    checkoutUrl: open ? attempt.checkout_url : null,
    checkoutExpiresAt: attempt ? iso(attempt.expires_at) : null,
    paidAt: iso(order.paid_at),
    serviceStartsAt: iso(order.service_starts_at),
    serviceEndsAt: iso(order.service_ends_at),
    refundedAmountMinor: payment ? integer(payment.refunded_amount_minor) : 0,
    createdAt: iso(order.created_at)!,
  };
}
export async function recoverOrder(
  userId: string,
  body: CreateBillingOrderBody,
): Promise<OrderRow | null> {
  const row = await one<OrderRow>(
    'SELECT o.* FROM billing_orders o JOIN billing_accounts a ON a.id=o.billing_account_id WHERE a.user_id=$1 AND o.request_id=$2 AND a.realm=$3 AND a.environment=$4 AND a.provider_account_id=$5',
    [
      userId,
      body.requestId,
      billingConfig().realm,
      billingConfig().environment,
      billingConfig().accountId,
    ],
  );
  if (row && row.request_digest !== digest(body)) throw new BillingError('conflict');
  return row;
}
/** Explicit reselection shares the order worker's lease; no provider call holds a DB transaction. */
export async function claimPendingOrder(
  userId: string,
  body: CreateBillingOrderBody,
): Promise<{ order: OrderRow; task: TaskRow } | null> {
  return withTransaction(async (db) => {
    const account = await accountForUser(userId, db, true);
    if (!account) return null;
    const replay = await one<OrderRow>(
      'SELECT * FROM billing_orders WHERE billing_account_id=$1 AND request_id=$2',
      [account.id, body.requestId],
      db,
    );
    if (replay) {
      if (replay.request_digest !== digest(body)) throw new BillingError('conflict');
      return null;
    }
    if (account.deleting) throw new BillingError('forbidden');
    const order = await one<OrderRow>(
      "SELECT * FROM billing_orders WHERE billing_account_id=$1 AND kind='initial' AND status='pending'",
      [account.id],
      db,
    );
    if (!order) return null;
    await enqueue('order', order.id, db);
    const task = await one<TaskRow>(
      `UPDATE billing_tasks SET state='running',lease_token=$2,lease_expires_at=now()+interval '5 minutes',attempts=attempts+1,updated_at=now()
       WHERE business_key=$1 AND (state<>'running' OR lease_expires_at<=now()) RETURNING *`,
      [`${account.environment}:${account.provider_account_id}:order:${order.id}`, randomUUID()],
      db,
    );
    if (!task) throw new BillingError('upstream_unavailable');
    return { order, task };
  });
}
export async function expireUnpaidOrder(id: string, task: TaskRow): Promise<void> {
  await withTransaction(async (db) => {
    const order = await findOrder(id, undefined, db);
    await accountById(order.billing_account_id, db, true);
    await assertLease(task, db);
    const result = await db.query(
      `UPDATE billing_orders SET status='expired',updated_at=now() WHERE id=$1 AND status='pending'
       AND subscription_id IS NULL AND NOT EXISTS (SELECT 1 FROM billing_transactions WHERE order_id=$1)
       AND EXISTS (SELECT 1 FROM billing_checkout_attempts WHERE order_id=$1 AND status='expired')`,
      [id],
    );
    if (!result.rowCount) throw new BillingError('conflict');
  });
}
export async function prepareOrder(
  userId: string,
  body: CreateBillingOrderBody,
  binding: CatalogBinding,
): Promise<OrderRow> {
  const offer = currentOfferById(body.offerId);
  acceptanceValid(body.acceptance);
  return withTransaction(async (db) => {
    const account = await ensureAccount(userId, db);
    const previous = await one<OrderRow>(
      'SELECT * FROM billing_orders WHERE billing_account_id=$1 AND request_id=$2',
      [account.id, body.requestId],
      db,
    );
    if (previous) {
      if (previous.request_digest !== digest(body)) throw new BillingError('conflict');
      return previous;
    }
    if (account.deleting) throw new BillingError('forbidden');
    const blocking = await one(
      "SELECT id FROM billing_subscriptions WHERE billing_account_id=$1 AND status NOT IN ('cancelled','incomplete_expired') UNION ALL SELECT id FROM billing_orders WHERE billing_account_id=$1 AND kind='initial' AND status='pending'",
      [account.id],
      db,
    );
    if (
      blocking ||
      (await storePurchaseBlocking(account.id, db)) ||
      (await readPaidEntitlement(userId, new Date(), db)).active
    )
      throw new BillingError('conflict');
    const id = randomUUID();
    const attemptId = randomUUID();
    const now = new Date();
    const expires = new Date(now.getTime() + 24 * 3600_000);
    await db.query(
      `INSERT INTO billing_orders (id,billing_account_id,provider,environment,provider_account_id,request_id,request_digest,kind,product_id,offer_id,plan,interval,interval_count,amount_minor,currency,purchase_mode,provider_product_id,provider_price_id,seller_entity,tax_category,provider_tax_code,tax_registration,terms_version,refund_policy_version,acceptance_locale,accepted_at,status,expires_at,created_at,updated_at) VALUES ($1,$2,'stripe',$3,$4,$5,$6,'initial','pressay_pro',$7,'pro',$8,1,$9,'USD','subscription',$10,$11,'deepflywheel_hk','ai_service_with_downloadable_component',$12,'unknown',$13,$14,$15,$16,'pending',$17,$16,$16)`,
      [
        id,
        account.id,
        account.environment,
        account.provider_account_id,
        body.requestId,
        digest(body),
        offer.id,
        offer.interval,
        offer.amountMinor,
        binding.productId,
        binding.priceId,
        binding.taxCode,
        body.acceptance.termsVersion,
        body.acceptance.refundPolicyVersion,
        body.acceptance.locale,
        now,
        expires,
      ],
    );
    await db.query(
      `INSERT INTO billing_checkout_attempts (id,environment,provider_account_id,order_id,status,provider_idempotency_key,expires_at,created_at,updated_at) VALUES ($1,$2,$3,$4,'preparing',$5,$6,$7,$7)`,
      [
        attemptId,
        account.environment,
        account.provider_account_id,
        id,
        `pressay:${account.environment}:${account.id}:${attemptId}:checkout`,
        expires,
        now,
      ],
    );
    await enqueue('order', id, db);
    return findOrder(id, undefined, db);
  });
}
export async function saveCustomer(
  accountId: string,
  customerId: string,
  task?: TaskRow,
): Promise<void> {
  await withTransaction(async (db) => {
    const account = await accountById(accountId, db, true);
    if (task) await assertLease(task, db);
    if (account.provider_customer_id && account.provider_customer_id !== customerId)
      throw new BillingError('conflict');
    await db.query(
      'UPDATE billing_accounts SET provider_customer_id=$2,updated_at=now() WHERE id=$1',
      [accountId, customerId],
    );
    await db.query(
      'UPDATE billing_checkout_attempts SET provider_customer_id=$2,updated_at=now() WHERE order_id IN (SELECT id FROM billing_orders WHERE billing_account_id=$1) AND provider_customer_id IS NULL',
      [accountId, customerId],
    );
  });
}
export async function saveCheckout(
  order: OrderRow,
  attempt: AttemptRow,
  checkout: ProviderCheckout,
  task?: TaskRow,
): Promise<void> {
  await withTransaction(async (db) => {
    const account = await accountById(order.billing_account_id, db, true);
    if (task) await assertLease(task, db);
    if (
      (account.deleting && checkout.status === 'open') ||
      checkout.accountId !== account.id ||
      checkout.orderId !== order.id ||
      checkout.customerId !== account.provider_customer_id ||
      checkout.expiresAt > attempt.expires_at
    )
      throw new BillingError('upstream_unavailable');
    const saved = await db.query(
      `UPDATE billing_checkout_attempts SET status=$2,provider_checkout_id=$3,provider_customer_id=$4,checkout_url=$5,expires_at=$6,updated_at=now() WHERE id=$1 AND (provider_checkout_id IS NULL OR provider_checkout_id=$3)`,
      [
        attempt.id,
        checkout.status === 'complete' ? 'completed' : checkout.status,
        checkout.id,
        checkout.customerId,
        checkout.status === 'open' ? checkout.url : null,
        checkout.expiresAt,
      ],
    );
    if (!saved.rowCount) throw new BillingError('conflict');
    if (account.deleting && checkout.status === 'expired' && !checkout.subscriptionId)
      await db.query(
        `UPDATE billing_orders SET status='expired',updated_at=now()
         WHERE id=$1 AND status='pending' AND subscription_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM billing_transactions WHERE order_id=$1)`,
        [order.id],
      );
  });
}
// After the shrink version removes the old tables, the unknown Price is still processed according to the original conflicting path.
export async function hasLegacyBillingCommands(db: DbClient): Promise<boolean> {
  const result = await db.query<{ present: boolean }>(
    "SELECT to_regclass('public.billing_commands') IS NOT NULL AS present",
  );
  return result.rows[0]!.present;
}

export async function confirmedIntervalChange(accountId: string, priceId: string, db: DbClient) {
  if (!(await hasLegacyBillingCommands(db))) return null;
  return one<
    Pick<
      OrderRow,
      'terms_version' | 'refund_policy_version' | 'acceptance_locale' | 'accepted_at'
    > & {
      target_offer_id: string;
    }
  >(
    `SELECT target_offer_id,terms_version,refund_policy_version,acceptance_locale,accepted_at
       FROM billing_commands WHERE billing_account_id=$1 AND target_provider_price_id=$2
         AND state='confirmed' AND action='switch_interval' ORDER BY created_at DESC LIMIT 1`,
    [accountId, priceId],
    db,
  );
}

export async function saveSubscription(
  value: ProviderSubscription,
  expectedRevision?: number,
  db?: DbClient,
  task?: TaskRow,
): Promise<SubscriptionRow> {
  const run = async (client: DbClient): Promise<SubscriptionRow> => {
    const account = await accountById(value.accountId, client, true);
    if (task) await assertLease(task, client);
    const order = await findOrder(value.initialOrderId, undefined, client);
    if (
      account.provider_customer_id !== value.customerId ||
      order.billing_account_id !== account.id
    )
      throw new BillingError('upstream_unavailable');
    const existing = await one<SubscriptionRow>(
      'SELECT * FROM billing_subscriptions WHERE provider_subscription_id=$1 AND billing_account_id=$2 FOR UPDATE',
      [value.id, account.id],
      client,
    );
    if (
      existing &&
      expectedRevision !== undefined &&
      integer(existing.revision) !== expectedRevision
    )
      throw new BillingError('conflict');
    const currentOffer =
      value.priceId === order.provider_price_id
        ? order.offer_id
        : (await confirmedIntervalChange(account.id, value.priceId, client))?.target_offer_id;
    if (!currentOffer) throw new BillingError('upstream_unavailable');
    const id = existing?.id ?? randomUUID();
    if (!existing)
      await client.query(
        `INSERT INTO billing_subscriptions (id,billing_account_id,provider,environment,provider_account_id,initial_order_id,provider_subscription_id,provider_item_id,provider_schedule_id,offer_id,provider_price_id,status,period_starts_at,period_ends_at,cancel_at_period_end,observed_at,created_at,updated_at) VALUES ($1,$2,'stripe',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now(),now(),now())`,
        [
          id,
          account.id,
          account.environment,
          account.provider_account_id,
          order.id,
          value.id,
          value.itemId,
          value.scheduleId,
          currentOffer,
          value.priceId,
          value.status,
          value.periodStart,
          value.periodEnd,
          value.cancelAtPeriodEnd,
        ],
      );
    else
      await client.query(
        `UPDATE billing_subscriptions SET provider_schedule_id=$2,offer_id=$3,provider_price_id=$4,status=$5,period_starts_at=$6,period_ends_at=$7,cancel_at_period_end=$8,revision=revision + CASE WHEN (provider_schedule_id,provider_price_id,status,period_starts_at,period_ends_at,cancel_at_period_end) IS DISTINCT FROM ($2,$4,$5,$6,$7,$8) THEN 1 ELSE 0 END,observed_at=now(),updated_at=now() WHERE id=$1`,
        [
          id,
          value.scheduleId,
          currentOffer,
          value.priceId,
          value.status,
          value.periodStart,
          value.periodEnd,
          value.cancelAtPeriodEnd,
        ],
      );
    if (
      existing?.scheduled_command_id &&
      existing.period_ends_at?.getTime() !== value.periodEnd.getTime()
    ) {
      await client.query('UPDATE billing_subscriptions SET scheduled_command_id=NULL WHERE id=$1', [
        id,
      ]);
    }
    await client.query(
      'UPDATE billing_orders SET subscription_id=$2,updated_at=now() WHERE id=$1',
      [order.id, id],
    );
    if (storeBillingConfig().projectId && storeBillingConfig().stripePublicKey)
      await enqueue('stripe_export', id, client);
    return (await one<SubscriptionRow>(
      'SELECT * FROM billing_subscriptions WHERE id=$1',
      [id],
      client,
    ))!;
  };
  return db ? run(db) : withTransaction(run);
}
export async function commandView(id: string, userId?: string): Promise<BillingChangeView> {
  const row = await one<CommandRow>(
    `SELECT c.* FROM billing_commands c JOIN billing_accounts a ON a.id=c.billing_account_id WHERE c.id=$1 AND ($2::uuid IS NULL OR a.user_id=$2) AND a.realm=$3 AND a.environment=$4 AND a.provider_account_id=$5`,
    [
      id,
      userId ?? null,
      billingConfig().realm,
      billingConfig().environment,
      billingConfig().accountId,
    ],
  );
  if (!row || row.action === 'delete_account' || !row.subscription_id)
    throw new BillingError('not_found');
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    action: row.action,
    state: row.state,
    targetOffer: row.target_offer_id ? offerById(row.target_offer_id) : null,
    effectiveAt: iso(row.effective_at),
    failureCode: row.failure_code,
    createdAt: iso(row.created_at)!,
  };
}
export async function createCommand(
  userId: string,
  body: BillingCommandRequest,
  binding?: CatalogBinding,
): Promise<CommandRow> {
  return withTransaction(async (db) => {
    const account = await accountForUser(userId, db, true);
    if (!account) throw new BillingError('not_found');
    const prior = await one<CommandRow>(
      'SELECT * FROM billing_commands WHERE billing_account_id=$1 AND request_id=$2',
      [account.id, body.requestId],
      db,
    );
    if (prior) {
      if (prior.request_digest !== digest(body)) throw new BillingError('conflict');
      return prior;
    }
    if (account.deleting) throw new BillingError('forbidden');
    const sub = await one<SubscriptionRow>(
      'SELECT * FROM billing_subscriptions WHERE id=$1 AND billing_account_id=$2 FOR UPDATE',
      [body.subscriptionId, account.id],
      db,
    );
    if (!sub) throw new BillingError('not_found');
    if (
      integer(sub.revision) !== body.expectedRevision ||
      sub.processing_command_id ||
      terminalSubscription(sub.status) ||
      !sub.period_ends_at ||
      sub.period_ends_at <= new Date()
    )
      throw new BillingError('conflict');
    if (body.action === 'switch_interval') {
      const target = currentOfferById(body.offerId);
      acceptanceValid(body.acceptance);
      if (
        !binding ||
        sub.status !== 'active' ||
        sub.cancel_at_period_end ||
        sub.scheduled_command_id ||
        target.interval === offerById(sub.offer_id).interval
      )
        throw new BillingError('conflict');
    }
    if (
      (body.action === 'clear_scheduled_change' && !sub.scheduled_command_id) ||
      (body.action === 'resume' && !sub.cancel_at_period_end)
    )
      throw new BillingError('conflict');
    const id = randomUUID();
    await db.query(
      `INSERT INTO billing_commands (id,billing_account_id,subscription_id,request_id,request_digest,action,expected_revision,target_offer_id,target_provider_price_id,effective_at,terms_version,refund_policy_version,acceptance_locale,accepted_at,state,provider_idempotency_key,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'processing',$15,now(),now())`,
      [
        id,
        account.id,
        sub.id,
        body.requestId,
        digest(body),
        body.action,
        body.expectedRevision,
        body.action === 'switch_interval' ? body.offerId : null,
        binding?.priceId ?? null,
        sub.period_ends_at,
        body.action === 'switch_interval' ? body.acceptance.termsVersion : null,
        body.action === 'switch_interval' ? body.acceptance.refundPolicyVersion : null,
        body.action === 'switch_interval' ? body.acceptance.locale : null,
        body.action === 'switch_interval' ? new Date() : null,
        `pressay:${account.environment}:${account.id}:command:${id}`,
      ],
    );
    await db.query(
      'UPDATE billing_subscriptions SET processing_command_id=$2,revision=revision+1,updated_at=now() WHERE id=$1',
      [sub.id, id],
    );
    await enqueue('command', id, db);
    return (await one<CommandRow>('SELECT * FROM billing_commands WHERE id=$1', [id], db))!;
  });
}
export async function accountView(
  userId: string,
  source: 'free' | 'pro',
): Promise<GetBillingAccountResponse> {
  const config = billingConfig();
  const account = await accountForUser(userId);
  const paid = await readPaidEntitlement(userId);
  const sub = account
    ? await one<SubscriptionRow>(
        'SELECT * FROM billing_subscriptions WHERE billing_account_id=$1 ORDER BY created_at DESC LIMIT 1',
        [account.id],
      )
    : null;
  const pending = account
    ? await one<{ id: string }>(
        "SELECT id FROM billing_orders WHERE billing_account_id=$1 AND status='pending' AND kind='initial'",
        [account.id],
      )
    : null;
  const enabled =
    config.enabled &&
    config.realm === 'global' &&
    (!account || account.environment === config.environment);
  const storeSubscriptions = account ? await storeSubscriptionViews(account.id) : [];
  const storeBlocking = account ? await storePurchaseBlocking(account.id) : false;
  const activeSources =
    storeSubscriptions.filter((s) => s.status !== 'ended').length +
    (sub && !terminalSubscription(sub.status) ? 1 : 0);
  const actions: GetBillingAccountResponse['actions'] = [];
  if (account?.provider_customer_id) actions.push('open_portal');
  const scheduled = sub?.scheduled_command_id ? await commandView(sub.scheduled_command_id) : null;
  return {
    entitlement: { source, paidThrough: paid.paidThrough },
    subscription: sub
      ? {
          id: sub.id,
          revision: integer(sub.revision),
          offer: offerById(sub.offer_id),
          state: terminalSubscription(sub.status)
            ? 'ended'
            : sub.processing_command_id || ['incomplete', 'trialing', 'paused'].includes(sub.status)
              ? 'processing'
              : ['past_due', 'unpaid'].includes(sub.status)
                ? 'payment_due'
                : 'active',
          periodStartsAt: iso(sub.period_starts_at),
          periodEndsAt: iso(sub.period_ends_at),
          renews:
            sub.status === 'active' && !sub.cancel_at_period_end && !sub.processing_command_id,
          scheduledChange:
            scheduled?.targetOffer && scheduled.effectiveAt
              ? {
                  id: scheduled.id,
                  offer: scheduled.targetOffer,
                  effectiveAt: scheduled.effectiveAt,
                }
              : null,
          processingChangeId: sub.processing_command_id ?? null,
        }
      : null,
    storeSubscriptions,
    hasPurchaseConflict: activeSources > 1,
    pendingOrderId: pending?.id ?? null,
    purchasableOfferIds:
      enabled &&
      !storeBlocking &&
      !account?.deleting &&
      !paid.active &&
      (!sub || terminalSubscription(sub.status))
        ? OFFERS.map((offer) => offer.id)
        : [],
    switchableOfferIds: [],
    actions,
    availability:
      config.realm !== 'global' ? 'unsupported_realm' : enabled ? 'available' : 'disabled',
  };
}
export async function readBillingMetrics(): Promise<{
  monthlyProUsersTotal: number;
  yearlyProUsersTotal: number;
}> {
  if (billingConfig().realm !== 'global')
    return { monthlyProUsersTotal: 0, yearlyProUsersTotal: 0 };
  const row = await one<{
    monthly_pro_users_total: string;
    yearly_pro_users_total: string;
  }>('SELECT * FROM billing_metrics WHERE environment=$1', [billingConfig().environment]);
  return {
    monthlyProUsersTotal: row ? integer(row.monthly_pro_users_total) : 0,
    yearlyProUsersTotal: row ? integer(row.yearly_pro_users_total) : 0,
  };
}
export async function ingestEvent(event: ProviderEvent, raw: Buffer): Promise<void> {
  await ingestVerifiedBillingEvent({
    envelope: { event, hash: createHash('sha256').update(raw).digest('hex') },
    inbox: {
      ingest: async ({ event: value, hash }) =>
        withTransaction(async (db) => {
          const config = billingConfig();
          const id = randomUUID();
          const inserted = await db.query(
            `INSERT INTO billing_events (id,provider,environment,provider_account_id,provider_event_id,payload_digest,event_type,object_type,object_id,provider_created_at,status,received_at) VALUES ($1,'stripe',$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) ON CONFLICT (environment,provider_account_id,provider_event_id) DO NOTHING RETURNING id`,
            [
              id,
              config.environment,
              config.accountId,
              value.id,
              hash,
              value.type,
              value.objectType,
              value.objectId,
              value.createdAt,
              value.objectType === 'unknown' ? 'ignored' : 'accepted',
            ],
          );
          const current = await one<{ id: string; payload_digest: string }>(
            'SELECT id,payload_digest FROM billing_events WHERE environment=$1 AND provider_account_id=$2 AND provider_event_id=$3',
            [config.environment, config.accountId, value.id],
            db,
          );
          if (!current || current.payload_digest !== hash) return 'payload_conflict' as const;
          if (value.objectType !== 'unknown') await enqueue('event', current.id, db);
          return inserted.rowCount ? ('accepted' as const) : ('duplicate' as const);
        }),
    },
  });
}
export async function claimTasks(
  limit: number,
  leaseToken: string,
  now: Date,
  leaseExpiresAt: Date,
): Promise<readonly TaskRow[]> {
  // The old worker during the compatibility period uses a command ID; the new version retrieves the financial account ID from the same task's business key.
  return withTransaction(
    async (db) =>
      (
        await db.query<TaskRow>(
          `WITH candidates AS (SELECT id FROM billing_tasks WHERE (left(business_key,length($5))=$5 OR left(business_key,length($6))=$6) AND ((state='pending' AND next_attempt_at<=$1) OR (state='running' AND lease_expires_at<=$1)) ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT $2),
           claimed AS (UPDATE billing_tasks SET state='running',lease_token=$3,lease_expires_at=$4,
             rerun_requested=false,attempts=attempts+1,updated_at=$1 WHERE id IN (SELECT id FROM candidates) RETURNING *)
           SELECT id, CASE WHEN kind='command' AND split_part(business_key, ':', 3)='delete_account' THEN 'delete_account' ELSE kind END AS kind,
             CASE WHEN kind='command' AND split_part(business_key, ':', 3)='delete_account' THEN split_part(business_key, ':', 4)::uuid ELSE target_id END AS target_id,
             business_key, lease_token, lease_expires_at, attempts, scan_cursor FROM claimed`,
          [
            now,
            limit,
            leaseToken,
            leaseExpiresAt,
            `${billingConfig().environment}:${billingConfig().accountId}:`,
            `store:${storeBillingConfig().projectId}:`,
          ],
        )
      ).rows,
  );
}
export async function finishTask(
  task: TaskRow,
  retry: boolean,
  error: string | null = null,
): Promise<void> {
  const attention = retry && error !== null && task.attempts >= 8;
  const result = await getPool().query(
    `UPDATE billing_tasks SET
      state=CASE WHEN $3::text='complete' AND rerun_requested THEN 'pending' ELSE $3 END,
      next_attempt_at=CASE WHEN $3::text='complete' AND rerun_requested THEN now() ELSE $4 END,
      rerun_requested=false,attempts=CASE WHEN $5::text IS NULL THEN 0 ELSE attempts END,
      lease_token=NULL,lease_expires_at=NULL,last_error=$5,updated_at=now()
      WHERE id=$1 AND lease_token=$2 AND lease_expires_at>now()`,
    [
      task.id,
      task.lease_token,
      attention ? 'attention' : retry ? 'pending' : 'complete',
      new Date(
        Date.now() +
          (error === null ? 30000 : Math.min(3600_000, 1000 * 2 ** Math.min(task.attempts, 12))),
      ),
      error,
    ],
  );
  if (attention && result.rowCount)
    logServerEvent('error', {
      eventName: 'billing.task.attention',
      entityType: 'billing_task',
      entityId: task.id,
      attrs: { kind: task.kind, reason: error ?? 'provider_unavailable' },
      retryable: false,
    });
}
export async function assertLease(task: TaskRow, db: DbClient): Promise<void> {
  const row = await one(
    "SELECT id FROM billing_tasks WHERE id=$1 AND state='running' AND lease_token=$2 AND lease_expires_at>now() FOR UPDATE",
    [task.id, task.lease_token],
    db,
  );
  if (!row) throw new BillingError('conflict');
}
export async function hasBillingDeletionIntent(
  userId: string,
  db: DbClient = getPool(),
): Promise<boolean> {
  const account = await accountForUser(userId, db);
  return account?.deletion_accepted_at != null;
}

export async function recordBillingDeletionIntent(
  userId: string,
  verifiedChallengeToken: string,
  db: DbClient,
): Promise<void> {
  if (!verifiedChallengeToken) throw new BillingError('forbidden');
  const account = (await accountForUser(userId, db, true)) ?? (await ensureAccount(userId, db));
  if (account.deletion_accepted_at) return;
  await db.query(
    'UPDATE billing_accounts SET deleting=true, deletion_accepted_at=now(), updated_at=now() WHERE id=$1',
    [account.id],
  );
  // In the rollback window, the old service restores log-in and logout through command records. After shrinkage, only account timestamps are used for restoration.
  if (await hasLegacyBillingCommands(db)) {
    await db.query(
      `INSERT INTO billing_commands (id,billing_account_id,request_id,request_digest,action,accepted_at,
         verification_challenge_digest,state,provider_idempotency_key,created_at,updated_at)
       VALUES ($1,$2,$3,$4,'delete_account',now(),$5,'processing',$6,now(),now())`,
      [
        randomUUID(),
        account.id,
        randomUUID(),
        digest({ accountId: account.id, action: 'delete_account' }),
        createHash('sha256').update(verifiedChallengeToken).digest('hex'),
        `pressay:${account.environment}:${account.id}:delete`,
      ],
    );
  }
  await enqueue('delete_account', account.id, db);
}
