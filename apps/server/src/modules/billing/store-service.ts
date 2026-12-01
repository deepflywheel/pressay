import { billingConfig } from './runtime.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getPool, withTransaction, type DbClient } from '../../platform/db/database.js';
import { BillingError, type AccountRow, type TaskRow } from './model.js';
import { one, assertLease, enqueue, finishTask } from './repository.js';
import {
  storeAccountForTask,
  enqueueStoreAccount,
  type StorePurchaseRow,
} from './store-repository.js';
import { storeBillingConfig, storeProvider } from './store-runtime.js';
import {
  observeApplePlanChange,
  resolveApplePlanChanges,
  resolveGooglePlanChanges,
} from './store-plan-changes.js';
import {
  storeAppId,
  StoreAttentionError,
  type StoreSubscription,
  type StoreTransaction,
} from './store-model.js';
import {
  projectPaidEntitlement,
  type PaidGrantProjection,
} from '../../data-access/paid-entitlement.repository.js';

/** Grant row lock serial advancement adjustment level, after refund cancellation, additional adjustments are still applied upon further refund. */
async function reconcileGrantCutoff(
  grantId: string,
  transactionId: string,
  effective: number,
  reference: string,
  db: DbClient,
): Promise<void> {
  const grant = await one<{ starts_at: Date; ends_at: Date }>(
    'SELECT starts_at,ends_at FROM billing_grants WHERE id=$1 FOR UPDATE',
    [grantId],
    db,
  );
  if (!grant) throw new BillingError('upstream_unavailable');
  const adjustments = await db.query<{
    id: string;
    kind: string;
    effective_at: Date | null;
    reverses_id: string | null;
  }>('SELECT id,kind,effective_at,reverses_id FROM billing_adjustments WHERE grant_id=$1', [
    grantId,
  ]);
  const reversed = new Set(
    adjustments.rows.filter((a) => a.kind === 'restore').map((a) => a.reverses_id),
  );
  const active = adjustments.rows.filter(
    (a) => ['revoke', 'truncate'].includes(a.kind) && !reversed.has(a.id),
  );
  for (const adjustment of active) {
    if (adjustment.effective_at?.getTime() === effective) continue;
    await db.query(
      `INSERT INTO billing_adjustments(id,grant_id,store_transaction_id,kind,reverses_id,decision_reference,source_key,created_at) VALUES($1,$2,$3,'restore',$4,$5,$6,now())`,
      [
        randomUUID(),
        grantId,
        transactionId,
        adjustment.id,
        reference,
        `store:restore:${adjustment.id}`,
      ],
    );
  }
  if (
    effective < grant.ends_at.getTime() &&
    !active.some((a) => a.effective_at?.getTime() === effective)
  ) {
    await db.query(
      `INSERT INTO billing_adjustments(id,grant_id,store_transaction_id,kind,effective_at,decision_reference,source_key,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,now())`,
      [
        randomUUID(),
        grantId,
        transactionId,
        effective === grant.starts_at.getTime() ? 'revoke' : 'truncate',
        new Date(effective),
        reference,
        `store:cutoff:${grantId}:${effective}:${adjustments.rows.length}`,
      ],
    );
  }
}

async function hasActiveSubscriptionGrant(subscriptionId: string, db: DbClient): Promise<boolean> {
  const rows = await db.query<PaidGrantProjection>(
    `SELECT g.id AS grant_id,g.starts_at,g.ends_at,a.id AS adjustment_id,a.kind,a.effective_at,a.reverses_id FROM billing_store_transactions t JOIN billing_grants g ON g.store_transaction_id=t.id LEFT JOIN billing_adjustments a ON a.grant_id=g.id WHERE t.subscription_id=$1`,
    [subscriptionId],
  );
  return projectPaidEntitlement(rows.rows, new Date()).active;
}

async function grantTransaction(
  account: AccountRow,
  subscriptionId: string,
  sub: StoreSubscription,
  tx: StoreTransaction,
  db: DbClient,
  planChangeId?: string,
  replacementAccessExpiresAt?: Date,
): Promise<string | null> {
  const prior = await one<{
    id: string;
    billing_account_id: string;
    starts_at: Date;
    ends_at: Date;
    product_id: string;
    base_plan_id: string | null;
    interval: string;
    provider_transaction_id: string;
  }>(
    `SELECT * FROM billing_store_transactions WHERE store_app_id=$1 AND provider=$2 AND environment=$3 AND provider_transaction_id=$4`,
    [storeAppId(sub.store, storeBillingConfig()), sub.store, sub.environment, tx.id],
    db,
  );
  if (!tx.paid && !prior) return null;
  const id = prior?.id ?? randomUUID();
  if (prior) {
    const shortenedByRevocation =
      sub.store === 'google_play' &&
      ['expired', 'revoked'].includes(sub.state) &&
      sub.autoRenews === false &&
      tx.expiresAt < prior.ends_at &&
      (!sub.accessExpiresAt || sub.accessExpiresAt <= tx.expiresAt);
    if (
      prior.starts_at.getTime() !== tx.purchasedAt.getTime() ||
      (prior.ends_at.getTime() !== tx.expiresAt.getTime() && !shortenedByRevocation) ||
      prior.product_id !== tx.productId ||
      prior.base_plan_id !== tx.basePlanId ||
      prior.interval !== tx.interval
    )
      throw new BillingError('upstream_unavailable');
    // Recovery check for transferred transactions, without modifying the original financial attribution.
  } else {
    const transfer = await one<{ to_account_id: string; created_at: Date }>(
      'SELECT to_account_id,created_at FROM billing_store_ownership_transfers WHERE subscription_id=$1 ORDER BY subscription_revision DESC LIMIT 1',
      [subscriptionId],
      db,
    );
    const history = await one<{ purchased_at: Date }>(
      'SELECT purchased_at FROM billing_store_transactions WHERE subscription_id=$1 AND billing_account_id=$2 ORDER BY purchased_at LIMIT 1',
      [subscriptionId, account.id],
      db,
    );
    const establishedOwner = transfer
      ? transfer.to_account_id === account.id && transfer.created_at <= tx.purchasedAt
      : sub.originalAppUserId === account.revenuecat_app_user_id ||
        Boolean(history && history.purchased_at <= tx.purchasedAt) ||
        Boolean(planChangeId);
    if (!establishedOwner) {
      // The pending intent of the system payment page is continuously monitored before settlement; store password or parental approval may take longer than the 15-minute preparation period.
      const intent = await one<StorePurchaseRow>(
        `SELECT * FROM billing_store_orders WHERE billing_account_id=$1 AND product_id=$2 AND base_plan_id IS NOT DISTINCT FROM $3 AND accepted_at<=$4 AND (expires_at>=$4 OR attempt_id IS NOT NULL) AND provider=$5 AND environment=$6 AND project_id=$7 AND app_id=$8 AND (subscription_id IS NULL OR subscription_id=$9) AND state IN ('pending','attention') ORDER BY accepted_at DESC LIMIT 1`,
        [
          account.id,
          tx.productId,
          tx.basePlanId,
          tx.purchasedAt,
          sub.store,
          sub.environment,
          storeBillingConfig().projectId,
          sub.appId,
          subscriptionId,
        ],
        db,
      );
      if (!intent) throw new StoreAttentionError('ownership_conflict');
      if (intent.expires_at < tx.purchasedAt) {
        // An intention to exceed the preparation deadline only proves the first actual payment after acceptance, and cannot coexist with an unresolved intention of others.
        const first = sub.transactions.find((t) => t.paid && t.purchasedAt >= intent.accepted_at);
        const competing = await one(
          `SELECT id FROM billing_store_orders WHERE billing_account_id<>$1 AND product_id=$2 AND base_plan_id IS NOT DISTINCT FROM $3 AND accepted_at<=$4 AND (expires_at>=$4 OR attempt_id IS NOT NULL) AND provider=$5 AND environment=$6 AND project_id=$7 AND app_id=$8 AND state IN ('pending','attention') LIMIT 1`,
          [
            account.id,
            tx.productId,
            tx.basePlanId,
            tx.purchasedAt,
            sub.store,
            sub.environment,
            storeBillingConfig().projectId,
            sub.appId,
          ],
          db,
        );
        if (first?.id !== tx.id || competing) throw new StoreAttentionError('ownership_conflict');
      }
    }
    const seller = sub.store === 'apple' ? 'deepflywheel_beijing' : 'deepflywheel_hk';
    await db.query(
      `INSERT INTO billing_store_transactions(id,billing_account_id,provider,environment,project_id,app_id,store_app_id,subscription_id,provider_transaction_id,original_transaction_id,product_id,base_plan_id,interval,seller_entity,purchased_at,starts_at,ends_at,verification_reference,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17,now())`,
      [
        id,
        account.id,
        sub.store,
        sub.environment,
        storeBillingConfig().projectId,
        sub.appId,
        storeAppId(sub.store, storeBillingConfig()),
        subscriptionId,
        tx.id,
        sub.originalId,
        tx.productId,
        tx.basePlanId,
        tx.interval,
        seller,
        tx.purchasedAt,
        tx.expiresAt,
        `revenuecat:${sub.id}:${tx.id}${planChangeId ? `:plan-change:${planChangeId}` : ''}`,
      ],
    );
    await db.query(
      `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,last_error,next_attempt_at,created_at,updated_at) VALUES($1,'store_reconciliation',$2,$3,'attention','unknown_financials',now(),now(),now()) ON CONFLICT(business_key) DO NOTHING`,
      [randomUUID(), id, `store:${storeBillingConfig().projectId}:financials:${id}`],
    );
    await db.query(
      `INSERT INTO billing_grants(id,billing_account_id,store_transaction_id,basis,source_key,provider,seller_entity,plan,starts_at,ends_at,created_at) VALUES($1,$2,$3,'store_transaction',$4,$5,$6,'pro',$7,$8,now())`,
      [
        randomUUID(),
        account.id,
        id,
        `store:${storeAppId(sub.store, storeBillingConfig())}:${sub.store}:${sub.environment}:${tx.id}`,
        sub.store,
        seller,
        tx.purchasedAt,
        tx.expiresAt,
      ],
    );
    const column = tx.interval === 'month' ? 'monthly_pro_counted' : 'yearly_pro_counted';
    const counter = tx.interval === 'month' ? 'monthly_pro_users_total' : 'yearly_pro_users_total';
    const first = await db.query(
      `UPDATE billing_accounts SET ${column}=true,updated_at=now() WHERE id=$1 AND NOT ${column} RETURNING id`,
      [account.id],
    );
    if (first.rowCount)
      await db.query(
        `INSERT INTO billing_metrics(environment,${counter},updated_at) VALUES($1,1,now()) ON CONFLICT(environment) DO UPDATE SET ${counter}=billing_metrics.${counter}+1,updated_at=now()`,
        [account.environment],
      );
  }
  const grant = await one<{ id: string }>(
    "SELECT id FROM billing_grants WHERE store_transaction_id=$1 AND basis='store_transaction'",
    [id],
    db,
  );
  if (!grant) throw new BillingError('upstream_unavailable');
  const effective = tx.paid
    ? Math.max(
        tx.purchasedAt.getTime(),
        Math.min(tx.expiresAt.getTime(), tx.effectiveExpiresAt.getTime()),
      )
    : tx.purchasedAt.getTime();
  await reconcileGrantCutoff(grant.id, id, effective, `revenuecat:${sub.id}:${tx.id}`, db);
  // Store delays and verified replacements of the same goods will follow the originally paid transaction's limited access period.
  const extensionEnd =
    tx.paid && sub.store === 'google_play'
      ? (replacementAccessExpiresAt ??
        (['active', 'grace'].includes(sub.state) && sub.accessExpiresAt
          ? new Date(Math.min(tx.effectiveExpiresAt.getTime(), sub.accessExpiresAt.getTime()))
          : null))
      : null;
  if (extensionEnd && extensionEnd > tx.expiresAt) {
    const end = extensionEnd;
    await db.query(
      `INSERT INTO billing_grants(id,billing_account_id,store_transaction_id,basis,source_key,provider,seller_entity,plan,starts_at,ends_at,created_at) VALUES($1,$2,$3,'store_extension',$4,'google_play','deepflywheel_hk','pro',$5,$6,now()) ON CONFLICT(source_key) DO NOTHING`,
      [
        randomUUID(),
        prior?.billing_account_id ?? account.id,
        id,
        `store:extension:${id}:${end.getTime()}`,
        tx.expiresAt,
        end,
      ],
    );
  }
  const extensions = await db.query<{ id: string; starts_at: Date; ends_at: Date }>(
    "SELECT id,starts_at,ends_at FROM billing_grants WHERE store_transaction_id=$1 AND basis='store_extension'",
    [id],
  );
  for (const extension of extensions.rows) {
    const verifiedEnd = extensionEnd?.getTime() ?? tx.expiresAt.getTime();
    const cutoff = Math.max(
      extension.starts_at.getTime(),
      Math.min(extension.ends_at.getTime(), verifiedEnd),
    );
    await reconcileGrantCutoff(extension.id, id, cutoff, `revenuecat:${sub.id}:${tx.id}`, db);
  }
  return id;
}

async function hasDuplicateSubscriptions(accountId: string, db: DbClient): Promise<boolean> {
  const result = await db.query(
    `SELECT id FROM billing_store_subscriptions WHERE billing_account_id=$1 AND status NOT IN ('expired','revoked') UNION ALL SELECT id FROM billing_subscriptions WHERE billing_account_id=$1 AND status NOT IN ('cancelled','incomplete_expired') LIMIT 2`,
    [accountId],
  );
  return result.rows.length > 1;
}

async function fulfillStorePurchase(
  accountId: string,
  subscriptionId: string,
  sub: StoreSubscription,
  tx: StoreTransaction,
  transactionId: string,
  db: DbClient,
): Promise<void> {
  const transaction = await one<{ billing_account_id: string }>(
    'SELECT billing_account_id FROM billing_store_transactions WHERE id=$1',
    [transactionId],
    db,
  );
  const historicalOwner = transaction?.billing_account_id !== accountId;
  // A verified transfer can close a stranded intent without moving the old grant.
  if (
    historicalOwner &&
    (sub.state !== 'expired' ||
      sub.autoRenews !== false ||
      (sub.accessExpiresAt && sub.accessExpiresAt > new Date()) ||
      tx.expiresAt > new Date())
  )
    return;
  const matches = await db.query<{
    id: string;
    state: StorePurchaseRow['state'];
    transaction_id: string | null;
    attempt_live: boolean;
  }>(
    `SELECT id,state,transaction_id,attempt_expires_at>now() IS TRUE AS attempt_live FROM billing_store_orders
     WHERE billing_account_id=$1 AND provider=$2 AND environment=$3 AND project_id=$4 AND app_id=$5
       AND product_id=$6 AND base_plan_id IS NOT DISTINCT FROM $7
       AND (subscription_id IS NULL OR subscription_id=$8) AND accepted_at<=$9
       AND (NOT $10::boolean OR (state IN ('pending','attention') AND expires_at>=$9))
     ORDER BY accepted_at DESC FOR UPDATE`,
    [
      accountId,
      sub.store,
      sub.environment,
      storeBillingConfig().projectId,
      sub.appId,
      tx.productId,
      tx.basePlanId,
      subscriptionId,
      tx.purchasedAt,
      historicalOwner,
    ],
  );
  const [latest, ...earlier] = matches.rows;
  if (
    !latest ||
    latest.state === 'fulfilled' ||
    matches.rows.some((order) => order.transaction_id === transactionId)
  )
    return;
  // The intention to keep the payment page in the lease period is protected by this payment; the transferred history can only be closed if no one continues the intention.
  if (historicalOwner && matches.rows.some((order) => order.attempt_live)) return;
  // Retry after refusal only completes the current intent. Retry transactions with the unique intent after delay, as multiple unresolved intents cannot be assigned based on chronological order.
  if (
    earlier.length &&
    (historicalOwner ||
      latest.state === 'expired' ||
      earlier.some((order) => order.state !== 'expired' && order.state !== 'fulfilled'))
  )
    return;
  await db.query(
    `UPDATE billing_store_orders SET state='fulfilled',transaction_id=$2,updated_at=now() WHERE id=$1`,
    [latest.id, transactionId],
  );
}
export async function processStoreAccount(accountId: string, task: TaskRow): Promise<boolean> {
  const account = await one<AccountRow & { created_at: Date }>(
    'SELECT * FROM billing_accounts WHERE id=$1 AND revenuecat_project_id=$2',
    [accountId, storeBillingConfig().projectId],
  );
  if (!account?.revenuecat_app_user_id) return true;
  // Fixed the actual visible notifications for this round; received_at may be earlier than the transaction submission, and cannot be truncated based on time alone.
  const events = await getPool().query<{ id: string }>(
    `SELECT id FROM billing_events WHERE provider='revenuecat' AND provider_account_id=$1 AND status='accepted' AND $2=ANY(related_app_user_ids)`,
    [storeBillingConfig().projectId, account.revenuecat_app_user_id],
  );
  const queryStarted = (await one<{ started_at: string }>(
    'SELECT clock_timestamp()::text AS started_at',
  ))!;
  const subscriptions = await storeProvider().subscriptions(
    account.revenuecat_app_user_id,
    account.environment,
  );
  await withTransaction(async (db) => {
    const current = await storeAccountForTask(accountId, task, db);
    subscriptions.sort((a, b) =>
      `${a.store}:${a.originalId}`.localeCompare(`${b.store}:${b.originalId}`),
    );
    for (const sub of subscriptions) {
      if (
        sub.appUserId !== current.revenuecat_app_user_id ||
        sub.environment !== current.environment ||
        sub.appId !==
          (sub.store === 'apple'
            ? storeBillingConfig().appleAppId
            : storeBillingConfig().googleAppId)
      )
        throw new BillingError('upstream_unavailable');
      // The first discovered subscription row does not have a lockable column; database transaction locks are also serialized across accounts for the first attribution.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
        `pressay:store:${sub.store}:${sub.environment}`,
        `${storeAppId(sub.store, storeBillingConfig())}:${sub.originalId}`,
      ]);
    }
    const planChanges = await resolveApplePlanChanges(current, subscriptions, db);
    const googleChanges = await resolveGooglePlanChanges(current, subscriptions, db);
    for (const sub of subscriptions) {
      const prior = await one<{
        id: string;
        billing_account_id: string;
        access_expires_at: Date | null;
        observed_at: Date;
        observed_after_query: boolean;
        revision: string;
        auto_renews: boolean | null;
        period_ends_at: Date | null;
      }>(
        `SELECT *,observed_at>$5::timestamptz AS observed_after_query FROM billing_store_subscriptions WHERE store_app_id=$1 AND provider=$2 AND environment=$3 AND provider_subscription_id=$4 FOR UPDATE`,
        [
          storeAppId(sub.store, storeBillingConfig()),
          sub.store,
          sub.environment,
          sub.originalId,
          queryStarted.started_at,
        ],
        db,
      );
      // The ended subscriptions left by the original account may be returned together with this purchase. If this account has never initiated any subscriptions.
      // Corresponding purchase, keep this unlinked chain separately to prevent it from rolling back the same batch of verifiable transactions.
      const historicalEnd = sub.endsAt;
      const historical =
        !prior &&
        sub.store === 'apple' &&
        sub.originalAppUserId !== current.revenuecat_app_user_id &&
        sub.state === 'expired' &&
        sub.autoRenews === false &&
        !sub.accessExpiresAt &&
        historicalEnd &&
        historicalEnd < new Date(queryStarted.started_at) &&
        sub.transactions.length > 0 &&
        sub.transactions.every(
          (tx) =>
            tx.effectiveExpiresAt <= historicalEnd &&
            tx.expiresAt <= historicalEnd &&
            !planChanges.has(tx.id),
        );
      if (
        historical &&
        (historicalEnd < account.created_at ||
          !(await one(
            `SELECT 1 FROM billing_store_orders o JOIN unnest($5::text[], $6::timestamptz[]) AS tx(product_id,purchased_at)
           ON o.product_id=tx.product_id AND o.accepted_at<=tx.purchased_at
         WHERE o.billing_account_id=$1 AND o.project_id=$2 AND o.environment=$3 AND o.app_id=$4
           AND o.provider='apple' LIMIT 1`,
            [
              accountId,
              storeBillingConfig().projectId,
              sub.environment,
              sub.appId,
              sub.transactions.map((tx) => tx.productId),
              sub.transactions.map((tx) => tx.purchasedAt),
            ],
            db,
          )))
      ) {
        const key = `store:${storeBillingConfig().projectId}:unassigned-history:${accountId}:${sub.environment}:${sub.appId}:${sub.originalId}`;
        await db.query(
          `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,last_error,next_attempt_at,created_at,updated_at)
           VALUES($1,'store_reconciliation',$2,$3,'attention','ownership_conflict',now(),now(),now())
           ON CONFLICT(business_key) DO NOTHING`,
          [randomUUID(), accountId, key],
        );
        continue;
      }
      if (
        prior &&
        prior.billing_account_id !== accountId &&
        (prior.observed_after_query ||
          (prior.access_expires_at && prior.access_expires_at > new Date()) ||
          (await hasActiveSubscriptionGrant(prior.id, db)))
      )
        throw new StoreAttentionError('ownership_conflict');
      const id = prior?.id ?? randomUUID();
      if (
        prior?.billing_account_id === accountId &&
        prior.auto_renews === false &&
        prior.period_ends_at &&
        !(await hasActiveSubscriptionGrant(prior.id, db))
      ) {
        for (const tx of sub.transactions) {
          if (!tx.paid || tx.purchasedAt < prior.period_ends_at) continue;
          const known = await one<{ id: string }>(
            'SELECT id FROM billing_store_transactions WHERE store_app_id=$1 AND provider=$2 AND environment=$3 AND provider_transaction_id=$4',
            [storeAppId(sub.store, storeBillingConfig()), sub.store, sub.environment, tx.id],
            db,
          );
          if (known) continue;
          const intents = await db.query<{ billing_account_id: string }>(
            `SELECT billing_account_id FROM billing_store_orders WHERE provider=$1 AND environment=$2 AND project_id=$3 AND app_id=$4 AND product_id=$5 AND base_plan_id IS NOT DISTINCT FROM $6 AND accepted_at<=$7 AND expires_at>=$7 AND (subscription_id IS NULL OR subscription_id=$8) AND state IN ('pending','attention')`,
            [
              sub.store,
              sub.environment,
              storeBillingConfig().projectId,
              sub.appId,
              tx.productId,
              tx.basePlanId,
              tx.purchasedAt,
              id,
            ],
          );
          if (
            intents.rows.some((row) => row.billing_account_id !== accountId) &&
            !intents.rows.some((row) => row.billing_account_id === accountId)
          )
            throw new StoreAttentionError('ownership_conflict');
        }
      }
      if (prior && prior.billing_account_id !== accountId) {
        await db.query(
          `INSERT INTO billing_store_ownership_transfers(id,subscription_id,subscription_revision,from_account_id,to_account_id,environment,project_id,verification_reference,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())`,
          [
            randomUUID(),
            id,
            BigInt(prior.revision) + 1n,
            prior.billing_account_id,
            accountId,
            sub.environment,
            storeBillingConfig().projectId,
            `revenuecat:${sub.id}:owner:${sub.appUserId}`,
          ],
        );
      }
      await db.query(
        `INSERT INTO billing_store_subscriptions(id,billing_account_id,provider,environment,project_id,app_id,store_app_id,provider_subscription_id,product_id,base_plan_id,interval,status,auto_renews,period_starts_at,period_ends_at,access_expires_at,pending_product_id,pending_base_plan_id,ownership_reference,observed_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,now(),now(),now()) ON CONFLICT(store_app_id,provider,environment,provider_subscription_id) DO UPDATE SET billing_account_id=EXCLUDED.billing_account_id,product_id=EXCLUDED.product_id,base_plan_id=EXCLUDED.base_plan_id,interval=EXCLUDED.interval,status=EXCLUDED.status,auto_renews=EXCLUDED.auto_renews,period_starts_at=EXCLUDED.period_starts_at,period_ends_at=EXCLUDED.period_ends_at,access_expires_at=EXCLUDED.access_expires_at,pending_product_id=EXCLUDED.pending_product_id,pending_base_plan_id=EXCLUDED.pending_base_plan_id,ownership_reference=EXCLUDED.ownership_reference,revision=billing_store_subscriptions.revision+1,observed_at=clock_timestamp(),updated_at=now()`,
        [
          id,
          accountId,
          sub.store,
          sub.environment,
          storeBillingConfig().projectId,
          sub.appId,
          storeAppId(sub.store, storeBillingConfig()),
          sub.originalId,
          sub.productId,
          sub.basePlanId,
          sub.interval,
          sub.state,
          sub.autoRenews,
          sub.startsAt,
          sub.endsAt,
          sub.accessExpiresAt,
          sub.pendingProductId,
          sub.pendingBasePlanId,
          `revenuecat:${sub.id}:owner:${sub.appUserId}`,
        ],
      );
      const googleChange = googleChanges.find(
        (change) => change.targetOriginalId === sub.originalId,
      );
      let firstChangedTransactionId: string | null = null;
      for (const tx of sub.transactions) {
        const planChangeId = planChanges.get(tx.id) ?? googleChange?.orderId;
        const extension = googleChanges
          .filter(
            (change) =>
              change.sourceTransactionId === tx.id &&
              subscriptions.some(
                (target) =>
                  target.originalId === change.targetOriginalId &&
                  target.store === 'google_play' &&
                  ['active', 'grace'].includes(target.state) &&
                  target.accessExpiresAt !== null,
              ),
          )
          .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())[0];
        const transactionId = await grantTransaction(
          current,
          id,
          sub,
          tx,
          db,
          planChangeId,
          extension?.accessExpiresAt,
        );
        if (googleChange && tx.paid && !firstChangedTransactionId)
          firstChangedTransactionId = transactionId;
        if (transactionId && planChangeId && sub.store === 'apple')
          await db.query(
            `UPDATE billing_store_plan_changes SET state='fulfilled',transaction_id=$2,updated_at=now() WHERE id=$1 AND state='pending'`,
            [planChangeId, transactionId],
          );
        if (transactionId) await fulfillStorePurchase(accountId, id, sub, tx, transactionId, db);
      }
      if (googleChange)
        await db.query(
          `UPDATE billing_store_orders SET state='fulfilled',transaction_id=COALESCE(transaction_id,$2::uuid),updated_at=now() WHERE id=$1 AND billing_account_id=$3 AND state IN ('pending','attention','fulfilled') AND (state<>'fulfilled' OR (transaction_id IS NULL AND $2::uuid IS NOT NULL))`,
          [googleChange.orderId, firstChangedTransactionId, accountId],
        );
      await observeApplePlanChange(current, id, sub, db);
      if (sub.store === 'google_play' && sub.pendingProductId && sub.pendingBasePlanId)
        await db.query(
          `UPDATE billing_store_orders SET state='fulfilled',updated_at=now() WHERE billing_account_id=$1 AND subscription_id=$2 AND product_id=$3 AND base_plan_id=$4 AND state IN ('prepared','pending','attention')`,
          [accountId, id, sub.pendingProductId, sub.pendingBasePlanId],
        );
      if (sub.state === 'pending')
        await db.query(
          `UPDATE billing_store_orders SET state='pending',updated_at=now() WHERE billing_account_id=$1 AND provider=$2 AND product_id=$3 AND base_plan_id IS NOT DISTINCT FROM $4 AND state='prepared' AND accepted_at<=$5 AND expires_at>=$5`,
          [accountId, sub.store, sub.productId, sub.basePlanId, sub.startsAt],
        );
    }
    await db.query(
      `UPDATE billing_store_orders SET state='expired',updated_at=now() WHERE billing_account_id=$1 AND state='prepared' AND expires_at<=now()`,
      [accountId],
    );
    await db.query(
      `UPDATE billing_events SET status='processed',processed_at=now() WHERE id=ANY($1::uuid[]) AND status='accepted'`,
      [events.rows.map((event) => event.id)],
    );
    if (await hasDuplicateSubscriptions(accountId, db))
      await db.query(
        `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,last_error,next_attempt_at,created_at,updated_at) VALUES($1,'store_reconciliation',$2,$3,'attention','duplicate_subscription',now(),now(),now()) ON CONFLICT(business_key) DO UPDATE SET state=CASE WHEN billing_tasks.state='complete' THEN 'attention' ELSE billing_tasks.state END,last_error=CASE WHEN billing_tasks.state='complete' THEN 'duplicate_subscription' ELSE billing_tasks.last_error END,updated_at=now()`,
        [randomUUID(), accountId, `store:${storeBillingConfig().projectId}:duplicate:${accountId}`],
      );
  });
  return true;
}
export async function scheduleStoreMaintenance(): Promise<void> {
  const config = storeBillingConfig();
  await getPool().query(
    `DELETE FROM billing_store_orders p USING billing_accounts a
    WHERE p.billing_account_id=a.id AND p.project_id=$1 AND a.retention_hold_reference IS NULL
    AND p.transaction_id IS NULL AND p.state IN ('expired','fulfilled')
    AND p.updated_at<now()-CASE WHEN p.provider='google_play' AND p.subscription_id IS NOT NULL AND p.state='fulfilled' THEN interval '7 years' ELSE interval '90 days' END
    AND NOT EXISTS(SELECT 1 FROM billing_tasks t WHERE t.target_id=p.id AND t.state<>'complete')`,
    [config.projectId],
  );
  const accounts = await getPool().query<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE revenuecat_project_id=$1',
    [config.projectId],
  );
  for (const account of accounts.rows) await enqueueStoreAccount(account.id);
  if (config.stripePublicKey) {
    const subscriptions = await getPool().query<{ id: string }>(
      'SELECT s.id FROM billing_subscriptions s JOIN billing_accounts a ON a.id=s.billing_account_id WHERE a.environment=$1 AND a.provider_account_id=$2',
      [billingConfig().environment, billingConfig().accountId],
    );
    for (const sub of subscriptions.rows) await enqueue('stripe_export', sub.id);
  }
}
export async function exportStripeSubscription(id: string, task: TaskRow): Promise<boolean> {
  const row = await one<{ billing_account_id: string; provider_subscription_id: string }>(
    'SELECT billing_account_id,provider_subscription_id FROM billing_subscriptions WHERE id=$1',
    [id],
  );
  if (!row) return true;
  const account = await one<AccountRow>('SELECT * FROM billing_accounts WHERE id=$1', [
    row.billing_account_id,
  ]);
  if (!account) return true;
  if (
    account.revenuecat_project_id &&
    account.revenuecat_project_id !== storeBillingConfig().projectId
  )
    throw new BillingError('conflict');
  if (!account.revenuecat_app_user_id) {
    const identity = await withTransaction(async (db) => {
      await assertLease(task, db);
      return one<AccountRow>(
        'UPDATE billing_accounts SET revenuecat_project_id=$2,revenuecat_app_user_id=COALESCE(revenuecat_app_user_id,$3),updated_at=now() WHERE id=$1 RETURNING *',
        [account.id, storeBillingConfig().projectId, randomUUID()],
        db,
      );
    });
    account.revenuecat_app_user_id = identity!.revenuecat_app_user_id;
  }
  await storeProvider().importStripe(account.revenuecat_app_user_id!, row.provider_subscription_id);
  await withTransaction((db) => assertLease(task, db));
  return true;
}

/** Retries require obtaining new evidence; receiving attention alone does not indicate that the issue has been resolved. */
export async function processStoreReconciliation(task: TaskRow): Promise<boolean> {
  const targetAccount = await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE id=$1 AND revenuecat_project_id=$2',
    [task.target_id, storeBillingConfig().projectId],
  );
  const historyPrefix = `store:${storeBillingConfig().projectId}:unassigned-history:${task.target_id}:`;
  if (targetAccount && task.business_key.startsWith(historyPrefix)) {
    await withTransaction(async (db) => {
      await assertLease(task, db);
      const verified = await one(
        `SELECT s.id FROM billing_store_subscriptions s JOIN billing_store_transactions t ON t.subscription_id=s.id
         WHERE s.project_id=$1 AND s.provider='apple'
           AND $2 || s.environment || ':' || s.app_id || ':' || s.provider_subscription_id=$3 LIMIT 1`,
        [storeBillingConfig().projectId, historyPrefix, task.business_key],
        db,
      );
      if (!verified) throw new StoreAttentionError('ownership_conflict');
    });
    return true;
  }
  if (targetAccount) await synchronizeStoreAccount(targetAccount.id);
  await withTransaction(async (db) => {
    await assertLease(task, db);
    if (targetAccount) {
      if (await hasDuplicateSubscriptions(targetAccount.id, db))
        throw new StoreAttentionError('duplicate_subscription');
      return;
    }
    const transaction = await one<{
      amount_minor: string | null;
      currency: string | null;
      tax_collected_minor: string | null;
      financial_reference: string | null;
    }>(
      'SELECT amount_minor,currency,tax_collected_minor,financial_reference FROM billing_store_transactions WHERE id=$1 AND project_id=$2',
      [task.target_id, storeBillingConfig().projectId],
      db,
    );
    if (transaction) {
      if (
        transaction.amount_minor === null ||
        transaction.currency === null ||
        transaction.tax_collected_minor === null ||
        !transaction.financial_reference
      )
        throw new StoreAttentionError('unknown_financials');
      return;
    }
    const event = await one<{ environment: string; related_app_user_ids: string[] }>(
      "SELECT environment,related_app_user_ids FROM billing_events WHERE id=$1 AND provider='revenuecat' AND provider_account_id=$2",
      [task.target_id, storeBillingConfig().projectId],
      db,
    );
    if (!event) throw new StoreAttentionError('reference_mismatch');
    const accounts = await db.query<{ id: string }>(
      'SELECT id FROM billing_accounts WHERE revenuecat_project_id=$1 AND environment=$2 AND revenuecat_app_user_id::text=ANY($3::text[])',
      [storeBillingConfig().projectId, event.environment, event.related_app_user_ids],
    );
    if (accounts.rows.length === 0) throw new StoreAttentionError('reference_mismatch');
    for (const account of accounts.rows) await enqueueStoreAccount(account.id, db);
  });
  return true;
}

async function synchronizeStoreAccountOnce(accountId: string): Promise<void> {
  await enqueueStoreAccount(accountId);
  const businessKey = `store:${storeBillingConfig().projectId}:account:${accountId}`;
  const claim = () =>
    withTransaction((db) =>
      one<TaskRow>(
        `UPDATE billing_tasks SET state='running',lease_token=$2,lease_expires_at=now()+interval '5 minutes',rerun_requested=false,attempts=attempts+1,updated_at=now() WHERE business_key=$1 AND (state<>'running' OR lease_expires_at<=now()) RETURNING *`,
        [businessKey, randomUUID()],
        db,
      ),
    );
  let task = await claim();
  const deadline = Date.now() + 10_000;
  while (!task && Date.now() < deadline) {
    await delay(100);
    const current = await one<{ state: string; rerun_requested: boolean }>(
      'SELECT state,rerun_requested FROM billing_tasks WHERE business_key=$1',
      [businessKey],
    );
    // enqueue preserves a wake received during a running query; complete means it was drained.
    if (current?.state === 'complete' && !current.rerun_requested) return;
    task = await claim();
  }
  if (!task) throw new BillingError('upstream_unavailable');
  try {
    await processStoreAccount(accountId, task);
    await finishTask(task, false);
  } catch (error) {
    await finishTask(
      task,
      true,
      error instanceof StoreAttentionError ? error.reason : 'provider_unavailable',
    );
    throw error;
  }
}

const synchronizingAccounts = new Map<string, Promise<void>>();
export function synchronizeStoreAccount(accountId: string): Promise<void> {
  const key = `${storeBillingConfig().projectId}:${accountId}`;
  const current = synchronizingAccounts.get(key);
  if (current) return current;
  const running = synchronizeStoreAccountOnce(accountId).finally(() => {
    if (synchronizingAccounts.get(key) === running) synchronizingAccounts.delete(key);
  });
  synchronizingAccounts.set(key, running);
  return running;
}
