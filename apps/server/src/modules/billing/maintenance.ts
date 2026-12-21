import { randomUUID } from 'node:crypto';
import { getPool, runExclusiveMaintenance, type DbClient } from '../../platform/db/database.js';
import { one, TASK_CONFLICT } from './repository.js';
import { billingConfig, billingConfigured } from './runtime.js';
import { STORE_ACCOUNT_TASK_CONFLICT } from './store-repository.js';
import { storeBillingConfig, storeBillingConfigured } from './store-runtime.js';

const pageSize = 250;
const subscriptionTargets = `SELECT s.id FROM billing_subscriptions s
  JOIN billing_accounts a ON a.id=s.billing_account_id
  WHERE a.environment=$3 AND a.provider_account_id=$4`;
const targets = {
  order: `SELECT o.id FROM billing_orders o JOIN billing_accounts a ON a.id=o.billing_account_id
          WHERE o.status='pending' AND a.environment=$3 AND a.provider_account_id=$4`,
  subscription: subscriptionTargets,
  refund: 'SELECT id FROM billing_refunds WHERE environment=$3 AND provider_account_id=$4',
  dispute: 'SELECT id FROM billing_disputes WHERE environment=$3 AND provider_account_id=$4',
  stripe_export: subscriptionTargets,
  store_account: 'SELECT id FROM billing_accounts WHERE revenuecat_project_id=$3',
};

// Only the cursor crosses the database boundary. Each page commits independently,
// using the same business keys and retry rules as a single notification.
async function schedulePages(db: DbClient, kind: keyof typeof targets): Promise<void> {
  const stripe = billingConfig();
  const store = kind === 'store_account';
  const scope = store ? [storeBillingConfig().projectId] : [stripe.environment, stripe.accountId];
  const prefix = store
    ? `store:${scope[0]}:account:`
    : `${stripe.environment}:${stripe.accountId}:${kind}:`;
  let cursor: string | null = null;
  for (;;) {
    const last: { id: string } | null = await one<{ id: string }>(
      `WITH page AS (
          SELECT id FROM (${targets[kind]}) candidates
          WHERE ($1::uuid IS NULL OR id > $1)
          ORDER BY id LIMIT ${pageSize}
        ), queued AS (
          INSERT INTO billing_tasks (id,kind,target_id,business_key,state,next_attempt_at,created_at,updated_at)
          SELECT gen_random_uuid(),'${kind}',id,$2::text || id::text,'pending',now(),now(),now()
          FROM page ORDER BY id
          ${store ? STORE_ACCOUNT_TASK_CONFLICT : TASK_CONFLICT}
        )
        SELECT id FROM page ORDER BY id DESC LIMIT 1`,
      [cursor, prefix, ...scope],
      db,
    );
    if (!last) return;
    cursor = last.id;
  }
}

export async function scheduleStoreMaintenance(db: DbClient = getPool()): Promise<void> {
  const config = storeBillingConfig();
  await db.query(
    `DELETE FROM billing_store_orders p USING billing_accounts a
    WHERE p.billing_account_id=a.id AND p.project_id=$1 AND a.retention_hold_reference IS NULL
    AND p.transaction_id IS NULL AND p.state IN ('expired','fulfilled')
    AND p.updated_at<now()-CASE WHEN p.provider='google_play' AND p.subscription_id IS NOT NULL AND p.state='fulfilled' THEN interval '7 years' ELSE interval '90 days' END
    AND NOT EXISTS(SELECT 1 FROM billing_tasks t WHERE t.target_id=p.id AND t.state<>'complete')`,
    [config.projectId],
  );
  await schedulePages(db, 'store_account');
  if (config.stripePublicKey) await schedulePages(db, 'stripe_export');
}

async function sweep(db: DbClient): Promise<void> {
  await db.query("DELETE FROM billing_http_rate_limits WHERE minute < now() - interval '1 hour'");
  if (!billingConfigured() && !storeBillingConfigured()) return;
  if (storeBillingConfigured()) await scheduleStoreMaintenance(db);
  await db.query(
    `DELETE FROM billing_events e WHERE e.received_at<now()-interval '90 days' AND e.status IN ('processed','ignored') AND NOT EXISTS(SELECT 1 FROM billing_tasks t WHERE t.target_id=e.id AND t.state<>'complete')`,
  );
  await db.query(
    `DELETE FROM billing_tasks WHERE state='complete' AND updated_at<now()-interval '90 days'`,
  );
  if (!billingConfigured()) return;
  const config = billingConfig();
  await db.query(
    `INSERT INTO billing_tasks (id,kind,business_key,state,next_attempt_at,created_at,updated_at) VALUES ($1,'daily_reconciliation',$2,'pending',now(),now(),now()) ON CONFLICT (business_key) DO NOTHING`,
    [
      randomUUID(),
      `${config.environment}:${config.accountId}:daily:${new Date().toISOString().slice(0, 10)}`,
    ],
  );
  for (const kind of ['order', 'subscription', 'refund', 'dispute'] as const)
    await schedulePages(db, kind);
}

export function scheduleMaintenance(): Promise<void> {
  return runExclusiveMaintenance('billing', sweep);
}
