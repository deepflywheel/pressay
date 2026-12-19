import {
  processStoreAccount,
  exportStripeSubscription,
  scheduleStoreMaintenance,
  processStoreReconciliation,
} from './store-service.js';
import { userRepository } from '../../data-access/user.repository.js';
import { StoreAttentionError } from './store-model.js';
import { storeBillingConfigured } from './store-runtime.js';
import {
  startReconciliationRunner,
  nodeBillingRuntime,
  type ReconciliationRunner,
} from '@deepflywheel/billing';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { logServerEvent } from '../../platform/logger.js';
import { getPool, withTransaction } from '../../platform/db/database.js';
import { BillingError, type TaskRow, type SubscriptionRow } from './model.js';
import { billingConfigured, billingProvider, billingConfig } from './runtime.js';
import { one, claimTasks, finishTask, enqueue, assertLease, ingestEvent } from './repository.js';
import {
  processOrder,
  processSubscription,
  prepareBillingAccountDeletionByAccount,
  processCommand,
  processRefund,
  processDispute,
} from './service.js';
import { ForeignBillingObject, type ProviderEvent } from './provider.js';

type Claim = TaskRow & { leaseToken: string };
async function processEvent(event: ProviderEvent, task: TaskRow): Promise<void> {
  if (!event.objectId) return;
  switch (event.objectType) {
    case 'checkout': {
      const checkout = await billingProvider().readCheckout(event.objectId);
      await enqueue('order', checkout.orderId);
      break;
    }
    case 'invoice': {
      const invoice = await billingProvider().invoice(event.objectId);
      if (invoice.subscriptionId) await processSubscription(invoice.subscriptionId, task);
      break;
    }
    case 'subscription':
      await processSubscription(event.objectId, task);
      break;
    case 'schedule': {
      const sub = await one<SubscriptionRow>(
        'SELECT * FROM billing_subscriptions WHERE provider_schedule_id=$1 AND environment=$2 AND provider_account_id=$3',
        [event.objectId, billingConfig().environment, billingConfig().accountId],
      );
      if (sub) await processSubscription(sub.provider_subscription_id, task);
      break;
    }
    case 'refund':
      await processRefund(event.objectId, task);
      break;
    case 'dispute':
      await processDispute(event.objectId, task);
      break;
    case 'unknown':
      break;
  }
}
export async function processBillingTask(task: TaskRow): Promise<boolean> {
  if (task.kind === 'store_account') return processStoreAccount(task.target_id!, task);
  if (task.kind === 'stripe_export') return exportStripeSubscription(task.target_id!, task);
  if (task.kind === 'store_reconciliation') return processStoreReconciliation(task);
  if (task.kind === 'store_purchase') {
    const purchase = await one<{ billing_account_id: string }>(
      'SELECT billing_account_id FROM billing_store_orders WHERE id=$1',
      [task.target_id],
    );
    return purchase ? processStoreAccount(purchase.billing_account_id, task) : true;
  }
  if (task.kind === 'order') return processOrder(task.target_id!, task);
  if (task.kind === 'command') return processCommand(task.target_id!, task);
  if (task.kind === 'delete_account') {
    if (!(await prepareBillingAccountDeletionByAccount(task.target_id!, task))) return false;
    // The caller may have disappeared after committing the verified intent.
    return withTransaction(async (db) => {
      await assertLease(task, db);
      const account = await one<{ user_id: string | null }>(
        'SELECT user_id FROM billing_accounts WHERE id=$1 AND deleting AND deletion_accepted_at IS NOT NULL AND deletion_cleanup_confirmed_at IS NOT NULL',
        [task.target_id],
        db,
      );
      if (!account) return false;
      if (account.user_id) {
        await userRepository.lockAccountDeletion(account.user_id, db);
        await userRepository.deleteAccount(account.user_id, db);
      }
      return true;
    });
  }
  if (task.kind === 'subscription') {
    const sub = await one<SubscriptionRow>('SELECT * FROM billing_subscriptions WHERE id=$1', [
      task.target_id,
    ]);
    if (sub) await processSubscription(sub.provider_subscription_id, task);
    return true;
  }
  if (task.kind === 'refund' || task.kind === 'dispute') {
    const column = task.kind === 'refund' ? 'provider_refund_id' : 'provider_dispute_id';
    const row = await one<Record<string, string>>(
      `SELECT ${column} FROM billing_${task.kind === 'refund' ? 'refunds' : 'disputes'} WHERE id=$1`,
      [task.target_id],
    );
    if (row) await (task.kind === 'refund' ? processRefund : processDispute)(row[column]!, task);
    return true;
  }
  if (task.kind === 'event') {
    const event = await one<{
      id: string;
      provider_event_id: string;
      event_type: string;
      object_type: ProviderEvent['objectType'];
      object_id: string | null;
      provider_created_at: Date;
    }>('SELECT * FROM billing_events WHERE id=$1', [task.target_id]);
    if (event) {
      try {
        await processEvent(
          {
            id: event.provider_event_id,
            type: event.event_type,
            objectType: event.object_type,
            objectId: event.object_id,
            createdAt: event.provider_created_at,
          },
          task,
        );
      } catch (error) {
        if (!(error instanceof ForeignBillingObject)) throw error;
      }
      await withTransaction(async (db) => {
        await assertLease(task, db);
        await db.query(
          `UPDATE billing_events SET status='processed',processed_at=now() WHERE id=$1`,
          [event.id],
        );
      });
    }
    return true;
  }
  await billingProvider().assertAccount();
  const scan = await billingProvider().scan(task.scan_cursor);
  for (const event of scan.events) await ingestEvent(event, Buffer.from(JSON.stringify(event)));
  await withTransaction(async (db) => {
    await assertLease(task, db);
    await db.query(
      'UPDATE billing_tasks SET scan_cursor=$2,scan_started_at=COALESCE(scan_started_at,now()),updated_at=now() WHERE id=$1',
      [task.id, scan.cursor],
    );
  });
  return scan.cursor === null;
}
export async function runBillingOnce(): Promise<void> {
  const claims = await claimTasks(
    8,
    nodeBillingRuntime.randomUuid(),
    new Date(),
    new Date(Date.now() + 5 * 60_000),
  );
  await Promise.all(
    claims.map(async (task) => {
      try {
        await finishTask(task, !(await processBillingTask(task)));
      } catch (error) {
        await finishTask(
          task,
          true,
          error instanceof StoreAttentionError
            ? error.reason
            : error instanceof BillingError && error.code === 'conflict'
              ? 'lease_lost'
              : 'provider_unavailable',
        );
      }
    }),
  );
}
async function scheduleMaintenance(): Promise<void> {
  await getPool().query(
    "DELETE FROM billing_http_rate_limits WHERE minute < now() - interval '1 hour'",
  );
  if (!billingConfigured() && !storeBillingConfigured()) return;
  const config = billingConfig();
  if (storeBillingConfigured()) await scheduleStoreMaintenance();
  await getPool().query(
    `DELETE FROM billing_events e WHERE e.received_at<now()-interval '90 days' AND e.status IN ('processed','ignored') AND NOT EXISTS(SELECT 1 FROM billing_tasks t WHERE t.target_id=e.id AND t.state<>'complete')`,
  );
  await getPool().query(
    `DELETE FROM billing_tasks WHERE state='complete' AND updated_at<now()-interval '90 days'`,
  );
  if (!billingConfigured()) return;
  await getPool().query(
    `INSERT INTO billing_tasks (id,kind,business_key,state,next_attempt_at,created_at,updated_at) VALUES ($1,'daily_reconciliation',$2,'pending',now(),now(),now()) ON CONFLICT (business_key) DO NOTHING`,
    [
      randomUUID(),
      `${config.environment}:${config.accountId}:daily:${new Date().toISOString().slice(0, 10)}`,
    ],
  );
  // Local direction also recovers objects whose notifications were never delivered.
  const orders = await getPool().query<{ id: string }>(
    `SELECT o.id FROM billing_orders o JOIN billing_accounts a ON a.id=o.billing_account_id WHERE o.status='pending' AND a.environment=$1 AND a.provider_account_id=$2`,
    [config.environment, config.accountId],
  );
  for (const row of orders.rows) await enqueue('order', row.id);
  const subscriptions = await getPool().query<{ id: string }>(
    `SELECT s.id FROM billing_subscriptions s JOIN billing_accounts a ON a.id=s.billing_account_id WHERE a.environment=$1 AND a.provider_account_id=$2`,
    [config.environment, config.accountId],
  );
  for (const row of subscriptions.rows) await enqueue('subscription', row.id);
  for (const kind of ['refund', 'dispute'] as const) {
    const rows = await getPool().query<{ id: string }>(
      `SELECT id FROM billing_${kind === 'refund' ? 'refunds' : 'disputes'} WHERE environment=$1 AND provider_account_id=$2`,
      [config.environment, config.accountId],
    );
    for (const row of rows.rows) await enqueue(kind, row.id);
  }
}
export function installBillingWorker(app: FastifyInstance): void {
  let runner: ReconciliationRunner | null = null;
  let maintenance: ReturnType<typeof setInterval> | null = null;
  let sweep: Promise<void> | null = null;
  const onFailure = () =>
    logServerEvent('warn', { eventName: 'billing.reconciliation.failed', retryable: true });
  const maintain = () => {
    sweep ??= scheduleMaintenance()
      .catch(onFailure)
      .finally(() => {
        sweep = null;
      });
  };
  app.addHook('onReady', async () => {
    const enabled = billingConfigured() || storeBillingConfigured();
    if (enabled) {
      runner = await startReconciliationRunner<Claim>({
        runtime: nodeBillingRuntime,
        intervalMs: 2000,
        leaseMs: 5 * 60_000,
        batchSize: 8,
        failureThreshold: 3,
        onFailure,
        claims: {
          claim: async (input) =>
            // Readiness probes the database without leasing tasks. The first
            // interval starts provider work with the normal batch and lease limits.
            (
              await claimTasks(
                runner ? input.limit : 0,
                input.leaseToken,
                input.now,
                input.leaseExpiresAt,
              )
            ).map((task) => ({ ...task, leaseToken: task.lease_token })),
          release: async () => undefined,
        },
        processor: {
          reconcile: async (task) => {
            try {
              const complete = await processBillingTask(task);
              await finishTask(task, !complete);
              return complete ? 'complete' : 'retry';
            } catch (error) {
              await finishTask(
                task,
                true,
                error instanceof StoreAttentionError
                  ? error.reason
                  : error instanceof BillingError && error.code === 'conflict'
                    ? 'lease_lost'
                    : 'provider_unavailable',
              );
              throw error;
            }
          },
        },
      });
    }
    maintenance = setInterval(maintain, 15 * 60_000);
    maintenance.unref();
    if (enabled) maintain();
  });
  app.addHook('onClose', async () => {
    if (maintenance) clearInterval(maintenance);
    await Promise.all([runner?.stop(), sweep]);
  });
}
