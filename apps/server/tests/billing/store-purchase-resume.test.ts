import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  trackPoolConnections,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import {
  prepareStorePurchase,
  recordStorePurchaseOutcome,
  storeContext,
  storePurchaseView,
} from '../../src/modules/billing/store-repository.js';
import { synchronizeStoreAccount } from '../../src/modules/billing/store-service.js';
import { prepareOrder } from '../../src/modules/billing/repository.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import {
  STORE_PRODUCTS,
  type StoreProvider,
  type StoreSubscription,
} from '../../src/modules/billing/store-model.js';
import {
  acceptance,
  billingUser,
  configureBillingFixture,
  prepareMonthlyStripeOrder,
} from './fixture.js';

const config = {
  projectId: 'proj_recovery',
  secretKey: 'fixture',
  webhookAuthorization: 'a'.repeat(32),
  webhookSigningSecret: 's'.repeat(32),
  appleAppId: 'app_apple',
  applePublicKey: 'appl_fixture',
  appleEnabled: true,
  googleAppId: 'app_google',
  googlePackageName: 'test.app',
  googlePublicKey: 'goog_fixture',
  googleEnabled: true,
  stripePublicKey: '',
  reviewSandboxEnabled: false,
};
let database: EmbeddedPostgresDatabase;
let facts: StoreSubscription[];
let provider: StoreProvider;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
});
afterAll(async () => {
  __setPoolForTests(null);
  await database?.stop();
});
beforeEach(async () => {
  await database.pool.query('TRUNCATE billing_accounts,billing_tasks,billing_events,users CASCADE');
  configureBillingFixture();
  facts = [];
  provider = {
    event: vi.fn(),
    importStripe: vi.fn(),
    subscriptions: vi.fn(async (id) => structuredClone(facts.filter((s) => s.appUserId === id))),
  };
  configureStoreBilling(config, provider);
  vi.stubEnv('PRESSAY_REVENUECAT_PROJECT_ID', config.projectId);
  vi.stubEnv('PRESSAY_REVENUECAT_SECRET_KEY', config.secretKey);
  vi.stubEnv('PRESSAY_REVENUECAT_WEBHOOK_AUTHORIZATION', config.webhookAuthorization);
  vi.stubEnv('PRESSAY_REVENUECAT_WEBHOOK_SIGNING_SECRET', config.webhookSigningSecret);
  resetServerEnvForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
async function accountId(user: string) {
  return (await database.pool.query('SELECT id FROM billing_accounts WHERE user_id=$1', [user]))
    .rows[0].id as string;
}
async function startPendingStorePurchase(store: 'apple' | 'google_play' = 'apple') {
  const user = await billingUser();
  const context = await storeContext(user, store);
  const product = STORE_PRODUCTS[store][0]!;
  const request = {
    requestId: randomUUID(),
    store,
    productId: product.productId,
    basePlanId: product.basePlanId,
    subscriptionId: null,
    acceptance,
  };
  const intent = await prepareStorePurchase(user, request);
  const started = await recordStorePurchaseOutcome(user, intent.id, 'started');
  await recordStorePurchaseOutcome(user, intent.id, 'pending', started.attemptId);
  return { user, context, product, request, intent, started };
}
it('[billing.store-resume-lease]同时继续索赔一次尝试并保有原购货警卫', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  const outcomes = await Promise.allSettled([
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'),
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'),
  ]);
  expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(outcomes.filter((r) => r.status === 'rejected')).toHaveLength(1);

  const claimed = await storePurchaseView(pendingPurchase.intent.id, pendingPurchase.user);
  expect(claimed.attemptId).toBeTruthy();
  expect(claimed.attemptId).not.toBe(pendingPurchase.started.attemptId);
  expect((await database.pool.query('SELECT count(*) n FROM billing_store_orders')).rows[0].n).toBe(
    '1',
  );
  expect((await storeContext(pendingPurchase.user, 'apple')).resumablePurchase).toBeUndefined();
  await expect(
    prepareStorePurchase(pendingPurchase.user, {
      ...pendingPurchase.request,
      requestId: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: 'conflict' });
  await expect(
    recordStorePurchaseOutcome(
      pendingPurchase.user,
      pendingPurchase.intent.id,
      'cancelled',
      pendingPurchase.started.attemptId,
    ),
  ).rejects.toMatchObject({ code: 'conflict' });
  await expect(
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'cancelled'),
  ).rejects.toMatchObject({ code: 'conflict' });

  await recordStorePurchaseOutcome(
    pendingPurchase.user,
    pendingPurchase.intent.id,
    'cancelled',
    claimed.attemptId,
  );
  expect((await storePurchaseView(pendingPurchase.intent.id, pendingPurchase.user)).state).toBe(
    'pending',
  );
  expect(await storeContext(pendingPurchase.user, 'apple')).toMatchObject({
    canPurchase: false,
    resumablePurchase: {
      id: pendingPurchase.intent.id,
      productId: pendingPurchase.product.productId,
    },
  });
});
it('超时尝试仍可继续，不视为支付取消', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  const first = await recordStorePurchaseOutcome(
    pendingPurchase.user,
    pendingPurchase.intent.id,
    'resume',
  );
  await database.pool.query(
    "UPDATE billing_store_orders SET attempt_expires_at=now()-interval '1 second' WHERE id=$1",
    [pendingPurchase.intent.id],
  );
  const second = await recordStorePurchaseOutcome(
    pendingPurchase.user,
    pendingPurchase.intent.id,
    'resume',
  );
  expect(second.attemptId).not.toBe(first.attemptId);
  await expect(
    recordStorePurchaseOutcome(
      pendingPurchase.user,
      pendingPurchase.intent.id,
      'unknown',
      first.attemptId,
    ),
  ).rejects.toMatchObject({ code: 'conflict' });
  expect((await storePurchaseView(pendingPurchase.intent.id, pendingPurchase.user)).state).toBe(
    'pending',
  );
});
it.each([
  { reason: 'Apple App 不匹配', change: "app_id = 'other'" },
  { reason: 'RevenueCat 项目不匹配', change: "project_id = 'other'" },
  { reason: '商品不匹配', change: "product_id = 'other'" },
  { reason: '环境不匹配', change: "environment = 'live'" },
  { reason: '仍使用已过时的条款', change: "terms_version = 'obsolete'" },
  { reason: '原意图已过期', change: "state = 'expired'" },
  { reason: '原意图尚未打开购买页', change: "state = 'prepared'" },
])('$reason时继续购买被拒绝', async ({ change }) => {
  const { user, intent } = await startPendingStorePurchase('apple');
  await database.pool.query(`UPDATE billing_store_orders SET ${change} WHERE id=$1`, [intent.id]);

  await expect(recordStorePurchaseOutcome(user, intent.id, 'resume')).rejects.toBeDefined();

  expect((await storeContext(user, 'apple')).resumablePurchase).toBeUndefined();
  expect((await database.pool.query('SELECT id FROM billing_grants')).rows).toEqual([]);
});

it('另一个账户不能继续原账户待核对的 Apple 购买', async () => {
  const { intent } = await startPendingStorePurchase('apple');
  const otherBuyer = await billingUser();
  await storeContext(otherBuyer, 'apple');

  await expect(recordStorePurchaseOutcome(otherBuyer, intent.id, 'resume')).rejects.toBeDefined();

  expect((await storeContext(otherBuyer, 'apple')).resumablePurchase).toBeUndefined();
  expect((await database.pool.query('SELECT id FROM billing_grants')).rows).toEqual([]);
});

it('待核对的 Google Play 购买不能走 Apple 继续购买流程', async () => {
  const { user, intent } = await startPendingStorePurchase('google_play');

  await expect(recordStorePurchaseOutcome(user, intent.id, 'resume')).rejects.toBeDefined();

  expect((await storeContext(user, 'apple')).resumablePurchase).toBeUndefined();
  expect((await database.pool.query('SELECT id FROM billing_grants')).rows).toEqual([]);
});

it('关闭 Apple 购买后，待核对的 Apple 意图不能继续', async () => {
  const { user, intent } = await startPendingStorePurchase('apple');
  configureStoreBilling({ ...config, appleEnabled: false }, provider);

  await expect(recordStorePurchaseOutcome(user, intent.id, 'resume')).rejects.toBeDefined();

  expect((await storeContext(user, 'apple')).resumablePurchase).toBeUndefined();
  expect((await database.pool.query('SELECT id FROM billing_grants')).rows).toEqual([]);
});

it('同时存在两个待核对的 Apple 意图时拒绝继续原意图', async () => {
  const { user, intent } = await startPendingStorePurchase('apple');
  await database.pool.query(
    `INSERT INTO billing_store_orders
     SELECT (jsonb_populate_record(NULL::billing_store_orders,
       to_jsonb(original) || jsonb_build_object('id', $2::text, 'request_id', $3::text))).*
     FROM billing_store_orders original WHERE id = $1`,
    [intent.id, randomUUID(), randomUUID()],
  );

  await expect(recordStorePurchaseOutcome(user, intent.id, 'resume')).rejects.toBeDefined();

  expect((await storeContext(user, 'apple')).resumablePurchase).toBeUndefined();
  expect((await database.pool.query('SELECT id FROM billing_grants')).rows).toEqual([]);
});

function paid(
  f: Awaited<ReturnType<typeof startPendingStorePurchase>>,
  product = f.product,
): StoreSubscription {
  const start = new Date();
  const end = new Date(start.getTime() + 900_000);
  return {
    id: 'paid-sub',
    originalId: 'paid-tx',
    appId: config.appleAppId,
    store: 'apple',
    environment: 'sandbox',
    appUserId: f.context.appUserId,
    originalAppUserId: f.context.appUserId,
    ...product,
    state: 'active',
    autoRenews: true,
    startsAt: start,
    endsAt: end,
    accessExpiresAt: end,
    pendingProductId: null,
    pendingBasePlanId: null,
    transactions: [
      {
        id: 'paid-tx',
        ...product,
        purchasedAt: start,
        expiresAt: end,
        effectiveExpiresAt: end,
        paid: true,
      },
    ],
  };
}
it('[billing.store-resume-paid] 继续购买时取消支付页面后，迟到的已核验成功交易仅履约一次', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  const claimed = await recordStorePurchaseOutcome(
    pendingPurchase.user,
    pendingPurchase.intent.id,
    'resume',
  );
  await recordStorePurchaseOutcome(
    pendingPurchase.user,
    pendingPurchase.intent.id,
    'cancelled',
    claimed.attemptId,
  );
  facts = [paid(pendingPurchase)];
  await synchronizeStoreAccount(await accountId(pendingPurchase.user));
  await synchronizeStoreAccount(await accountId(pendingPurchase.user));
  expect((await storePurchaseView(pendingPurchase.intent.id, pendingPurchase.user)).state).toBe(
    'fulfilled',
  );
  expect((await readPaidEntitlement(pendingPurchase.user)).active).toBe(true);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('1');
  expect(
    (await recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'))
      .state,
  ).toBe('fulfilled');
  expect((await storeContext(pendingPurchase.user, 'apple')).resumablePurchase).toBeUndefined();
});
it('已验证支付在恢复前已到达，新 SDK 尝试停止', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  facts = [paid(pendingPurchase)];

  expect(
    (await recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'))
      .state,
  ).toBe('fulfilled');
  expect(
    (
      await database.pool.query('SELECT resume_count FROM billing_store_orders WHERE id=$1', [
        pendingPurchase.intent.id,
      ])
    ).rows[0].resume_count,
  ).toBe(0);
});
it('活跃的不同产品阻断了原始产品的继续进行', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  facts = [paid(pendingPurchase, STORE_PRODUCTS.apple[1]!)];

  await expect(
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'),
  ).rejects.toBeDefined();
  expect((await storeContext(pendingPurchase.user, 'apple')).resumablePurchase).toBeUndefined();
});
it('提供者失败，尝试和守卫不变', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  vi.mocked(provider.subscriptions).mockRejectedValueOnce(new Error('offline'));

  await expect(
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'),
  ).rejects.toThrow();
  expect((await storePurchaseView(pendingPurchase.intent.id, pendingPurchase.user)).attemptId).toBe(
    pendingPurchase.started.attemptId,
  );
});

it('初始在飞表即使已重试仍持有租赁', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  await database.pool.query(
    "UPDATE billing_store_orders SET attempt_expires_at=now()+interval '15 minutes' WHERE id=$1",
    [pendingPurchase.intent.id],
  );
  await recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'started');
  await expect(
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'),
  ).rejects.toMatchObject({ code: 'conflict' });
});
it('待处理的 Stripe 订单阻塞了继续进行 Apple 意图的步骤', async () => {
  const pendingPurchase = await startPendingStorePurchase();
  // Reconstruct a pre-existing overlap, since normal purchase entry prevents it.
  await database.pool.query("UPDATE billing_store_orders SET state='expired' WHERE id=$1", [
    pendingPurchase.intent.id,
  ]);
  await prepareMonthlyStripeOrder(pendingPurchase.user);
  await database.pool.query("UPDATE billing_store_orders SET state='pending' WHERE id=$1", [
    pendingPurchase.intent.id,
  ]);
  await expect(
    recordStorePurchaseOutcome(pendingPurchase.user, pendingPurchase.intent.id, 'resume'),
  ).rejects.toMatchObject({ code: 'conflict' });
  expect((await storeContext(pendingPurchase.user, 'apple')).resumablePurchase).toBeUndefined();
});

async function withLimitedPool(max: number, run: (pool: pg.Pool) => Promise<void>) {
  const { pool, close } = trackPoolConnections(
    new pg.Pool({
      ...database.pool.options,
      password: database.pool.options.password,
      max,
      connectionTimeoutMillis: 3000,
    }),
  );
  __setPoolForTests(pool);
  try {
    await run(pool);
  } finally {
    __setPoolForTests(database.pool);
    await close();
  }
}

it.each([true, false])(
  '并发建单占满连接池时，同一账户为 %s，重试仍幂等且普通请求可完成',
  async (sameUser) => {
    const first = await billingUser();
    const second = sameUser ? first : await billingUser();
    const request = { requestId: randomUUID(), offerId: 'pressay_pro_monthly_usd_v2', acceptance };
    const binding = { productId: 'prod', priceId: 'price', taxCode: 'txcd_test' };
    await withLimitedPool(2, async (pool) => {
      const [a, b, probe] = await Promise.all([
        prepareOrder(first, request, binding),
        prepareOrder(second, request, binding),
        pool.query('SELECT 1'),
      ]);
      expect(a.id === b.id).toBe(sameUser);
      expect(probe.rowCount).toBe(1);
      expect(pool.waitingCount).toBe(0);
    });
  },
);

it('仅剩一个数据库连接时商店建单和恢复购买均可在持锁期间核验权益', async () => {
  await withLimitedPool(1, async () => {
    const { user, intent, started } = await startPendingStorePurchase();
    const resumed = await recordStorePurchaseOutcome(user, intent.id, 'resume');
    expect(resumed.attemptId).toBeTruthy();
    expect(resumed.attemptId).not.toBe(started.attemptId);
  });
});
