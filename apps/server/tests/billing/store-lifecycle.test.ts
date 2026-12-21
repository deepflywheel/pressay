import { reviewProductionFixture } from '../helpers/review-accounts.js';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests, withTransaction } from '../../src/platform/db/database.js';
import {
  configureBillingFixture,
  billingUser,
  acceptance,
  billingTestConfig,
  fakeProvider,
  prepareMonthlyStripePayment,
} from './fixture.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import { configureBilling } from '../../src/modules/billing/runtime.js';
import {
  prepareStorePurchase,
  storeContext,
  storePurchaseView,
  ingestStoreEvent,
  reconcileStorePurchases,
  ensureStoreAccount,
  recordStorePurchaseOutcome,
  storeSubscriptionViews,
  enqueueStoreAccount,
  storeAccountForTask,
} from '../../src/modules/billing/store-repository.js';
import { claimTasks, finishTask, prepareOrder, one } from '../../src/modules/billing/repository.js';
import {
  processStoreAccount,
  exportStripeSubscription,
} from '../../src/modules/billing/store-service.js';
import { scheduleStoreMaintenance } from '../../src/modules/billing/maintenance.js';
import { executeBillingOperation } from '../../src/modules/billing/operations.js';
import { processBillingTask, installBillingWorker } from '../../src/modules/billing/worker.js';
import { settlePayment } from '../../src/modules/billing/settlement.js';
import { createAuthService } from '../../src/modules/auth/service.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import type { StoreProvider, StoreSubscription } from '../../src/modules/billing/store-model.js';
let database: EmbeddedPostgresDatabase;
const config = {
  projectId: 'proj_pressay',
  secretKey: 'sk_test_fixture',
  webhookAuthorization: 'a'.repeat(32),
  webhookSigningSecret: 's'.repeat(32),
  appleAppId: 'app_apple',
  applePublicKey: 'appl_fixture',
  appleEnabled: true,
  googleAppId: 'app_google',
  googlePackageName: 'com.deepflywheel.pressay',
  googlePublicKey: 'goog_fixture',
  googleEnabled: true,
  stripePublicKey: 'strp_fixture',
  reviewSandboxEnabled: false,
};
let provider: StoreProvider;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
}, 30000);
afterAll(async () => {
  __setPoolForTests(null);
  await database?.stop();
});
beforeEach(async () => {
  await database.pool.query('TRUNCATE billing_accounts,billing_tasks,billing_events,users CASCADE');
  await database.pool.query('DELETE FROM billing_metrics');
  configureBillingFixture(fakeProvider());
  provider = {
    event: vi.fn(),
    subscriptions: vi.fn(async () => []),
    importStripe: vi.fn(async () => {}),
  };
  configureStoreBilling(config, provider);
  vi.stubEnv('PRESSAY_REVENUECAT_PROJECT_ID', config.projectId);
  vi.stubEnv('PRESSAY_REVENUECAT_SECRET_KEY', config.secretKey);
  vi.stubEnv('PRESSAY_REVENUECAT_WEBHOOK_AUTHORIZATION', config.webhookAuthorization);
  vi.stubEnv('PRESSAY_REVENUECAT_WEBHOOK_SIGNING_SECRET', config.webhookSigningSecret);
  resetServerEnvForTests();
});
afterEach(() => vi.unstubAllEnvs());
const body = () => ({
  requestId: randomUUID(),
  store: 'apple' as const,
  productId: 'pressay_pro_monthly_v1',
  basePlanId: null,
  subscriptionId: null,
  acceptance,
});
async function currentTask(id: string) {
  const tasks = await claimTasks(
    100,
    randomUUID(),
    new Date(Date.now() + 1),
    new Date(Date.now() + 300000),
  );
  const task = tasks.find((t) => t.target_id === id);
  expect(task).toBeDefined();
  return task!;
}
async function subscription(user: string): Promise<StoreSubscription> {
  const context = await storeContext(user, 'apple');
  const start = new Date(Date.now() + 50);
  const end = new Date(start.getTime() + 86400000);
  return {
    id: 'sub1',
    originalId: 'tx1',
    appId: 'app_apple',
    store: 'apple',
    environment: 'sandbox',
    appUserId: context.appUserId,
    originalAppUserId: context.appUserId,
    productId: 'pressay_pro_monthly_v1',
    basePlanId: null,
    interval: 'month',
    state: 'active',
    autoRenews: true,
    startsAt: start,
    endsAt: end,
    accessExpiresAt: end,
    pendingProductId: null,
    pendingBasePlanId: null,
    transactions: [
      {
        id: 'tx1',
        productId: 'pressay_pro_monthly_v1',
        basePlanId: null,
        interval: 'month',
        purchasedAt: start,
        expiresAt: end,
        effectiveExpiresAt: end,
        paid: true,
      },
    ],
  };
}
describe('store durable lifecycle', () => {
  it('新购持有账户行时，商店收敛不能先占任务租约造成死锁', async () => {
    const user = await billingUser();
    const account = await withTransaction((db) => ensureStoreAccount(user, db));
    await enqueueStoreAccount(account.id);
    const task = await currentTask(account.id);
    const frontend = await database.pool.connect();
    const worker = await database.pool.connect();
    let processing: Promise<{ row?: { id: string }; error?: unknown }> | undefined;
    try {
      await frontend.query('BEGIN');
      await worker.query('BEGIN');
      await frontend.query("SET LOCAL lock_timeout='3s'");
      await worker.query("SET LOCAL lock_timeout='3s'");
      await ensureStoreAccount(user, frontend);
      const pid = (await worker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      processing = storeAccountForTask(account.id, task, worker).then(
        (row) => ({ row }),
        (error) => ({ error }),
      );
      await vi.waitFor(
        async () => {
          const waiting = await database.pool.query<{ wait_event_type: string }>(
            'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
            [pid],
          );
          expect(waiting.rows[0]?.wait_event_type).toBe('Lock');
        },
        { timeout: 2_000, interval: 20 },
      );
      await enqueueStoreAccount(account.id, frontend);
      await frontend.query('COMMIT');
      const result = await processing;
      if (result.error) throw result.error;

      expect(result.row?.id).toBe(account.id);

      await worker.query('COMMIT');
    } finally {
      await Promise.allSettled([frontend.query('ROLLBACK'), worker.query('ROLLBACK')]);
      await processing;
      frontend.release();
      worker.release();
    }
  });
  it.each([
    ['purchase', 'during_query'],
    ['refund', 'during_query'],
    ['purchase', 'before_finish'],
    ['refund', 'before_finish'],
  ] as const)(
    'pressay-rf-2026-11-07-2 新的 %s 在 %s 到达时，下一轮工作任务完成对账',
    async (kind, arrival) => {
      const user = await billingUser();
      const remote = await subscription(user);
      remote.startsAt = new Date(Date.now() - 3600_000);
      remote.transactions[0]!.purchasedAt = remote.startsAt;
      const account = (
        await database.pool.query<{ id: string }>(
          'SELECT id FROM billing_accounts WHERE user_id=$1',
          [user],
        )
      ).rows[0]!;
      let facts: StoreSubscription[] = kind === 'refund' ? [remote] : [];
      vi.mocked(provider.subscriptions).mockImplementation(async () => structuredClone(facts));
      if (kind === 'refund') {
        await reconcileStorePurchases(user);
        const initial = await currentTask(account.id);
        await processStoreAccount(account.id, initial);
        await finishTask(initial, false);
        expect((await readPaidEntitlement(user)).active).toBe(true);
      }
      await reconcileStorePurchases(user);
      const task = await currentTask(account.id);
      let release!: () => void;
      let queryReached!: () => void;
      const reached = new Promise<void>((resolve) => {
        queryReached = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(provider.subscriptions).mockImplementationOnce(async () => {
        const snapshot = structuredClone(facts);
        queryReached();
        await gate;
        return snapshot;
      });
      const processing = processStoreAccount(account.id, task);
      await reached;
      if (arrival === 'before_finish') {
        release();
        await processing;
      }
      if (kind === 'purchase') facts = [remote];
      else {
        const revoked = structuredClone(remote);
        revoked.state = 'revoked';
        revoked.autoRenews = false;
        revoked.accessExpiresAt = remote.startsAt;
        revoked.transactions[0]!.effectiveExpiresAt = remote.startsAt;
        facts = [revoked];
      }
      try {
        await ingestStoreEvent(
          {
            id: 'new-event',
            type: kind === 'purchase' ? 'INITIAL_PURCHASE' : 'CANCELLATION',
            appId: 'app_apple',
            environment: 'sandbox',
            appUserIds: [remote.appUserId],
            createdAt: new Date(),
            ignored: false,
          },
          Buffer.from('new-event'),
        );
        // Waking up does not allow for the seizure of existing leases, resulting in the same account being concurrently claimed by another worker.
        const concurrent = await claimTasks(
          100,
          randomUUID(),
          new Date(),
          new Date(Date.now() + 300000),
        );
        expect(concurrent.some((candidate) => candidate.id === task.id)).toBe(false);
      } finally {
        release();
        await processing;
      }
      await finishTask(task, false);
      const events = await database.pool.query<{ status: string }>(
        "SELECT status FROM billing_events WHERE provider_event_id='new-event'",
      );
      expect(events.rows[0]!.status).toBe('accepted');
      expect((await readPaidEntitlement(user)).active).toBe(kind === 'refund');
      // Without relying on maintenance scans, repeated notifications, restarts, or user refreshes, the next round of work for this account can be obtained directly.
      const next = await currentTask(account.id);
      await processStoreAccount(account.id, next);
      await finishTask(next, false);
      expect((await readPaidEntitlement(user)).active).toBe(kind === 'purchase');
      expect(
        (
          await database.pool.query(
            "SELECT status FROM billing_events WHERE provider_event_id='new-event'",
          )
        ).rows[0].status,
      ).toBe('processed');

      const completed = await claimTasks(
        100,
        randomUUID(),
        new Date(),
        new Date(Date.now() + 300000),
      );
      expect(completed.some((candidate) => candidate.id === task.id)).toBe(false);
    },
  );
  it('[billing.store-intent-account-isolation] 上下文具有随机稳定特性；同时重播共享一个意图；横跨账号和有效载荷重放失败', async () => {
    const user = await billingUser();
    const first = await storeContext(user, 'apple');
    expect(first.appUserId).not.toBe(user);
    expect((await storeContext(user, 'google_play')).appUserId).toBe(first.appUserId);

    const b = body();

    const results = await Promise.all([
      prepareStorePurchase(user, b),
      prepareStorePurchase(user, b),
    ]);
    expect(results[0]!.id).toBe(results[1]!.id);
    await expect(
      prepareStorePurchase(user, { ...b, productId: 'pressay_pro_yearly_v1' }),
    ).rejects.toThrow();
    await expect(storePurchaseView(results[0]!.id, await billingUser())).rejects.toThrow();
    await expect(
      prepareOrder(
        user,
        { requestId: randomUUID(), offerId: 'pressay_pro_monthly_usd_v2', acceptance },
        { productId: 'prod', priceId: 'price', taxCode: 'txcd_test' },
      ),
    ).rejects.toThrow();
    expect((await readPaidEntitlement(user)).active).toBe(false);
  });
  it('[billing.store-paid-atomic] 校验了事务创建了一个赠款和计数器；延迟的重复不重复；退款和逆转附件调整', async () => {
    const user = await billingUser();
    const purchase = await prepareStorePurchase(user, body());
    const remote = await subscription(user);
    remote.transactions[0]!.purchasedAt = new Date(Date.now() - 1000);
    remote.startsAt = remote.transactions[0]!.purchasedAt;
    const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
      user,
    ]))!;
    provider.subscriptions = vi.fn(async () => [remote]);
    await database.pool.query(
      "UPDATE billing_store_orders SET accepted_at=now()-interval '1 minute' WHERE id=$1",
      [purchase.id],
    );
    let task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await readPaidEntitlement(user)).active).toBe(true);
    expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');

    await reconcileStorePurchases(user);
    task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
      '1',
    );
    expect(
      (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0]
        .n,
    ).toBe('1');

    remote.transactions[0]!.paid = false;
    remote.transactions[0]!.effectiveExpiresAt = remote.transactions[0]!.purchasedAt;
    await reconcileStorePurchases(user);
    task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await readPaidEntitlement(user)).active).toBe(false);

    remote.transactions[0]!.effectiveExpiresAt = remote.transactions[0]!.expiresAt;
    remote.transactions[0]!.paid = true;
    await reconcileStorePurchases(user);
    task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await readPaidEntitlement(user)).active).toBe(true);
    expect(
      (
        await database.pool.query('SELECT kind FROM billing_adjustments ORDER BY created_at')
      ).rows.map((r) => r.kind),
    ).toEqual(['revoke', 'restore']);

    remote.transactions[0]!.effectiveExpiresAt = remote.transactions[0]!.purchasedAt;
    for (let replay = 0; replay < 2; replay++) {
      await reconcileStorePurchases(user);
      task = await currentTask(account.id);
      await processStoreAccount(account.id, task);
      await finishTask(task, false);
    }

    expect((await readPaidEntitlement(user)).active).toBe(false);
    expect(
      (
        await database.pool.query('SELECT kind FROM billing_adjustments ORDER BY created_at')
      ).rows.map((r) => r.kind),
    ).toEqual(['revoke', 'restore', 'revoke']);
  });
  it('[billing.store-event-atomic] 重复通知恢复任务，相矛盾的文摘卷回滚，未知身份持续关注', async () => {
    const user = await billingUser();
    const c = await storeContext(user, 'apple');
    const e = {
      id: 'ev1',
      type: 'RENEWAL',
      appId: 'app_apple',
      environment: 'sandbox' as const,
      appUserIds: [c.appUserId],
      createdAt: new Date(),
      ignored: false,
    };
    await ingestStoreEvent(e, Buffer.from('first'));
    await ingestStoreEvent(e, Buffer.from('first'));
    await expect(ingestStoreEvent(e, Buffer.from('different'))).rejects.toThrow();
    expect((await database.pool.query('SELECT count(*) n FROM billing_events')).rows[0].n).toBe(
      '1',
    );
    expect((await database.pool.query('SELECT count(*) n FROM billing_tasks')).rows[0].n).toBe('1');

    await ingestStoreEvent(
      { ...e, id: 'unknown', appUserIds: ['anonymous'] },
      Buffer.from('unknown'),
    );
    expect(
      (
        await database.pool.query(
          "SELECT state FROM billing_tasks WHERE kind='store_reconciliation'",
        )
      ).rows[0].state,
    ).toBe('attention');
  });
  it('[billing.store-disabled-recovery]使新采购失效，保留了上下文、对账和事先请求；没有仅给予有效地位', async () => {
    const user = await billingUser();
    const b = body();
    const purchase = await prepareStorePurchase(user, b);
    const remote = await subscription(user);
    remote.transactions = [];
    provider.subscriptions = vi.fn(async () => [remote]);
    configureStoreBilling({ ...config, appleEnabled: false }, provider);

    expect((await storeContext(user, 'apple')).canPurchase).toBe(false);
    expect((await prepareStorePurchase(user, b)).id).toBe(purchase.id);
    await expect(prepareStorePurchase(user, body())).rejects.toThrow();

    const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
      user,
    ]))!;
    await reconcileStorePurchases(user);
    await processStoreAccount(account.id, await currentTask(account.id));
    expect((await readPaidEntitlement(user)).active).toBe(false);
  });
  it('[billing.store-environment-identity] iOS 审核购买生效后，Play 审核账户和普通账户仍为 Free', async () => {
    await verifyReviewPurchaseIsolation('apple');
  });

  it('Play 审核购买生效后，iOS 审核账户和普通账户仍为 Free', async () => {
    await verifyReviewPurchaseIsolation('google_play');
  });

  async function verifyReviewPurchaseIsolation(store: 'apple' | 'google_play') {
    configureBilling({ ...billingTestConfig, environment: 'live' }, fakeProvider());
    configureStoreBilling({ ...config, reviewSandboxEnabled: true }, provider);
    for (const [name, value] of Object.entries(reviewProductionFixture)) vi.stubEnv(name, value);
    const user = await billingUser();
    const ios = (
      await userRepository.findOrCreateByEmail(reviewProductionFixture.PRESSAY_IOS_REVIEW_EMAIL)
    ).id;
    const play = (
      await userRepository.findOrCreateByEmail(reviewProductionFixture.PRESSAY_PLAY_REVIEW_EMAIL)
    ).id;
    const [review, otherReview] = store === 'apple' ? [ios, play] : [play, ios];
    vi.stubEnv('PRESSAY_STRIPE_ENVIRONMENT', 'live');
    vi.stubEnv('PRESSAY_STRIPE_SECRET_KEY', 'sk_live_fixture');
    resetServerEnvForTests();
    const ordinary = await withTransaction((db) => ensureStoreAccount(user, db));
    const isolated = await withTransaction((db) => ensureStoreAccount(review, db));
    const otherAccount = await withTransaction((db) => ensureStoreAccount(otherReview, db));
    expect(otherAccount.environment).toBe('sandbox');
    expect(otherAccount.revenuecat_app_user_id).not.toBe(isolated.revenuecat_app_user_id);
    expect(ordinary.environment).toBe('live');
    expect(isolated.environment).toBe('sandbox');
    expect(ordinary.revenuecat_app_user_id).not.toBe(isolated.revenuecat_app_user_id);
    const remote = await subscription(user);
    provider.subscriptions = vi.fn(async () => [remote]);
    await reconcileStorePurchases(user);
    const task = await currentTask(ordinary.id);
    await expect(processStoreAccount(ordinary.id, task)).rejects.toThrow();
    expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
      '0',
    );
    const reviewRemote = await subscription(review);
    if (store === 'google_play') {
      reviewRemote.store = store;
      reviewRemote.appId = config.googleAppId;
      reviewRemote.productId = 'pressay_pro';
      reviewRemote.basePlanId = 'monthly';
      reviewRemote.transactions[0]!.productId = reviewRemote.productId;
      reviewRemote.transactions[0]!.basePlanId = reviewRemote.basePlanId;
    }
    reviewRemote.transactions[0]!.purchasedAt = new Date(Date.now() - 1000);
    reviewRemote.startsAt = reviewRemote.transactions[0]!.purchasedAt;
    provider.subscriptions = vi.fn(async () => [reviewRemote]);
    await reconcileStorePurchases(review);
    await processStoreAccount(isolated.id, await currentTask(isolated.id));
    expect((await readPaidEntitlement(review)).active).toBe(true);
    expect((await readPaidEntitlement(otherReview)).active).toBe(false);
    expect((await readPaidEntitlement(user)).active).toBe(false);
    expect((await database.pool.query('SELECT environment FROM billing_metrics')).rows).toEqual([
      { environment: 'sandbox' },
    ]);
  }
});

it('[billing.store-pending-outcome] 开始生存准备过期，取消许可新的意图，未知的遗迹被屏蔽，结果为账号范围', async () => {
  const user = await billingUser();
  const p = await prepareStorePurchase(user, body());
  await recordStorePurchaseOutcome(user, p.id, 'started');
  await database.pool.query(
    "UPDATE billing_store_orders SET expires_at=now()-interval '1 hour' WHERE id=$1",
    [p.id],
  );
  expect((await storePurchaseView(p.id, user)).state).toBe('pending');
  await expect(prepareStorePurchase(user, body())).rejects.toThrow();
  await expect(
    recordStorePurchaseOutcome(await billingUser(), p.id, 'cancelled'),
  ).rejects.toThrow();

  await recordStorePurchaseOutcome(user, p.id, 'cancelled');
  const next = await prepareStorePurchase(user, body());
  expect(next.id).not.toBe(p.id);

  await recordStorePurchaseOutcome(user, next.id, 'unknown');
  await expect(prepareStorePurchase(user, body())).rejects.toThrow();
});
it.each(['monthly', 'yearly'])(
  '[billing.google-pending-intent] Google pending 不恢复已取消的 %s 购买意图',
  async (cancelledBasePlan) => {
    const user = await billingUser();
    const cancelled = await prepareStorePurchase(user, {
      ...body(),
      store: 'google_play',
      productId: 'pressay_pro',
      basePlanId: cancelledBasePlan,
    });
    await recordStorePurchaseOutcome(user, cancelled.id, 'started');
    await recordStorePurchaseOutcome(user, cancelled.id, 'cancelled');
    const prepared = await prepareStorePurchase(user, {
      ...body(),
      store: 'google_play',
      productId: 'pressay_pro',
      basePlanId: 'monthly',
    });
    const remote = await subscription(user);
    Object.assign(remote, {
      store: 'google_play',
      appId: 'app_google',
      productId: 'pressay_pro',
      basePlanId: 'monthly',
      state: 'pending',
      startsAt: new Date(),
      accessExpiresAt: null,
      transactions: [],
    });
    provider.subscriptions = vi.fn(async () => [remote]);
    await reconcileStorePurchases(user);
    const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
      user,
    ]))!;
    const task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await storePurchaseView(cancelled.id, user)).state).toBe('expired');
    expect((await storePurchaseView(prepared.id, user)).state).toBe('pending');
  },
);
it('Google 拒付后成功重试及重放只完成第二笔意图', async () => {
  const user = await billingUser();
  const request = {
    ...body(),
    store: 'google_play' as const,
    productId: 'pressay_pro',
    basePlanId: 'monthly',
  };
  const declined = await prepareStorePurchase(user, request);
  await recordStorePurchaseOutcome(user, declined.id, 'started');
  await recordStorePurchaseOutcome(user, declined.id, 'cancelled');
  const retry = await prepareStorePurchase(user, { ...request, requestId: randomUUID() });
  await recordStorePurchaseOutcome(user, retry.id, 'started');
  const remote = await subscription(user);
  Object.assign(remote, {
    store: 'google_play',
    appId: 'app_google',
    productId: request.productId,
    basePlanId: request.basePlanId,
  });
  Object.assign(remote.transactions[0]!, {
    productId: request.productId,
    basePlanId: request.basePlanId,
    purchasedAt: new Date(Date.now() + 100),
  });
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  for (let run = 0; run < 2; run++) {
    await reconcileStorePurchases(user);
    const task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
  }

  expect((await storePurchaseView(declined.id, user)).state).toBe('expired');
  expect((await storePurchaseView(retry.id, user)).state).toBe('fulfilled');
});

it('[billing.store-transfer-history] 主动所有权拒绝交叉账号恢复；过期历史保留在原所有人手中，从未两次计算', async () => {
  const original = await billingUser();
  const other = await billingUser();
  const remote = await subscription(original);
  remote.transactions[0]!.purchasedAt = new Date(Date.now() - 2000);
  remote.startsAt = remote.transactions[0]!.purchasedAt;
  await reconcileStorePurchases(original);
  provider.subscriptions = vi.fn(async () => [remote]);
  const originalAccount = (await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [original],
  ))!;
  let task = await currentTask(originalAccount.id);
  await processStoreAccount(originalAccount.id, task);
  await finishTask(task, false);
  const nextContext = await storeContext(other, 'apple');
  remote.appUserId = nextContext.appUserId;
  await reconcileStorePurchases(other);
  const nextAccount = (await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [other],
  ))!;
  task = await currentTask(nextAccount.id);

  await expect(processStoreAccount(nextAccount.id, task)).rejects.toThrow();

  await finishTask(task, true, 'reference_mismatch');
  expect((await readPaidEntitlement(other)).active).toBe(false);

  await database.pool.query(
    "UPDATE billing_store_subscriptions SET access_expires_at=now()-interval '1 second' WHERE billing_account_id=$1",
    [originalAccount.id],
  );
  await database.pool.query(
    "UPDATE billing_tasks SET state='pending',next_attempt_at=now() WHERE target_id=$1",
    [nextAccount.id],
  );
  task = await currentTask(nextAccount.id);

  await expect(processStoreAccount(nextAccount.id, task)).rejects.toThrow();

  await finishTask(task, false);
  // A stale subscription projection cannot transfer a still-active historical grant.
  remote.appUserId = remote.originalAppUserId;
  remote.accessExpiresAt = null;
  remote.state = 'expired';
  remote.transactions[0]!.effectiveExpiresAt = remote.transactions[0]!.purchasedAt;
  await reconcileStorePurchases(original);
  task = await currentTask(originalAccount.id);
  await processStoreAccount(originalAccount.id, task);
  await finishTask(task, false);
  remote.appUserId = nextContext.appUserId;
  await reconcileStorePurchases(other);
  task = await currentTask(nextAccount.id);

  await processStoreAccount(nextAccount.id, task);
  expect(
    (await database.pool.query('SELECT billing_account_id FROM billing_store_transactions')).rows,
  ).toEqual([{ billing_account_id: originalAccount.id }]);
  expect((await readPaidEntitlement(other)).active).toBe(false);
  expect(
    (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0].n,
  ).toBe('1');
});
it('[billing.store-late-deleted-grant] 删除账号保留不可更改的财务历史；延迟更新无法恢复或授权新建账号', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  await database.pool.query(
    'UPDATE billing_accounts SET user_id=NULL,detached_at=now(),deleting=true WHERE id=$1',
    [account.id],
  );
  await database.pool.query('DELETE FROM users WHERE id=$1', [user]);
  provider.subscriptions = vi.fn(async () => [remote]);
  await ingestStoreEvent(
    {
      id: 'late',
      type: 'RENEWAL',
      appId: 'app_apple',
      environment: 'sandbox',
      appUserIds: [remote.appUserId],
      createdAt: new Date(),
      ignored: false,
    },
    Buffer.from('late'),
  );
  await processStoreAccount(account.id, await currentTask(account.id));
  expect((await database.pool.query('SELECT count(*) n FROM users')).rows[0].n).toBe('0');
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('1');
  expect((await readPaidEntitlement(await billingUser())).active).toBe(false);
});
it('[billing.store-refund-cutoff] 原已付交易变为未付时撤销对应 grant 并支持恢复', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  remote.transactions[0]!.purchasedAt = new Date(Date.now() - 1000);
  remote.startsAt = remote.transactions[0]!.purchasedAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  async function synchronize() {
    await reconcileStorePurchases(user);
    const task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
  }

  await synchronize();
  expect((await readPaidEntitlement(user)).active).toBe(true);

  remote.transactions[0]!.paid = false;

  await synchronize();
  expect((await readPaidEntitlement(user)).active).toBe(false);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('1');

  remote.transactions[0]!.paid = true;

  await synchronize();
  expect((await readPaidEntitlement(user)).active).toBe(true);
  expect(
    (
      await database.pool.query('SELECT kind FROM billing_adjustments ORDER BY created_at')
    ).rows.map((row) => row.kind),
  ).toEqual(['revoke', 'restore']);
});
it('[billing.google-revocation-cutoff] Google 核验撤销缩短截止时保留原始已付区间', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  const start = new Date(Date.now() - 5000);
  const originalEnd = new Date(Date.now() + 86400000);
  Object.assign(remote, {
    store: 'google_play',
    appId: 'app_google',
    productId: 'pressay_pro',
    basePlanId: 'monthly',
    startsAt: start,
    endsAt: originalEnd,
    accessExpiresAt: originalEnd,
  });
  Object.assign(remote.transactions[0]!, {
    productId: 'pressay_pro',
    basePlanId: 'monthly',
    purchasedAt: start,
    expiresAt: originalEnd,
    effectiveExpiresAt: originalEnd,
  });
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  async function synchronize() {
    await reconcileStorePurchases(user);
    const task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
  }

  await synchronize();
  expect((await readPaidEntitlement(user)).active).toBe(true);

  const cutoff = new Date(Date.now() - 1000);
  Object.assign(remote, {
    state: 'expired',
    autoRenews: false,
    endsAt: cutoff,
    accessExpiresAt: null,
  });
  Object.assign(remote.transactions[0]!, { expiresAt: cutoff, effectiveExpiresAt: cutoff });

  await synchronize();
  expect((await readPaidEntitlement(user)).active).toBe(false);

  const transaction = (await database.pool.query('SELECT ends_at FROM billing_store_transactions'))
    .rows[0];

  expect(transaction.ends_at).toEqual(originalEnd);
  expect(
    (await database.pool.query('SELECT kind,effective_at FROM billing_adjustments')).rows,
  ).toEqual([{ kind: 'truncate', effective_at: cutoff }]);
});
it.each([true, false])(
  '[billing.google-replacement-credit] Google 零收入替换仅在变更意图有效时承接原已付权益（%s）',
  async (validIntent) => {
    const user = await billingUser();
    const original = await subscription(user);
    const start = new Date(Date.now() - 5000);
    const end = new Date(Date.now() + 86400000);
    Object.assign(original, {
      store: 'google_play',
      appId: 'app_google',
      productId: 'pressay_pro',
      basePlanId: 'monthly',
      startsAt: start,
      endsAt: end,
      accessExpiresAt: end,
    });
    Object.assign(original.transactions[0]!, {
      productId: 'pressay_pro',
      basePlanId: 'monthly',
      purchasedAt: start,
      expiresAt: end,
      effectiveExpiresAt: end,
    });
    let facts = [original];
    provider.subscriptions = vi.fn(async () => structuredClone(facts));
    const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
      user,
    ]))!;
    async function synchronize() {
      await reconcileStorePurchases(user);
      const task = await currentTask(account.id);
      await processStoreAccount(account.id, task);
      await finishTask(task, false);
    }
    await synchronize();
    const local = (await one<{ id: string }>(
      'SELECT id FROM billing_store_subscriptions WHERE billing_account_id=$1',
      [account.id],
    ))!;
    const purchase = await prepareStorePurchase(user, {
      ...body(),
      store: 'google_play',
      productId: 'pressay_pro',
      basePlanId: 'yearly',
      subscriptionId: local.id,
    });
    await recordStorePurchaseOutcome(user, purchase.id, 'started');
    if (!validIntent) await recordStorePurchaseOutcome(user, purchase.id, 'cancelled');
    const changedAt = new Date();
    const creditEnd = new Date(end.getTime() + 500);
    let target: StoreSubscription = {
      ...structuredClone(original),
      id: 'new-sub',
      originalId: 'new-root',
      originalAppUserId: 'anonymous-before-replacement',
      basePlanId: 'yearly',
      interval: 'year',
      startsAt: changedAt,
      endsAt: creditEnd,
      accessExpiresAt: creditEnd,
      transactions: [
        {
          id: 'new-root',
          productId: 'pressay_pro',
          basePlanId: 'yearly',
          interval: 'year',
          purchasedAt: changedAt,
          expiresAt: creditEnd,
          effectiveExpiresAt: creditEnd,
          paid: false,
        },
      ],
    };
    Object.assign(original, {
      state: 'expired',
      autoRenews: false,
      endsAt: changedAt,
      accessExpiresAt: null,
    });
    Object.assign(original.transactions[0]!, {
      expiresAt: changedAt,
      effectiveExpiresAt: changedAt,
    });
    facts = [target, original];
    await synchronize();
    await synchronize();
    expect((await readPaidEntitlement(user)).active).toBe(validIntent);
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
    ).toBe('1');
    expect(
      (
        await database.pool.query(
          "SELECT count(*) n FROM billing_grants WHERE basis='store_extension'",
        )
      ).rows[0].n,
    ).toBe(validIntent ? '1' : '0');
    expect(
      (
        await database.pool.query('SELECT yearly_pro_counted FROM billing_accounts WHERE id=$1', [
          account.id,
        ])
      ).rows[0].yearly_pro_counted,
    ).toBe(false);
    expect((await storePurchaseView(purchase.id, user)).state).toBe(
      validIntent ? 'fulfilled' : 'expired',
    );

    if (!validIntent) return;

    expect(
      (
        await database.pool.query(
          "SELECT count(*) n FROM billing_store_subscriptions WHERE status='active'",
        )
      ).rows[0].n,
    ).toBe('1');

    await database.pool.query(
      "UPDATE billing_store_orders SET updated_at=now()-interval '100 days' WHERE id=$1",
      [purchase.id],
    );
    await scheduleStoreMaintenance();
    expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');

    original.transactions[0]!.paid = false;

    await synchronize();
    expect((await readPaidEntitlement(user)).active).toBe(false);

    original.transactions[0]!.paid = true;

    await synchronize();
    expect((await readPaidEntitlement(user)).active).toBe(true);

    let finalPurchase = purchase;
    for (const basePlan of ['monthly', 'yearly'] as const) {
      const source = target;
      const sourceLocal = (await one<{ id: string }>(
        'SELECT id FROM billing_store_subscriptions WHERE provider_subscription_id=$1',
        [source.originalId],
      ))!;
      finalPurchase = await prepareStorePurchase(user, {
        ...body(),
        store: 'google_play',
        productId: 'pressay_pro',
        basePlanId: basePlan,
        subscriptionId: sourceLocal.id,
      });
      await recordStorePurchaseOutcome(user, finalPurchase.id, 'started');
      const switchedAt = new Date();
      Object.assign(source, {
        state: 'expired',
        autoRenews: false,
        endsAt: switchedAt,
        accessExpiresAt: null,
      });
      Object.assign(source.transactions[0]!, {
        expiresAt: switchedAt,
        effectiveExpiresAt: switchedAt,
      });
      const root = `replacement-${basePlan}`;
      target = {
        ...structuredClone(source),
        id: root,
        originalId: root,
        basePlanId: basePlan,
        interval: basePlan === 'monthly' ? 'month' : 'year',
        state: 'active',
        autoRenews: true,
        startsAt: switchedAt,
        endsAt: creditEnd,
        accessExpiresAt: creditEnd,
        transactions: [
          {
            id: root,
            productId: 'pressay_pro',
            basePlanId: basePlan,
            interval: basePlan === 'monthly' ? 'month' : 'year',
            purchasedAt: switchedAt,
            expiresAt: creditEnd,
            effectiveExpiresAt: creditEnd,
            paid: false,
          },
        ],
      };
      facts.push(target);
      await synchronize();
      expect((await readPaidEntitlement(user)).active).toBe(true);
      expect((await storePurchaseView(finalPurchase.id, user)).state).toBe('fulfilled');
      expect(
        (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
      ).toBe('1');
      expect(
        (
          await database.pool.query(
            "SELECT count(*) n FROM billing_store_subscriptions WHERE status='active'",
          )
        ).rows[0].n,
      ).toBe('1');
    }
    const paidStart = new Date(Date.now() + 10);
    const paidEnd = new Date(paidStart.getTime() + 31536000000);
    Object.assign(target, { startsAt: paidStart, endsAt: paidEnd, accessExpiresAt: paidEnd });
    target.transactions[0]!.expiresAt = paidStart;
    target.transactions[0]!.effectiveExpiresAt = paidStart;
    target.transactions.push({
      id: `${target.originalId}..0`,
      productId: 'pressay_pro',
      basePlanId: 'yearly',
      interval: 'year',
      purchasedAt: paidStart,
      expiresAt: paidEnd,
      effectiveExpiresAt: paidEnd,
      paid: true,
    });
    await synchronize();
    await synchronize();
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
    ).toBe('2');
    expect(
      (
        await database.pool.query(
          "SELECT count(*) n FROM billing_grants WHERE basis='store_transaction' AND ends_at=$1",
          [paidEnd],
        )
      ).rows[0].n,
    ).toBe('1');
    expect(
      (await one<{ transaction_id: string }>(
        'SELECT transaction_id FROM billing_store_orders WHERE id=$1',
        [finalPurchase.id],
      ))!.transaction_id,
    ).toBeTruthy();
    expect(
      (
        await database.pool.query(
          "SELECT ends_at FROM billing_grants WHERE basis='store_extension' ORDER BY created_at LIMIT 1",
        )
      ).rows[0].ends_at,
    ).toEqual(creditEnd);
  },
);

it('[billing.store-grace-is-not-payment] 已校验玩宽度过期无收入计数器；只保留临时间隔', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  remote.store = 'google_play';
  remote.appId = 'app_google';
  remote.productId = 'pressay_pro';
  remote.basePlanId = 'monthly';
  remote.state = 'grace';
  const tx = remote.transactions[0]!;
  tx.productId = 'pressay_pro';
  tx.basePlanId = 'monthly';
  tx.purchasedAt = new Date(Date.now() - 86400000);
  tx.expiresAt = new Date(Date.now() - 1000);
  tx.effectiveExpiresAt = new Date(Date.now() + 86400000);
  remote.startsAt = tx.purchasedAt;
  remote.endsAt = tx.expiresAt;
  remote.accessExpiresAt = tx.effectiveExpiresAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  let task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(true);
  expect(
    (await database.pool.query('SELECT basis FROM billing_grants ORDER BY created_at')).rows.map(
      (r) => r.basis,
    ),
  ).toEqual(['store_transaction', 'store_extension']);
  expect(
    (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0].n,
  ).toBe('1');

  remote.state = 'on_hold';
  remote.accessExpiresAt = null;
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(false);
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
  ).toBe('1');

  remote.state = 'grace';
  remote.accessExpiresAt = tx.effectiveExpiresAt;
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(true);

  remote.state = 'on_hold';
  remote.accessExpiresAt = null;
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(false);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
  expect(
    (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0].n,
  ).toBe('1');
});
it('[billing.store-lease-atomicity] 财务插入失败，倒转事务、赠款和计数；替换租赁围栏，残废工人', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  provider.subscriptions = vi.fn(async () => [remote]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  const task = await currentTask(account.id);
  await database.pool.query(
    `CREATE FUNCTION reject_store_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'store rollback'; END $$`,
  );
  await database.pool.query(
    'CREATE TRIGGER reject_store_grant BEFORE INSERT ON billing_grants FOR EACH ROW EXECUTE FUNCTION reject_store_grant()',
  );
  try {
    await expect(processStoreAccount(account.id, task)).rejects.toThrow('store rollback');
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
    ).toBe('0');
    expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
      '0',
    );
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_store_subscriptions')).rows[0].n,
    ).toBe('0');
    expect((await database.pool.query('SELECT count(*) n FROM billing_metrics')).rows[0].n).toBe(
      '0',
    );
  } finally {
    await database.pool.query('DROP TRIGGER reject_store_grant ON billing_grants');
    await database.pool.query('DROP FUNCTION reject_store_grant()');
  }

  await database.pool.query('UPDATE billing_tasks SET lease_token=$2 WHERE id=$1', [
    task.id,
    randomUUID(),
  ]);
  await expect(processStoreAccount(account.id, task)).rejects.toThrow();
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('0');
});

it('[billing.store-deferred-confirmation] 游戏替换需要确切的待定基本计划，且无需支付或赠款确认', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  remote.store = 'google_play';
  remote.appId = 'app_google';
  remote.productId = 'pressay_pro';
  remote.basePlanId = 'monthly';
  const tx = remote.transactions[0]!;
  tx.productId = 'pressay_pro';
  tx.basePlanId = 'monthly';
  tx.purchasedAt = new Date(Date.now() - 1000);
  remote.startsAt = tx.purchasedAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  let task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  const local = (await one<{ id: string }>(
    'SELECT id FROM billing_store_subscriptions WHERE billing_account_id=$1',
    [account.id],
  ))!;

  expect(
    (await storeContext(user, 'google_play')).account.storeSubscriptions?.[0]?.canSwitchInterval,
  ).toBe(true);

  const purchase = await prepareStorePurchase(user, {
    ...body(),
    store: 'google_play',
    productId: 'pressay_pro',
    basePlanId: 'yearly',
    subscriptionId: local.id,
  });
  await recordStorePurchaseOutcome(user, purchase.id, 'started');
  expect(
    (await storeContext(user, 'google_play')).account.storeSubscriptions?.[0]?.canSwitchInterval,
  ).toBe(false);

  remote.pendingProductId = 'pressay_pro';
  remote.pendingBasePlanId = 'monthly';
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await storePurchaseView(purchase.id, user)).state).toBe('pending');

  remote.pendingBasePlanId = 'yearly';
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');
  expect(
    (
      await database.pool.query('SELECT transaction_id FROM billing_store_orders WHERE id=$1', [
        purchase.id,
      ])
    ).rows,
  ).toEqual([{ transaction_id: null }]);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('1');
  expect(
    (
      await database.pool.query(
        'SELECT monthly_pro_users_total,yearly_pro_users_total FROM billing_metrics',
      )
    ).rows,
  ).toEqual([{ monthly_pro_users_total: '1', yearly_pro_users_total: '0' }]);
});

it('[billing.store-stripe-export-isolation] 导出 Stripe 是可重试的，并且从不更改其赠款或创建仓库事务', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  await scheduleStoreMaintenance();
  const task = await currentTask(purchase.subscription.id);
  provider.importStripe = vi.fn(async () => {
    throw new Error('RevenueCat unavailable');
  });

  await expect(exportStripeSubscription(purchase.subscription.id, task)).rejects.toThrow(
    'RevenueCat unavailable',
  );

  const identity = (await one<{ revenuecat_app_user_id: string }>(
    'SELECT revenuecat_app_user_id FROM billing_accounts WHERE id=$1',
    [purchase.account.id],
  ))!;

  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
  ).toBe('0');

  provider.importStripe = vi.fn(async () => {});

  await exportStripeSubscription(purchase.subscription.id, task);
  expect(provider.importStripe).toHaveBeenCalledWith(
    identity.revenuecat_app_user_id,
    purchase.remote.id,
  );
  expect((await database.pool.query('SELECT basis FROM billing_grants')).rows).toEqual([
    { basis: 'payment' },
  ]);
});

it('[billing.store-account-deletion] 校验了 OTP 卸载了一个仅存的账号而不取消或需要外部订阅', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  const tx = remote.transactions[0]!;
  tx.purchasedAt = new Date(Date.now() - 1000);
  remote.startsAt = tx.purchasedAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  const task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  const identity = (await userRepository.findById(user))!;
  const session = await sessionRepository.create(user, 3600);
  const otp = await issueDeliveredChallengeToken(identity.email);
  expect(
    await createAuthService().confirmAccountDeletion({
      account: identity,
      challengeToken: otp.challengeToken,
      emailOtpCode: otp.code,
    }),
  ).toEqual({ ok: true, body: null });
  expect(await userRepository.findById(user)).toBeNull();
  expect(await sessionRepository.resolve(session.token)).toBeNull();
  expect(
    (
      await database.pool.query(
        'SELECT user_id,deletion_accepted_at,deletion_cleanup_confirmed_at FROM billing_accounts WHERE id=$1',
        [account.id],
      )
    ).rows,
  ).toEqual([
    {
      user_id: null,
      deletion_accepted_at: expect.any(Date),
      deletion_cleanup_confirmed_at: expect.any(Date),
    },
  ]);
  expect(
    (
      await database.pool.query(
        'SELECT count(*) n FROM billing_grants WHERE billing_account_id=$1',
        [account.id],
      )
    ).rows[0].n,
  ).toBe('1');
  expect(
    (
      await database.pool.query(
        'SELECT auto_renews FROM billing_store_subscriptions WHERE billing_account_id=$1',
        [account.id],
      )
    ).rows,
  ).toEqual([{ auto_renews: true }]);
});

it('[billing.store-event-rollback] 任务失败滚回同一事务中被接受的 Webhook 事件', async () => {
  const user = await billingUser();
  const context = await storeContext(user, 'apple');
  await database.pool.query(
    `CREATE FUNCTION reject_store_task() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'task rollback'; END $$`,
  );
  await database.pool.query(
    'CREATE TRIGGER reject_store_task BEFORE INSERT ON billing_tasks FOR EACH ROW EXECUTE FUNCTION reject_store_task()',
  );
  try {
    await expect(
      ingestStoreEvent(
        {
          id: 'rollback',
          type: 'RENEWAL',
          appId: 'app_apple',
          environment: 'sandbox',
          appUserIds: [context.appUserId],
          createdAt: new Date(),
          ignored: false,
        },
        Buffer.from('rollback'),
      ),
    ).rejects.toThrow('task rollback');
    expect((await database.pool.query('SELECT count(*) n FROM billing_events')).rows[0].n).toBe(
      '0',
    );
    expect((await database.pool.query('SELECT count(*) n FROM billing_tasks')).rows[0].n).toBe('0');
  } finally {
    await database.pool.query('DROP TRIGGER reject_store_task ON billing_tasks');
    await database.pool.query('DROP FUNCTION reject_store_task()');
  }
});

it('[billing.store-transfer-event-scope] 缺少应用或环境的转移事件为两个已知身份安排对账，且不重新绑定', async () => {
  const first = await billingUser();
  const second = await billingUser();
  const identities = [
    (await storeContext(first, 'apple')).appUserId,
    (await storeContext(second, 'apple')).appUserId,
  ];
  await ingestStoreEvent(
    {
      id: 'transfer',
      type: 'TRANSFER',
      appId: null,
      environment: null,
      appUserIds: identities,
      createdAt: new Date(),
      ignored: false,
    },
    Buffer.from('transfer'),
  );
  const rows = await database.pool.query(
    'SELECT user_id,revenuecat_app_user_id::text FROM billing_accounts ORDER BY user_id',
  );
  expect(rows.rows).toEqual(
    [
      { user_id: first, revenuecat_app_user_id: identities[0] },
      { user_id: second, revenuecat_app_user_id: identities[1] },
    ].sort((a, b) => a.user_id.localeCompare(b.user_id)),
  );
  expect(
    (await database.pool.query("SELECT count(*) n FROM billing_tasks WHERE kind='store_account'"))
      .rows[0].n,
  ).toBe('2');
});

it('[billing.store-transfer-event-evidence] 传输证据仅储存身份参考资料和有效载荷摘要', async () => {
  await ingestStoreEvent(
    {
      id: 'transfer',
      type: 'TRANSFER',
      appId: null,
      environment: null,
      appUserIds: ['old', 'new'],
      createdAt: new Date(),
      ignored: false,
    },
    Buffer.from('private receipt bytes'),
  );
  const row = (
    await database.pool.query(
      'SELECT provider,event_type,related_app_user_ids,payload_digest FROM billing_events',
    )
  ).rows[0];

  expect(row).toMatchObject({
    provider: 'revenuecat',
    event_type: 'TRANSFER',
    related_app_user_ids: ['old', 'new'],
  });
  expect(row.payload_digest).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(row)).not.toContain('private receipt');
});

it('[billing.store-ignored-event-durable] 被忽略的通知仍可查询，且不安排履约或写入权益', async () => {
  const user = await billingUser();
  const context = await storeContext(user, 'apple');
  for (const [id, type] of [
    ['test', 'TEST'],
    ['stripe', 'INITIAL_PURCHASE'],
    ['unknown', 'UNRECOGNIZED_EVENT'],
  ])
    await ingestStoreEvent(
      {
        id: id!,
        type: type!,
        appId: 'app_apple',
        environment: 'sandbox',
        appUserIds: [context.appUserId],
        createdAt: new Date(),
        ignored: true,
      },
      Buffer.from(id!),
    );

  expect((await database.pool.query('SELECT status FROM billing_events')).rows).toEqual([
    { status: 'ignored' },
    { status: 'ignored' },
    { status: 'ignored' },
  ]);
  expect((await database.pool.query('SELECT count(*) n FROM billing_tasks')).rows[0].n).toBe('0');
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('0');
});

it('[billing.store-late-expired-intent] 过期准备不会丢弃后来核实的已付款事务', async () => {
  const user = await billingUser();
  const purchase = await prepareStorePurchase(user, body());
  await database.pool.query(
    "UPDATE billing_store_orders SET expires_at=now()-interval '1 minute',accepted_at=now()-interval '20 minutes' WHERE id=$1",
    [purchase.id],
  );
  expect((await storePurchaseView(purchase.id, user)).state).toBe('expired');

  const remote = await subscription(user);
  remote.startsAt = new Date(Date.now() - 1000);
  remote.transactions[0]!.purchasedAt = remote.startsAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;

  await processStoreAccount(account.id, await currentTask(account.id));
  expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');
  expect((await readPaidEntitlement(user)).active).toBe(true);
});

it('[billing.store-unknown-financials]经核实的准入在未知资金中幸存下来，经证实的注意力重试无法制造财务证据', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  remote.startsAt = new Date(Date.now() - 1000);
  remote.transactions[0]!.purchasedAt = remote.startsAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  await reconcileStorePurchases(user);
  const task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(true);
  expect(
    (
      await database.pool.query(
        'SELECT amount_minor,currency,tax_collected_minor,financial_reference FROM billing_store_transactions',
      )
    ).rows,
  ).toEqual([
    { amount_minor: null, currency: null, tax_collected_minor: null, financial_reference: null },
  ]);
  expect((await database.pool.query('SELECT count(*) n FROM billing_refunds')).rows[0].n).toBe('0');
  expect((await database.pool.query('SELECT count(*) n FROM billing_tax_entries')).rows[0].n).toBe(
    '0',
  );

  const finance = await userRepository.findOrCreateByEmail('finance@example.com');
  const token = (
    await withTransaction((client) => sessionRepository.createAdmin(finance.id, 3600, client))
  ).token;
  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', finance.email);
  resetServerEnvForTests();
  const rows = (await executeBillingOperation(
    { operation: 'attention', environment: 'sandbox', reason: '核对商店财务' },
    token,
  )) as { id: string; last_error: string }[];

  expect(rows).toHaveLength(1);
  expect(rows[0]!.last_error).toBe('unknown_financials');

  await executeBillingOperation(
    { operation: 'retry', environment: 'sandbox', reason: '重核商店财务', taskId: rows[0]!.id },
    token,
  );
  const claimed = (
    await claimTasks(100, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
  ).find((t) => t.id === rows[0]!.id)!;

  await expect(processBillingTask(claimed)).rejects.toMatchObject({ reason: 'unknown_financials' });
  expect((await readPaidEntitlement(user)).active).toBe(true);
});

it('[billing.store-verified-extension] 播放存储延迟使用已核实的截断值，不计其他已支付周期', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  Object.assign(remote, {
    store: 'google_play',
    appId: 'app_google',
    productId: 'pressay_pro',
    basePlanId: 'monthly',
  });
  const tx = remote.transactions[0]!;
  Object.assign(tx, {
    productId: 'pressay_pro',
    basePlanId: 'monthly',
    purchasedAt: new Date(Date.now() - 86400000),
    expiresAt: new Date(Date.now() - 1000),
    effectiveExpiresAt: new Date(Date.now() + 86400000),
  });
  remote.startsAt = tx.purchasedAt;
  remote.endsAt = tx.expiresAt;
  remote.accessExpiresAt = tx.effectiveExpiresAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;

  await processStoreAccount(account.id, await currentTask(account.id));
  expect(await readPaidEntitlement(user)).toEqual({
    active: true,
    paidThrough: tx.effectiveExpiresAt.toISOString(),
  });
  expect(
    (await database.pool.query('SELECT basis FROM billing_grants ORDER BY created_at,basis')).rows
      .map((row) => row.basis)
      .sort(),
  ).toEqual(['store_extension', 'store_transaction']);
  expect(
    (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0].n,
  ).toBe('1');
});

it('[billing.store-old-event-current-facts] 旧续费通知只触发当前事实核对，不能恢复已经撤销的交易', async () => {
  const user = await billingUser();
  const remote = await subscription(user);
  remote.transactions[0]!.purchasedAt = new Date(Date.now() - 1000);
  remote.startsAt = remote.transactions[0]!.purchasedAt;
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  await reconcileStorePurchases(user);
  let task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(true);

  remote.state = 'revoked';
  remote.transactions[0]!.effectiveExpiresAt = remote.startsAt;
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await readPaidEntitlement(user)).active).toBe(false);

  const calls = vi.mocked(provider.subscriptions).mock.calls.length;
  await ingestStoreEvent(
    {
      id: 'very-old-renewal',
      type: 'RENEWAL',
      appId: 'app_apple',
      environment: 'sandbox',
      appUserIds: [remote.appUserId],
      createdAt: new Date('2000-01-01'),
      ignored: false,
    },
    Buffer.from('old event'),
  );
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect(vi.mocked(provider.subscriptions).mock.calls.length).toBe(calls + 1);
  expect((await readPaidEntitlement(user)).active).toBe(false);
  expect((await database.pool.query('SELECT kind FROM billing_adjustments')).rows).toEqual([
    { kind: 'revoke' },
  ]);
  expect(
    (await database.pool.query('SELECT status FROM billing_store_subscriptions')).rows,
  ).toEqual([{ status: 'revoked' }]);
});

it('[billing.store-transfer-audit] 一个已接受的传输附加了账号的订阅修订版', async () => {
  const first = await billingUser();
  const second = await billingUser();
  const remote = await subscription(first);
  const tx = remote.transactions[0]!;
  tx.purchasedAt = new Date(Date.now() - 172800000);
  tx.expiresAt = new Date(Date.now() - 86400000);
  tx.effectiveExpiresAt = tx.expiresAt;
  remote.startsAt = tx.purchasedAt;
  remote.endsAt = tx.expiresAt;
  remote.accessExpiresAt = tx.expiresAt;
  remote.state = 'expired';
  remote.autoRenews = false;
  provider.subscriptions = vi.fn(async () => [remote]);
  const oldAccount = (await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [first],
  ))!;
  await reconcileStorePurchases(first);
  let task = await currentTask(oldAccount.id);
  await processStoreAccount(oldAccount.id, task);
  await finishTask(task, false);
  remote.appUserId = (await storeContext(second, 'apple')).appUserId;
  const newAccount = (await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [second],
  ))!;
  for (let replay = 0; replay < 2; replay++) {
    await reconcileStorePurchases(second);
    task = await currentTask(newAccount.id);
    await processStoreAccount(newAccount.id, task);
    await finishTask(task, false);
  }
  const rows = (
    await database.pool.query(
      'SELECT from_account_id,to_account_id,subscription_revision,environment,project_id,verification_reference FROM billing_store_ownership_transfers',
    )
  ).rows;

  expect(rows).toEqual([
    {
      from_account_id: oldAccount.id,
      to_account_id: newAccount.id,
      subscription_revision: '1',
      environment: 'sandbox',
      project_id: config.projectId,
      verification_reference: `revenuecat:sub1:owner:${remote.appUserId}`,
    },
  ]);
  expect(
    (await database.pool.query('SELECT billing_account_id FROM billing_store_transactions')).rows,
  ).toEqual([{ billing_account_id: oldAccount.id }]);
});

async function expiredTransferFixture() {
  const first = await billingUser();
  const second = await billingUser();
  const remote = await subscription(first);
  const tx = remote.transactions[0]!;
  tx.purchasedAt = new Date(Date.now() - 172800000);
  tx.expiresAt = new Date(Date.now() - 86400000);
  tx.effectiveExpiresAt = tx.expiresAt;
  Object.assign(remote, {
    startsAt: tx.purchasedAt,
    endsAt: tx.expiresAt,
    accessExpiresAt: tx.expiresAt,
    state: 'expired',
    autoRenews: false,
  });
  provider.subscriptions = vi.fn(async () => [remote]);
  const oldAccount = (await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [first],
  ))!;
  await reconcileStorePurchases(first);
  const task = await currentTask(oldAccount.id);
  await processStoreAccount(oldAccount.id, task);
  await finishTask(task, false);
  const context = await storeContext(second, 'apple');
  const newAccount = (await one<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [second],
  ))!;
  return { first, second, remote, oldAccount, newAccount, context };
}

it('[billing.store-transferred-renewal] 转移核验成功后，服务商原始客户仍不变时，新续费归新账户', async () => {
  const expiredPurchase = await expiredTransferFixture();
  expiredPurchase.remote.appUserId = expiredPurchase.context.appUserId;
  await reconcileStorePurchases(expiredPurchase.second);
  let task = await currentTask(expiredPurchase.newAccount.id);
  await processStoreAccount(expiredPurchase.newAccount.id, task);
  await finishTask(task, false);
  const start = new Date(Date.now() + 1000);
  const end = new Date(start.getTime() + 86400000);
  expiredPurchase.remote.transactions.push({
    ...expiredPurchase.remote.transactions[0]!,
    id: 'renewed-after-transfer',
    purchasedAt: start,
    expiresAt: end,
    effectiveExpiresAt: end,
  });
  Object.assign(expiredPurchase.remote, {
    startsAt: start,
    endsAt: end,
    accessExpiresAt: end,
    state: 'active',
    autoRenews: true,
  });
  await reconcileStorePurchases(expiredPurchase.second);
  task = await currentTask(expiredPurchase.newAccount.id);

  await processStoreAccount(expiredPurchase.newAccount.id, task);
  expect(
    (
      await database.pool.query(
        'SELECT provider_transaction_id,billing_account_id FROM billing_store_transactions ORDER BY purchased_at',
      )
    ).rows,
  ).toEqual([
    { provider_transaction_id: 'tx1', billing_account_id: expiredPurchase.oldAccount.id },
    {
      provider_transaction_id: 'renewed-after-transfer',
      billing_account_id: expiredPurchase.newAccount.id,
    },
  ]);
  expect(await readPaidEntitlement(expiredPurchase.second, start)).toEqual({
    active: true,
    paidThrough: end.toISOString(),
  });
  expect((await database.pool.query('SELECT count(*) n FROM billing_store_orders')).rows[0].n).toBe(
    '0',
  );
});

it('[billing.store-stale-transfer-snapshot] 较新的订阅转移验证通过后，旧请求的迟到响应不能把过期订阅转回原账号', async () => {
  const expiredPurchase = await expiredTransferFixture();
  const oldSnapshot = structuredClone(expiredPurchase.remote);
  let release!: (value: StoreSubscription[]) => void;
  let started!: () => void;
  const pending = new Promise<StoreSubscription[]>((resolve) => {
    release = resolve;
  });
  const called = new Promise<void>((resolve) => {
    started = resolve;
  });
  provider.subscriptions = vi.fn(async (id) => {
    if (id === oldSnapshot.appUserId) {
      started();
      return pending;
    }
    return [{ ...expiredPurchase.remote, appUserId: expiredPurchase.context.appUserId }];
  });
  await reconcileStorePurchases(expiredPurchase.first);
  const oldTask = await currentTask(expiredPurchase.oldAccount.id);
  const oldWork = processStoreAccount(expiredPurchase.oldAccount.id, oldTask);
  await called;
  await reconcileStorePurchases(expiredPurchase.second);
  const nextTask = await currentTask(expiredPurchase.newAccount.id);
  await processStoreAccount(expiredPurchase.newAccount.id, nextTask);
  await finishTask(nextTask, false);
  release([oldSnapshot]);

  await expect(oldWork).rejects.toMatchObject({ reason: 'ownership_conflict' });
  expect(
    (await database.pool.query('SELECT billing_account_id FROM billing_store_subscriptions')).rows,
  ).toEqual([{ billing_account_id: expiredPurchase.newAccount.id }]);
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_ownership_transfers')).rows[0]
      .n,
  ).toBe('1');
});

it('[billing.store-cancelled-intent-is-not-ownership] 旧的取消的购买无法证明对无约束的外国事务的所有权', async () => {
  const user = await billingUser();
  const purchase = await prepareStorePurchase(user, body());
  await recordStorePurchaseOutcome(user, purchase.id, 'cancelled');
  const remote = await subscription(user);
  remote.originalAppUserId = randomUUID();
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;

  await expect(
    processStoreAccount(account.id, await currentTask(account.id)),
  ).rejects.toMatchObject({ reason: 'ownership_conflict' });
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('0');
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_subscriptions')).rows[0].n,
  ).toBe('0');
});

it.each(['started', 'legacy', 'competing'] as const)(
  '[billing.store-late-approval] 系统付款页晚于准备期限获批时仅由本人已开始的唯一意图证明归属（%s）',
  async (mode) => {
    const user = await billingUser();
    const purchase = await prepareStorePurchase(user, body());
    if (mode !== 'legacy') await recordStorePurchaseOutcome(user, purchase.id, 'started');
    else
      await database.pool.query("UPDATE billing_store_orders SET state='pending' WHERE id=$1", [
        purchase.id,
      ]);
    // The store requires re-entry of the password, and the payment is only processed after the deadline.
    await database.pool.query(
      "UPDATE billing_store_orders SET accepted_at=now()-interval '2 hours',expires_at=now()-interval '105 minutes' WHERE id=$1",
      [purchase.id],
    );
    if (mode === 'competing') {
      const other = await billingUser();
      const intent = await prepareStorePurchase(other, body());
      await recordStorePurchaseOutcome(other, intent.id, 'started');
      await database.pool.query(
        "UPDATE billing_store_orders SET accepted_at=now()-interval '1 hour',expires_at=now()-interval '45 minutes' WHERE id=$1",
        [intent.id],
      );
    }
    const remote = await subscription(user);
    // There are other Pressay accounts with the same store identity, and the original provider identity is not the current account.
    remote.originalAppUserId = randomUUID();
    remote.startsAt = new Date(Date.now() - 1000);
    remote.transactions[0]!.purchasedAt = remote.startsAt;
    provider.subscriptions = vi.fn(async () => [remote]);
    const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
      user,
    ]))!;
    if (mode !== 'started') {
      await expect(
        processStoreAccount(account.id, await currentTask(account.id)),
      ).rejects.toMatchObject({
        reason: 'ownership_conflict',
      });
      expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
        '0',
      );
      expect((await readPaidEntitlement(user)).active).toBe(false);
      return;
    }
    const first = await currentTask(account.id);
    await processStoreAccount(account.id, first);
    await finishTask(first, false);
    expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');
    expect((await readPaidEntitlement(user)).active).toBe(true);

    const renewalStart = remote.transactions[0]!.expiresAt;
    const renewalEnd = new Date(renewalStart.getTime() + 86400000);
    remote.transactions.push({
      ...remote.transactions[0]!,
      id: 'tx2',
      purchasedAt: renewalStart,
      expiresAt: renewalEnd,
      effectiveExpiresAt: renewalEnd,
    });
    await enqueueStoreAccount(account.id);
    await processStoreAccount(account.id, await currentTask(account.id));
    expect(
      (
        await database.pool.query(
          'SELECT count(*) n FROM billing_grants WHERE billing_account_id=$1',
          [account.id],
        )
      ).rows[0].n,
    ).toBe('2');
  },
);

it('[billing.store-only-maintenance] 只存储的部署仍然删除已完成的 90 天事件和任务记录', async () => {
  configureBilling({ ...billingTestConfig, enabled: false, secretKey: '', accountId: '' });
  await ingestStoreEvent(
    {
      id: 'old',
      type: 'TEST',
      appId: null,
      environment: 'sandbox',
      appUserIds: [],
      createdAt: new Date(),
      ignored: true,
    },
    Buffer.from('old'),
  );
  await database.pool.query("UPDATE billing_events SET received_at=now()-interval '91 days'");
  await database.pool.query(
    "INSERT INTO billing_tasks(id,kind,business_key,state,next_attempt_at,created_at,updated_at) VALUES($1,'store_reconciliation','store:proj_pressay:old','complete',now(),now()-interval '91 days',now()-interval '91 days')",
    [randomUUID()],
  );
  const app = Fastify();
  installBillingWorker(app);
  await app.ready();
  await app.close();
  expect((await database.pool.query('SELECT count(*) n FROM billing_events')).rows[0].n).toBe('0');
  expect((await database.pool.query('SELECT count(*) n FROM billing_tasks')).rows[0].n).toBe('0');
});

it.each([false, true])(
  '[billing.store-unassigned-history] Apple 已结束的陌生历史单独待核对，同批本次购买仍可履约；历史发生在账户创建后 %s',
  async (afterCreation) => {
    const user = await billingUser();
    const purchase = await prepareStorePurchase(user, body());
    await recordStorePurchaseOutcome(user, purchase.id, 'started');
    const current = await subscription(user);
    current.originalAppUserId = randomUUID();
    const end = new Date(Date.now() - 86400000);
    const start = new Date(end.getTime() - 86400000);
    if (afterCreation)
      await database.pool.query('UPDATE billing_accounts SET created_at=$1 WHERE user_id=$2', [
        new Date(start.getTime() - 86400000),
        user,
      ]);
    const previousUser = await billingUser();
    const previousAccount = await withTransaction((db) => ensureStoreAccount(previousUser, db));
    const historical: StoreSubscription = {
      ...current,
      id: 'previous',
      originalId: 'previous-tx',
      originalAppUserId: previousAccount.revenuecat_app_user_id!,
      state: 'expired',
      autoRenews: false,
      accessExpiresAt: null,
      startsAt: start,
      endsAt: end,
      transactions: [
        {
          ...current.transactions[0]!,
          id: 'previous-tx',
          purchasedAt: start,
          expiresAt: end,
          effectiveExpiresAt: end,
        },
      ],
    };
    provider.subscriptions = vi.fn(async () => [historical, current]);
    const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
      user,
    ]))!;
    const task = await currentTask(account.id);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');
    expect(
      (await database.pool.query('SELECT provider_transaction_id FROM billing_store_transactions'))
        .rows,
    ).toEqual([{ provider_transaction_id: 'tx1' }]);
    expect(
      await one(
        "SELECT state,last_error FROM billing_tasks WHERE business_key LIKE '%:unassigned-history:%'",
      ),
    ).toEqual({ state: 'attention', last_error: 'ownership_conflict' });

    await database.pool.query(
      "UPDATE billing_tasks SET state='pending',next_attempt_at=now() WHERE business_key LIKE '%:unassigned-history:%'",
    );
    const retry = await currentTask(account.id);
    expect(retry.kind).toBe('store_reconciliation');
    await expect(processBillingTask(retry)).rejects.toMatchObject({ reason: 'ownership_conflict' });

    provider.subscriptions = vi.fn(async () => [
      { ...historical, appUserId: historical.originalAppUserId },
    ]);
    await enqueueStoreAccount(previousAccount.id);
    const previousTask = await currentTask(previousAccount.id);
    await processStoreAccount(previousAccount.id, previousTask);
    await finishTask(previousTask, false);
    await expect(processBillingTask(retry)).resolves.toBe(true);

    await finishTask(retry, false);
    expect(await one('SELECT state FROM billing_tasks WHERE id=$1', [retry.id])).toEqual({
      state: 'complete',
    });
  },
);

it('[billing.store-alias-continuation] 一个固定的付费链支持别名更新，但没有授权其它链条或更早的无约束历史', async () => {
  const user = await billingUser();
  const purchase = await prepareStorePurchase(user, body());
  await recordStorePurchaseOutcome(user, purchase.id, 'started');
  const remote = await subscription(user);
  remote.originalAppUserId = '$RCAnonymousID:original';
  provider.subscriptions = vi.fn(async () => [remote]);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  let task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');

  const first = remote.transactions[0]!;
  const next = {
    ...first,
    id: 'alias-renewal',
    purchasedAt: first.expiresAt,
    expiresAt: new Date(first.expiresAt.getTime() + 86400000),
    effectiveExpiresAt: new Date(first.expiresAt.getTime() + 86400000),
  };
  remote.transactions.push(next);
  remote.startsAt = next.purchasedAt;
  remote.endsAt = next.expiresAt;
  remote.accessExpiresAt = next.expiresAt;
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
  ).toBe('2');
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_ownership_transfers')).rows[0]
      .n,
  ).toBe('0');

  const foreign = {
    ...remote,
    id: 'other-chain',
    originalId: 'other-transaction',
    transactions: [
      {
        ...first,
        id: 'other-transaction',
        purchasedAt: new Date(first.purchasedAt.getTime() + 10),
      },
    ],
  };
  provider.subscriptions = vi.fn(async () => [foreign]);
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);

  await expect(processStoreAccount(account.id, task)).rejects.toMatchObject({
    reason: 'ownership_conflict',
  });

  await finishTask(task, false);
  remote.transactions.push({
    ...first,
    id: 'earlier-unbound',
    purchasedAt: new Date(first.purchasedAt.getTime() - 86400000),
    expiresAt: first.purchasedAt,
    effectiveExpiresAt: first.purchasedAt,
  });
  provider.subscriptions = vi.fn(async () => [remote]);
  await reconcileStorePurchases(user);
  task = await currentTask(account.id);

  await expect(processStoreAccount(account.id, task)).rejects.toMatchObject({
    reason: 'ownership_conflict',
  });
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
  ).toBe('2');
  expect(
    (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0].n,
  ).toBe('1');
});

it('pressay-rf-2026-11-06-4 保持独立的 Google 开发包并返回匹配的管理地址', async () => {
  configureStoreBilling({ ...config, googlePackageName: 'com.deepflywheel.pressay.dev' }, provider);
  const user = await billingUser();
  const base = await subscription(user);
  const google: StoreSubscription = {
    ...base,
    id: 'dev-play-chain',
    originalId: 'dev-play-first',
    store: 'google_play',
    appId: 'app_google',
    productId: 'pressay_pro',
    basePlanId: 'monthly',
    transactions: [
      {
        ...base.transactions[0]!,
        id: 'dev-play-first',
        productId: 'pressay_pro',
        basePlanId: 'monthly',
      },
    ],
  };
  provider.subscriptions = vi.fn(async () => [google]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;

  await processStoreAccount(account.id, await currentTask(account.id));
  expect(
    (await database.pool.query('SELECT store_app_id FROM billing_store_subscriptions')).rows,
  ).toEqual([{ store_app_id: 'com.deepflywheel.pressay.dev' }]);
  expect(
    (await database.pool.query('SELECT store_app_id FROM billing_store_transactions')).rows,
  ).toEqual([{ store_app_id: 'com.deepflywheel.pressay.dev' }]);
  expect(
    (await database.pool.query('SELECT source_key FROM billing_grants')).rows[0].source_key,
  ).toBe('store:com.deepflywheel.pressay.dev:google_play:sandbox:dev-play-first');
  expect((await storeSubscriptionViews(account.id))[0]?.managementUrl).toBe(
    'https://play.google.com/store/account/subscriptions?sku=pressay_pro&package=com.deepflywheel.pressay.dev',
  );
});

it('[billing.store-duplicate-attention] 重叠商店订阅保留全部权益，重试核验确认冲突消失后才关闭待处理记录', async () => {
  const user = await billingUser();
  const apple = await subscription(user);
  apple.transactions[0]!.purchasedAt = new Date(Date.now() - 1000);
  apple.startsAt = apple.transactions[0]!.purchasedAt;
  const google: StoreSubscription = {
    ...apple,
    id: 'play-chain',
    originalId: 'play-first',
    store: 'google_play',
    appId: 'app_google',
    productId: 'pressay_pro',
    basePlanId: 'monthly',
    transactions: [
      {
        ...apple.transactions[0]!,
        id: 'play-first',
        productId: 'pressay_pro',
        basePlanId: 'monthly',
      },
    ],
  };
  provider.subscriptions = vi.fn(async () => [apple, google]);
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  const task = await currentTask(account.id);
  await processStoreAccount(account.id, task);
  await finishTask(task, false);
  const attention = (await one<{ id: string }>(
    "SELECT id FROM billing_tasks WHERE last_error='duplicate_subscription'",
  ))!;

  expect(attention).not.toBeNull();

  const retry = async () => {
    await database.pool.query(
      "UPDATE billing_tasks SET state='pending',next_attempt_at=now() WHERE id=$1",
      [attention.id],
    );
    return (
      await claimTasks(100, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
    ).find((t) => t.id === attention.id)!;
  };

  let claim = await retry();
  await expect(processBillingTask(claim)).rejects.toMatchObject({
    reason: 'duplicate_subscription',
  });

  await finishTask(claim, true, 'duplicate_subscription');
  google.state = 'expired';
  google.autoRenews = false;
  google.accessExpiresAt = null;
  google.transactions[0]!.effectiveExpiresAt = google.transactions[0]!.purchasedAt;
  claim = await retry();

  expect(await processBillingTask(claim)).toBe(true);

  await finishTask(claim, false);
  expect(
    (await database.pool.query('SELECT state FROM billing_tasks WHERE id=$1', [attention.id])).rows,
  ).toEqual([{ state: 'complete' }]);
  expect(provider.subscriptions).toHaveBeenCalledTimes(3);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
  ).toBe('2');
  expect((await database.pool.query('SELECT count(*) n FROM billing_refunds')).rows[0].n).toBe('0');
  expect((await readPaidEntitlement(user)).active).toBe(true);
  expect(
    (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0].n,
  ).toBe('1');
});

it('Google 开始回执丢失后租约过期仍不释放订单，原账号补报未启动后才恢复购买资格', async () => {
  const user = await billingUser();
  const request = {
    ...body(),
    store: 'google_play' as const,
    productId: 'pressay_pro',
    basePlanId: 'monthly',
  };
  const purchase = await prepareStorePurchase(user, request);
  await recordStorePurchaseOutcome(user, purchase.id, 'started');
  await database.pool.query(
    "UPDATE billing_store_orders SET expires_at=now()-interval '1 hour',attempt_expires_at=now()-interval '1 hour' WHERE id=$1",
    [purchase.id],
  );
  expect((await storeContext(user, 'google_play')).canPurchase).toBe(false);
  await expect(
    recordStorePurchaseOutcome(await billingUser(), purchase.id, 'cancelled'),
  ).rejects.toThrow();
  await recordStorePurchaseOutcome(user, purchase.id, 'cancelled');
  await recordStorePurchaseOutcome(user, purchase.id, 'cancelled');
  expect((await storeContext(user, 'google_play')).canPurchase).toBe(true);
  const next = await prepareStorePurchase(user, { ...request, requestId: randomUUID() });
  expect(next.id).not.toBe(purchase.id);
});
