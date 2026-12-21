import { createHash, randomUUID } from 'node:crypto';
import type {
  BillingStore,
  BillingStoreContext,
  BillingStorePurchaseRequest,
  BillingStorePurchaseView,
  BillingStoreSubscriptionView,
} from '@pressay/contracts';
import { getPool, withTransaction, type DbClient } from '../../platform/db/database.js';
import { readPaidEntitlement } from '../../data-access/paid-entitlement.repository.js';
import { getServerEnv } from '../../config/env.js';
import {
  BillingError,
  TERMS_VERSION,
  acceptanceValid,
  digest,
  iso,
  type AccountRow,
  type TaskRow,
} from './model.js';
import { one, accountForUser, accountView, assertLease } from './repository.js';
import { billingConfig } from './runtime.js';
import { storeBillingConfig } from './store-runtime.js';
import { synchronizeStoreAccount } from './store-service.js';
import { STORE_PRODUCTS, type StoreEvent } from './store-model.js';
export interface StorePurchaseRow {
  id: string;
  billing_account_id: string;
  request_digest: string;
  state: BillingStorePurchaseView['state'];
  expires_at: Date;
  product_id: string;
  base_plan_id: string | null;
  provider: BillingStore;
  accepted_at: Date;
  environment: string;
  project_id: string;
  app_id: string;
  terms_version: string;
  refund_policy_version: string;
  attempt_id: string | null;
  attempt_expires_at: Date | null;
  resume_count: number;
}
export async function storeEnvironmentForUser(
  userId: string,
  db: DbClient = getPool(),
): Promise<'sandbox' | 'live'> {
  const user = await one<{ email: string }>('SELECT email FROM users WHERE id=$1', [userId], db);
  if (!user) throw new BillingError('not_found');
  return billingConfig().environment === 'live' &&
    storeBillingConfig().reviewSandboxEnabled &&
    getServerEnv().reviewAccounts.has(user.email.trim().toLowerCase())
    ? 'sandbox'
    : billingConfig().environment;
}
export async function ensureStoreAccount(userId: string, db: DbClient): Promise<AccountRow> {
  const config = storeBillingConfig();
  if (billingConfig().realm !== 'global') throw new BillingError('forbidden');
  if (!config.projectId) throw new BillingError('upstream_unavailable');
  if (!(await one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId], db)))
    throw new BillingError('not_found');
  const environment = await storeEnvironmentForUser(userId, db);
  await db.query(
    `INSERT INTO billing_accounts(id,user_id,realm,provider,environment,provider_account_id,revenuecat_project_id,revenuecat_app_user_id,created_at,updated_at) VALUES($1,$2,'global','stripe',$3,NULL,$4,$5,now(),now()) ON CONFLICT(user_id) DO NOTHING`,
    [randomUUID(), userId, environment, config.projectId, randomUUID()],
  );
  const account = (await one<AccountRow>(
    'SELECT * FROM billing_accounts WHERE user_id=$1 FOR UPDATE',
    [userId],
    db,
  ))!;
  if (account.deleting) throw new BillingError('forbidden');
  if (
    account.environment !== environment ||
    (account.revenuecat_project_id && account.revenuecat_project_id !== config.projectId)
  )
    throw new BillingError('upstream_unavailable');
  if (!account.revenuecat_app_user_id) {
    account.revenuecat_app_user_id = randomUUID();
    account.revenuecat_project_id = config.projectId;
    await db.query(
      'UPDATE billing_accounts SET revenuecat_project_id=$2,revenuecat_app_user_id=$3,updated_at=now() WHERE id=$1',
      [account.id, config.projectId, account.revenuecat_app_user_id],
    );
  }
  return account;
}
export const STORE_ACCOUNT_TASK_CONFLICT = `ON CONFLICT (business_key) DO UPDATE SET
    state=CASE WHEN billing_tasks.state IN ('complete','attention') THEN 'pending' ELSE billing_tasks.state END,
    rerun_requested=billing_tasks.state='running',
    next_attempt_at=now(),
    updated_at=now()`;
export async function enqueueStoreAccount(id: string, db: DbClient = getPool()): Promise<void> {
  const key = `store:${storeBillingConfig().projectId}:account:${id}`;
  await db.query(
    `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,next_attempt_at,created_at,updated_at) VALUES($1,'store_account',$2,$3,'pending',now(),now(),now()) ${STORE_ACCOUNT_TASK_CONFLICT}`,
    [randomUUID(), id, key],
  );
}
export async function storePurchaseBlocking(
  accountId: string,
  db: DbClient = getPool(),
): Promise<boolean> {
  return Boolean(
    await one(
      `SELECT id FROM billing_store_subscriptions WHERE billing_account_id=$1 AND (auto_renews IS TRUE OR access_expires_at>now() OR status IN ('pending','billing_retry','on_hold','paused')) UNION ALL SELECT id FROM billing_store_orders WHERE billing_account_id=$1 AND (state IN ('pending','attention') OR (state='prepared' AND expires_at>now())) LIMIT 1`,
      [accountId],
      db,
    ),
  );
}
/** Called again under the account lock before issuing a new attempt. */
async function canResumeStorePurchase(
  account: AccountRow,
  purchase: StorePurchaseRow,
  db: DbClient = getPool(),
): Promise<boolean> {
  const config = storeBillingConfig();
  if (
    !config.appleEnabled ||
    !account.user_id ||
    account.deleting ||
    purchase.provider !== 'apple' ||
    !['pending', 'attention'].includes(purchase.state) ||
    purchase.environment !== account.environment ||
    purchase.project_id !== config.projectId ||
    purchase.app_id !== config.appleAppId ||
    purchase.terms_version !== TERMS_VERSION ||
    purchase.refund_policy_version !== TERMS_VERSION ||
    (purchase.attempt_expires_at && purchase.attempt_expires_at > new Date()) ||
    !STORE_PRODUCTS.apple.some(
      (p) => p.productId === purchase.product_id && p.basePlanId === purchase.base_plan_id,
    )
  )
    return false;
  const blocker = await one(
    `SELECT id FROM billing_store_subscriptions WHERE billing_account_id=$1 AND (auto_renews IS TRUE OR access_expires_at>now() OR status IN ('pending','billing_retry','on_hold','paused'))
     UNION ALL SELECT id FROM billing_store_orders WHERE billing_account_id=$1 AND id<>$2 AND (state IN ('pending','attention') OR (state='prepared' AND expires_at>now()))
     UNION ALL SELECT id FROM billing_subscriptions WHERE billing_account_id=$1 AND status NOT IN ('cancelled','incomplete_expired')
     UNION ALL SELECT id FROM billing_orders WHERE billing_account_id=$1 AND kind='initial' AND status='pending'
     UNION ALL SELECT id FROM billing_tasks WHERE target_id=$1 AND kind='store_account' AND last_error IN ('ownership_conflict','reference_mismatch','duplicate_subscription') LIMIT 1`,
    [account.id, purchase.id],
    db,
  );
  return !blocker && !(await readPaidEntitlement(account.user_id, new Date(), db)).active;
}
export async function storeContext(
  userId: string,
  store: BillingStore,
): Promise<BillingStoreContext> {
  const config = storeBillingConfig();
  const appId = store === 'apple' ? config.appleAppId : config.googleAppId;
  const key = store === 'apple' ? config.applePublicKey : config.googlePublicKey;
  if (!appId || !key) throw new BillingError('upstream_unavailable');
  const account = await withTransaction((db) => ensureStoreAccount(userId, db));
  const task = await one<{ state: string; rerun_requested: boolean }>(
    "SELECT state,rerun_requested FROM billing_tasks WHERE kind='store_account' AND target_id=$1 AND business_key=$2",
    [account.id, `store:${config.projectId}:account:${account.id}`],
  );
  const view = await accountView(
    userId,
    (await readPaidEntitlement(userId)).active ? 'pro' : 'free',
  );
  const enabled = store === 'apple' ? config.appleEnabled : config.googleEnabled;
  const pendingPurchase = await one<StorePurchaseRow>(
    `SELECT * FROM billing_store_orders WHERE billing_account_id=$1 AND provider=$2 AND environment=$3 AND project_id=$4 AND app_id=$5 AND state IN ('pending','attention') ORDER BY accepted_at LIMIT 1`,
    [account.id, store, account.environment, config.projectId, appId],
  );
  const blocked =
    view.entitlement.paidThrough !== null ||
    Boolean(view.subscription && view.subscription.state !== 'ended') ||
    Boolean(view.pendingOrderId) ||
    (await storePurchaseBlocking(account.id));
  return {
    appUserId: account.revenuecat_app_user_id!,
    sdkPublicKey: key,
    store,
    environment: account.environment,
    entitlementId: 'pro',
    offeringId: 'default',
    products: STORE_PRODUCTS[store],
    termsVersion: TERMS_VERSION,
    refundPolicyVersion: TERMS_VERSION,
    canPurchase: enabled && !blocked,
    purchaseBlockedReason: !enabled ? 'disabled' : blocked ? 'existing_purchase' : null,
    ...(pendingPurchase ? { pendingOrderId: pendingPurchase.id } : {}),
    reconciliationPending: Boolean(task && (task.state !== 'complete' || task.rerun_requested)),
    ...(pendingPurchase && (await canResumeStorePurchase(account, pendingPurchase))
      ? {
          resumablePurchase: {
            id: pendingPurchase.id,
            productId: pendingPurchase.product_id,
            basePlanId: pendingPurchase.base_plan_id,
          },
        }
      : {}),
    account: view,
  };
}
export async function storePurchaseView(
  id: string,
  userId: string,
): Promise<BillingStorePurchaseView> {
  const account = await accountForUser(userId);
  if (!account) throw new BillingError('not_found');
  const row = await one<StorePurchaseRow>(
    'SELECT * FROM billing_store_orders WHERE id=$1 AND billing_account_id=$2',
    [id, account.id],
  );
  if (!row) throw new BillingError('not_found');
  return {
    id: row.id,
    state: row.state === 'prepared' && row.expires_at <= new Date() ? 'expired' : row.state,
    expiresAt: iso(row.expires_at)!,
    ...(row.attempt_id ? { attemptId: row.attempt_id } : {}),
    account: await accountView(userId, (await readPaidEntitlement(userId)).active ? 'pro' : 'free'),
  };
}
export async function prepareStorePurchase(
  userId: string,
  body: BillingStorePurchaseRequest,
): Promise<BillingStorePurchaseView> {
  const account = await withTransaction((db) => ensureStoreAccount(userId, db));
  const replay = await one<StorePurchaseRow>(
    'SELECT * FROM billing_store_orders WHERE billing_account_id=$1 AND request_id=$2',
    [account.id, body.requestId],
  );
  if (replay) {
    if (replay.request_digest !== digest(body)) throw new BillingError('conflict');
    return storePurchaseView(replay.id, userId);
  }
  await synchronizeStoreAccount(account.id);
  acceptanceValid(body.acceptance);
  const product = STORE_PRODUCTS[body.store].find(
    (p) => p.productId === body.productId && p.basePlanId === body.basePlanId,
  );
  if (!product) throw new BillingError('conflict');
  const config = storeBillingConfig();
  if (!(body.store === 'apple' ? config.appleEnabled : config.googleEnabled))
    throw new BillingError('upstream_unavailable');
  const id = await withTransaction(async (db) => {
    const locked = await ensureStoreAccount(userId, db);
    const prior = await one<StorePurchaseRow>(
      'SELECT * FROM billing_store_orders WHERE billing_account_id=$1 AND request_id=$2',
      [locked.id, body.requestId],
      db,
    );
    if (prior) {
      if (prior.request_digest !== digest(body)) throw new BillingError('conflict');
      return prior.id;
    }
    const stripe = await one(
      `SELECT id FROM billing_subscriptions WHERE billing_account_id=$1 AND status NOT IN ('cancelled','incomplete_expired') UNION ALL SELECT id FROM billing_orders WHERE billing_account_id=$1 AND kind='initial' AND status='pending'`,
      [locked.id],
      db,
    );
    if (stripe) throw new BillingError('conflict');
    if (body.subscriptionId) {
      if (body.store !== 'google_play') throw new BillingError('conflict');
      const sub = await one<{ base_plan_id: string }>(
        "SELECT base_plan_id FROM billing_store_subscriptions WHERE id=$1 AND billing_account_id=$2 AND provider='google_play' AND status='active' AND auto_renews IS TRUE AND access_expires_at>now() AND pending_product_id IS NULL",
        [body.subscriptionId, locked.id],
        db,
      );
      if (
        !sub ||
        sub.base_plan_id === body.basePlanId ||
        (await one(
          "SELECT id FROM billing_store_orders WHERE billing_account_id=$1 AND (state IN ('pending','attention') OR (state='prepared' AND expires_at>now()))",
          [locked.id],
          db,
        ))
      )
        throw new BillingError('conflict');
    } else if (
      (await storePurchaseBlocking(locked.id, db)) ||
      (await readPaidEntitlement(userId, new Date(), db)).active
    )
      throw new BillingError('conflict');
    const id = randomUUID();
    await db.query(
      `INSERT INTO billing_store_orders(id,billing_account_id,provider,environment,project_id,app_id,request_id,request_digest,subscription_id,product_id,base_plan_id,interval,terms_version,refund_policy_version,acceptance_locale,accepted_at,state,expires_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),'prepared',now()+interval '15 minutes',now(),now())`,
      [
        id,
        locked.id,
        body.store,
        locked.environment,
        config.projectId,
        body.store === 'apple' ? config.appleAppId : config.googleAppId,
        body.requestId,
        digest(body),
        body.subscriptionId,
        body.productId,
        body.basePlanId,
        product.interval,
        body.acceptance.termsVersion,
        body.acceptance.refundPolicyVersion,
        body.acceptance.locale,
      ],
    );
    await enqueueStoreAccount(locked.id, db);
    return id;
  });
  return storePurchaseView(id, userId);
}
export async function reconcileStorePurchases(userId: string) {
  const account = await accountForUser(userId);
  if (!account?.revenuecat_app_user_id) throw new BillingError('conflict');
  if (account.deleting) throw new BillingError('forbidden');
  await enqueueStoreAccount(account.id);
  return accountView(userId, (await readPaidEntitlement(userId)).active ? 'pro' : 'free');
}
export async function storeSubscriptionViews(
  accountId: string,
): Promise<BillingStoreSubscriptionView[]> {
  const rows = await getPool().query<{
    id: string;
    provider: BillingStore;
    interval: 'month' | 'year';
    product_id: string;
    base_plan_id: string | null;
    status: string;
    auto_renews: boolean | null;
    access_expires_at: Date | null;
    pending_product_id: string | null;
    store_app_id: string;
  }>('SELECT * FROM billing_store_subscriptions WHERE billing_account_id=$1 ORDER BY created_at', [
    accountId,
  ]);
  if (rows.rows.length === 0) return [];
  const switchBlocked = Boolean(
    await one(
      `SELECT id FROM billing_accounts WHERE id=$1 AND deleting
     UNION ALL SELECT id FROM billing_store_orders WHERE billing_account_id=$1 AND (state IN ('pending','attention') OR (state='prepared' AND expires_at>now()))
     UNION ALL SELECT id FROM billing_subscriptions WHERE billing_account_id=$1 AND status NOT IN ('cancelled','incomplete_expired')
     UNION ALL SELECT id FROM billing_orders WHERE billing_account_id=$1 AND kind='initial' AND status='pending' LIMIT 1`,
      [accountId],
    ),
  );
  return rows.rows.map((s) => ({
    id: s.id,
    provider: s.provider,
    interval: s.interval,
    productId: s.product_id,
    basePlanId: s.base_plan_id,
    status:
      s.status === 'pending'
        ? 'processing'
        : ['expired', 'revoked'].includes(s.status)
          ? 'ended'
          : ['billing_retry', 'on_hold', 'paused'].includes(s.status)
            ? 'payment_due'
            : 'active',
    autoRenews: s.auto_renews,
    accessExpiresAt: iso(s.access_expires_at),
    managementUrl:
      s.provider === 'apple'
        ? 'https://apps.apple.com/account/subscriptions'
        : `https://play.google.com/store/account/subscriptions?sku=${encodeURIComponent(s.product_id)}&package=${encodeURIComponent(s.store_app_id)}`,
    canSwitchInterval:
      s.provider === 'google_play' &&
      storeBillingConfig().googleEnabled &&
      !switchBlocked &&
      s.status === 'active' &&
      s.auto_renews === true &&
      s.access_expires_at !== null &&
      s.access_expires_at > new Date() &&
      !s.pending_product_id,
  }));
}
export async function ingestStoreEvent(event: StoreEvent, raw: Buffer): Promise<void> {
  const config = storeBillingConfig();
  const environment = event.environment ?? billingConfig().environment;
  const hash = createHash('sha256').update(raw).digest('hex');
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO billing_events(id,provider,environment,provider_account_id,app_id,related_app_user_ids,provider_event_id,payload_digest,event_type,object_type,object_id,provider_created_at,status,received_at) VALUES($1,'revenuecat',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now()) ON CONFLICT(environment,provider_account_id,provider_event_id) DO NOTHING`,
      [
        randomUUID(),
        environment,
        config.projectId,
        event.appId,
        event.appUserIds,
        event.id,
        hash,
        event.type,
        event.ignored ? 'unknown' : 'revenuecat_customer',
        event.appUserIds[0] ?? null,
        event.createdAt,
        event.ignored ? 'ignored' : 'accepted',
      ],
    );
    const row = await one<{ id: string; payload_digest: string }>(
      "SELECT id,payload_digest FROM billing_events WHERE provider='revenuecat' AND environment=$1 AND provider_account_id=$2 AND provider_event_id=$3",
      [environment, config.projectId, event.id],
      db,
    );
    if (!row || row.payload_digest !== hash) throw new BillingError('invalid_request');
    if (event.ignored) return;
    const accounts = await db.query<AccountRow>(
      'SELECT * FROM billing_accounts WHERE revenuecat_project_id=$1 AND revenuecat_app_user_id::text=ANY($2::text[])',
      [config.projectId, event.appUserIds],
    );
    let scheduled = 0;
    for (const account of accounts.rows) {
      if (event.environment && account.environment !== event.environment) continue;
      scheduled += 1;
      await enqueueStoreAccount(account.id, db);
    }
    // Unbound identities are also retained permanently for audit purposes of operational processes.
    if (!scheduled)
      await db.query(
        `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,next_attempt_at,last_error,created_at,updated_at) VALUES($1,'store_reconciliation',$2,$3,'attention',now(),'reference_mismatch',now(),now()) ON CONFLICT(business_key) DO NOTHING`,
        [randomUUID(), row.id, `store:${config.projectId}:event:${event.id}`],
      );
  });
}
export async function storeAccountForTask(
  id: string,
  task: TaskRow,
  db: DbClient,
): Promise<AccountRow> {
  const row = await one<AccountRow>(
    'SELECT * FROM billing_accounts WHERE id=$1 AND revenuecat_project_id=$2 FOR UPDATE',
    [id, storeBillingConfig().projectId],
    db,
  );
  await assertLease(task, db);
  if (!row?.revenuecat_app_user_id) throw new BillingError('not_found');
  return row;
}
export async function recordStorePurchaseOutcome(
  userId: string,
  orderId: string,
  outcome: 'started' | 'cancelled' | 'pending' | 'unknown' | 'resume',
  attemptId?: string,
): Promise<BillingStorePurchaseView> {
  const account = await accountForUser(userId);
  if (!account) throw new BillingError('not_found');
  if (outcome === 'resume') {
    // Resolve ownership before any provider call; another account cannot probe an intent.
    await storePurchaseView(orderId, userId);
    await synchronizeStoreAccount(account.id);
  }
  await withTransaction(async (db) => {
    const locked = await one<AccountRow>(
      'SELECT * FROM billing_accounts WHERE id=$1 FOR UPDATE',
      [account.id],
      db,
    );
    if (locked?.deleting) throw new BillingError('forbidden');
    const purchase = await one<StorePurchaseRow>(
      'SELECT * FROM billing_store_orders WHERE id=$1 AND billing_account_id=$2 FOR UPDATE',
      [orderId, account.id],
      db,
    );
    if (!purchase) throw new BillingError('not_found');
    if (purchase.state === 'fulfilled') return;
    if (outcome === 'resume') {
      if (!locked || attemptId || !(await canResumeStorePurchase(locked, purchase, db)))
        throw new BillingError('conflict');
      await db.query(
        `UPDATE billing_store_orders SET state='pending',attempt_id=$2,
        attempt_expires_at=now()+interval '15 minutes',expires_at=GREATEST(expires_at,now()+interval '15 minutes'),
        resume_count=resume_count+1,updated_at=now() WHERE id=$1`,
        [orderId, randomUUID()],
      );
      await enqueueStoreAccount(account.id, db);
      return;
    }
    if (
      (attemptId && attemptId !== purchase.attempt_id) ||
      (purchase.resume_count > 0 && (!attemptId || outcome === 'started'))
    )
      throw new BillingError('conflict');
    if (outcome === 'started' && ['expired', 'attention'].includes(purchase.state))
      throw new BillingError('conflict');
    if (outcome === 'started' && purchase.state === 'prepared' && purchase.expires_at <= new Date())
      throw new BillingError('conflict');
    if (outcome === 'started' && purchase.state === 'pending') return;
    const state =
      purchase.resume_count > 0
        ? 'pending'
        : outcome === 'cancelled'
          ? 'expired'
          : outcome === 'unknown'
            ? 'attention'
            : 'pending';
    if (outcome === 'started' && purchase.state === 'prepared') {
      await db.query(
        `UPDATE billing_store_orders SET state='pending',attempt_id=$2,
        attempt_expires_at=now()+interval '15 minutes',updated_at=now() WHERE id=$1`,
        [orderId, randomUUID()],
      );
    } else {
      await db.query(
        'UPDATE billing_store_orders SET state=$2,attempt_expires_at=NULL,updated_at=now() WHERE id=$1',
        [orderId, state],
      );
    }
    await enqueueStoreAccount(account.id, db);
  });
  return storePurchaseView(orderId, userId);
}
