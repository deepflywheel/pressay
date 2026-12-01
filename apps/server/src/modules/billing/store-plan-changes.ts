import { randomUUID } from 'node:crypto';
import type { DbClient } from '../../platform/db/database.js';
import type { AccountRow } from './model.js';
import { STORE_PRODUCTS, storeAppId, type StoreSubscription } from './store-model.js';
import { storeBillingConfig } from './store-runtime.js';

type GooglePlanChange = {
  orderId: string;
  targetOriginalId: string;
  sourceTransactionId: string;
  accessExpiresAt: Date;
  startsAt: Date;
  paidThrough: Date;
};

/** For zero-income ranges of the same product, only verified existing paid rights will be accepted. */
export async function resolveGooglePlanChanges(
  account: AccountRow,
  subscriptions: StoreSubscription[],
  db: DbClient,
): Promise<GooglePlanChange[]> {
  const config = storeBillingConfig();
  const intents = await db.query<{
    id: string;
    product_id: string;
    base_plan_id: string;
    provider_subscription_id: string;
    accepted_at: Date;
    expires_at: Date;
  }>(
    `SELECT p.id,p.product_id,p.base_plan_id,p.accepted_at,p.expires_at,s.provider_subscription_id FROM billing_store_orders p JOIN billing_store_subscriptions s ON s.id=p.subscription_id WHERE p.billing_account_id=$1 AND s.billing_account_id=$1 AND p.provider='google_play' AND s.provider='google_play' AND p.environment=$2 AND s.environment=$2 AND p.project_id=$3 AND s.project_id=$3 AND p.app_id=$4 AND s.app_id=$4 AND s.store_app_id=$5 AND p.state IN ('pending','attention','fulfilled') ORDER BY p.accepted_at`,
    [
      account.id,
      account.environment,
      config.projectId,
      config.googleAppId,
      storeAppId('google_play', config),
    ],
  );
  const candidates: Array<{
    orderId: string;
    targetOriginalId: string;
    sourceOriginalId: string;
    startsAt: Date;
    accessExpiresAt: Date;
    sourceTransactionId: string | null;
    paidThrough: Date | null;
  }> = [];
  for (const intent of intents.rows) {
    const source = subscriptions.find(
      (s) => s.store === 'google_play' && s.originalId === intent.provider_subscription_id,
    );
    if (!source || source.state !== 'expired' || source.autoRenews !== false || !source.endsAt)
      continue;
    const sourceEnd = source.endsAt;
    const targets = subscriptions
      .filter((target) => {
        const first = target.transactions[0];
        return (
          target.store === 'google_play' &&
          target !== source &&
          first &&
          !first.paid &&
          target.productId === intent.product_id &&
          target.basePlanId === intent.base_plan_id &&
          target.productId === source.productId &&
          target.basePlanId !== source.basePlanId &&
          sourceEnd <= first.purchasedAt &&
          intent.accepted_at <= first.purchasedAt &&
          first.purchasedAt <= intent.expires_at &&
          first.expiresAt > first.purchasedAt
        );
      })
      .sort(
        (a, b) =>
          a.transactions[0]!.purchasedAt.getTime() - b.transactions[0]!.purchasedAt.getTime(),
      );
    const target = targets[0];
    if (
      !target ||
      (targets[1] &&
        targets[1].transactions[0]!.purchasedAt.getTime() ===
          target.transactions[0]!.purchasedAt.getTime())
    )
      continue;
    const first = target.transactions[0]!;
    const grants = await db.query<{ provider_transaction_id: string; ends_at: Date }>(
      `SELECT t.provider_transaction_id,t.ends_at FROM billing_store_transactions t JOIN billing_grants g ON g.store_transaction_id=t.id AND g.basis='store_transaction' JOIN billing_store_subscriptions s ON s.id=t.subscription_id WHERE t.billing_account_id=$1 AND g.billing_account_id=$1 AND s.billing_account_id=$1 AND s.provider='google_play' AND s.environment=$2 AND s.store_app_id=$3 AND s.provider_subscription_id=$4 AND t.starts_at<=$5 AND t.ends_at>$5`,
      [
        account.id,
        account.environment,
        storeAppId('google_play', config),
        source.originalId,
        first.purchasedAt,
      ],
    );
    const paid = grants.rows.filter((row) =>
      source.transactions.some((tx) => tx.id === row.provider_transaction_id && tx.paid),
    );
    candidates.push({
      orderId: intent.id,
      targetOriginalId: target.originalId,
      sourceOriginalId: source.originalId,
      startsAt: first.purchasedAt,
      accessExpiresAt: new Date(
        Math.min(
          first.expiresAt.getTime(),
          first.effectiveExpiresAt.getTime(),
          target.accessExpiresAt?.getTime() ?? first.expiresAt.getTime(),
        ),
      ),
      sourceTransactionId: paid.length === 1 ? paid[0]!.provider_transaction_id : null,
      paidThrough: paid.length === 1 ? paid[0]!.ends_at : null,
    });
  }
  const unique = candidates.filter(
    (change) =>
      candidates.filter((c) => c.targetOriginalId === change.targetOriginalId).length === 1,
  );
  const resolved: GooglePlanChange[] = [];
  // The previously replaced zero-income range can continue to apply the original payment basis, always requiring time progression.
  for (let remaining = unique.length; remaining > 0; remaining -= 1) {
    let progressed = false;
    for (const change of unique) {
      if (resolved.some((c) => c.targetOriginalId === change.targetOriginalId)) continue;
      const inherited = resolved.find(
        (c) =>
          c.targetOriginalId === change.sourceOriginalId &&
          c.startsAt < change.startsAt &&
          c.paidThrough > change.startsAt,
      );
      const sourceTransactionId = change.sourceTransactionId ?? inherited?.sourceTransactionId;
      if (!sourceTransactionId || change.accessExpiresAt <= change.startsAt) continue;
      resolved.push({
        orderId: change.orderId,
        targetOriginalId: change.targetOriginalId,
        sourceTransactionId,
        accessExpiresAt: change.accessExpiresAt,
        startsAt: change.startsAt,
        paidThrough: change.paidThrough ?? inherited!.paidThrough,
      });
      progressed = true;
    }
    if (!progressed) break;
  }
  return resolved;
}

type Change = {
  id: string;
  subscription_id: string;
  target_product_id: string;
  original_app_user_id: string;
  effective_after: Date;
  observed_at: Date;
  provider_subscription_id: string;
};

async function capture(
  account: AccountRow,
  subscriptionId: string,
  sub: StoreSubscription,
  target: string | null,
  end: Date | null,
  observedAt: Date,
  db: DbClient,
): Promise<void> {
  if (
    sub.store !== 'apple' ||
    !target ||
    !end ||
    target === sub.productId ||
    !STORE_PRODUCTS.apple.some((p) => p.productId === target)
  )
    return;
  const history = await db.query(
    'SELECT id FROM billing_store_transactions WHERE subscription_id=$1 AND billing_account_id=$2 LIMIT 1',
    [subscriptionId, account.id],
  );
  if (!history.rowCount) return;
  await db.query(
    `UPDATE billing_store_plan_changes SET state='cancelled',updated_at=now() WHERE subscription_id=$1 AND state='pending' AND (billing_account_id<>$2 OR target_product_id<>$3 OR original_app_user_id<>$4)`,
    [subscriptionId, account.id, target, sub.originalAppUserId],
  );
  await db.query(
    `INSERT INTO billing_store_plan_changes(id,subscription_id,billing_account_id,target_product_id,original_app_user_id,effective_after,observed_at,state,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'pending',now(),now()) ON CONFLICT(subscription_id) WHERE state='pending' DO UPDATE SET effective_after=GREATEST(billing_store_plan_changes.effective_after,EXCLUDED.effective_after),updated_at=now()`,
    [randomUUID(), subscriptionId, account.id, target, sub.originalAppUserId, end, observedAt],
  );
}

/** Capture only provider facts whose owning subscription and payment were already verified. */
export async function observeApplePlanChange(
  account: AccountRow,
  subscriptionId: string,
  sub: StoreSubscription,
  db: DbClient,
): Promise<void> {
  await capture(account, subscriptionId, sub, sub.pendingProductId, sub.endsAt, new Date(), db);
}

/** Run under the account lease and sorted subscription locks, before updating old projections. */
export async function resolveApplePlanChanges(
  account: AccountRow,
  subscriptions: StoreSubscription[],
  db: DbClient,
): Promise<Map<string, string>> {
  const config = storeBillingConfig();
  const sources = await db.query<{
    id: string;
    provider_subscription_id: string;
    product_id: string;
    pending_product_id: string | null;
    period_ends_at: Date | null;
    observed_at: Date;
  }>(
    `SELECT id,provider_subscription_id,product_id,pending_product_id,period_ends_at,observed_at FROM billing_store_subscriptions WHERE billing_account_id=$1 AND provider='apple' AND environment=$2 AND project_id=$3 AND app_id=$4 ORDER BY id`,
    [account.id, account.environment, config.projectId, config.appleAppId],
  );
  for (const row of sources.rows) {
    const source = subscriptions.find(
      (s) => s.store === 'apple' && s.originalId === row.provider_subscription_id,
    );
    if (!source) continue;
    // Older installations already persisted the verified pending product. Preserve that evidence
    // before an expiration snapshot clears it, without changing any existing financial rows.
    await capture(
      account,
      row.id,
      source,
      row.pending_product_id,
      row.period_ends_at,
      row.observed_at,
      db,
    );
    const revoked =
      source.pendingProductId !== null
        ? source.pendingProductId !== row.pending_product_id
        : source.productId !== row.product_id ||
          (source.endsAt !== null && source.endsAt > new Date() && source.accessExpiresAt !== null);
    if (revoked)
      await db.query(
        `UPDATE billing_store_plan_changes SET state='cancelled',updated_at=now() WHERE subscription_id=$1 AND state='pending'`,
        [row.id],
      );
  }
  const changes = await db.query<Change>(
    `SELECT c.*,s.provider_subscription_id FROM billing_store_plan_changes c JOIN billing_store_subscriptions s ON s.id=c.subscription_id WHERE c.billing_account_id=$1 AND s.billing_account_id=$1 AND c.state='pending' AND s.provider='apple' AND s.environment=$2 AND s.project_id=$3 AND s.app_id=$4 AND EXISTS(SELECT 1 FROM billing_store_transactions t WHERE t.subscription_id=s.id AND t.billing_account_id=$1)`,
    [account.id, account.environment, config.projectId, config.appleAppId],
  );
  const candidates: Array<{ tx: string; change: string }> = [];
  for (const target of subscriptions) {
    if (target.store !== 'apple') continue;
    const tx = target.transactions[0];
    if (!tx?.paid || tx.productId !== target.productId) continue;
    const known = await db.query(
      `SELECT id FROM billing_store_subscriptions WHERE provider='apple' AND environment=$1 AND store_app_id=$2 AND provider_subscription_id=$3`,
      [account.environment, storeAppId('apple', config), target.originalId],
    );
    if (known.rowCount) continue;
    const competing = await db.query(
      `SELECT id FROM billing_store_orders WHERE billing_account_id<>$1 AND provider='apple' AND environment=$2 AND project_id=$3 AND app_id=$4 AND product_id=$5 AND base_plan_id IS NULL AND state IN ('pending','attention') AND accepted_at<=$6 AND expires_at>=$6 LIMIT 1`,
      [
        account.id,
        account.environment,
        config.projectId,
        config.appleAppId,
        tx.productId,
        tx.purchasedAt,
      ],
    );
    if (competing.rowCount) continue;
    for (const change of changes.rows) {
      const source = subscriptions.find(
        (s) => s.store === 'apple' && s.originalId === change.provider_subscription_id,
      );
      if (
        !source ||
        source === target ||
        source.appId !== target.appId ||
        source.environment !== target.environment ||
        source.appUserId !== target.appUserId ||
        source.originalAppUserId !== change.original_app_user_id ||
        target.originalAppUserId !== change.original_app_user_id ||
        source.autoRenews !== false ||
        !source.endsAt ||
        source.endsAt > tx.purchasedAt ||
        (source.accessExpiresAt !== null && source.accessExpiresAt > tx.purchasedAt) ||
        change.target_product_id !== tx.productId ||
        change.observed_at > tx.purchasedAt ||
        change.effective_after > tx.purchasedAt
      )
        continue;
      candidates.push({ tx: tx.id, change: change.id });
    }
  }
  return new Map(
    candidates
      .filter(
        (candidate) =>
          candidates.filter((c) => c.tx === candidate.tx).length === 1 &&
          candidates.filter((c) => c.change === candidate.change).length === 1,
      )
      .map((c) => [c.tx, c.change]),
  );
}
