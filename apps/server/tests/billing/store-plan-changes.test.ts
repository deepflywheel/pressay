import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import {
  prepareStorePurchase,
  recordStorePurchaseOutcome,
  storeContext,
} from '../../src/modules/billing/store-repository.js';
import { synchronizeStoreAccount } from '../../src/modules/billing/store-service.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import {
  STORE_PRODUCTS,
  type StoreProvider,
  type StoreSubscription,
} from '../../src/modules/billing/store-model.js';
import { acceptance, billingUser, configureBillingFixture } from './fixture.js';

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
async function prepareApplePlanChange() {
  const a = await billingUser();
  const b = await billingUser();
  const ac = await storeContext(a, 'apple');
  const bc = await storeContext(b, 'apple');
  const month = STORE_PRODUCTS.apple[0]!;
  const year = STORE_PRODUCTS.apple[1]!;
  const start = new Date(Date.now() - 60_000);
  const end = new Date(Date.now() - 10_000);
  const source: StoreSubscription = {
    id: 'rc_month',
    originalId: 'month_chain',
    appId: config.appleAppId,
    store: 'apple',
    environment: 'sandbox',
    appUserId: bc.appUserId,
    originalAppUserId: bc.appUserId,
    ...month,
    state: 'active',
    autoRenews: true,
    startsAt: start,
    endsAt: end,
    accessExpiresAt: end,
    pendingProductId: null,
    pendingBasePlanId: null,
    transactions: [
      {
        id: 'month_tx',
        ...month,
        purchasedAt: start,
        expiresAt: end,
        effectiveExpiresAt: end,
        paid: true,
      },
    ],
  };
  facts = [source];
  await synchronizeStoreAccount(await accountId(b));
  // Model an alias whose original identity is A but whose paid monthly history belongs to B.
  source.originalAppUserId = ac.appUserId;
  source.pendingProductId = year.productId;
  await synchronizeStoreAccount(await accountId(b));
  const paidAt = new Date();
  const expiresAt = new Date(paidAt.getTime() + 3_600_000);
  source.state = 'expired';
  source.autoRenews = false;
  source.accessExpiresAt = null;
  source.pendingProductId = null;
  const target: StoreSubscription = {
    id: 'rc_year',
    originalId: 'year_chain',
    appId: config.appleAppId,
    store: 'apple',
    environment: 'sandbox',
    appUserId: bc.appUserId,
    originalAppUserId: ac.appUserId,
    ...year,
    state: 'active',
    autoRenews: false,
    startsAt: paidAt,
    endsAt: expiresAt,
    accessExpiresAt: expiresAt,
    pendingProductId: null,
    pendingBasePlanId: null,
    transactions: [
      {
        id: 'year_tx',
        ...year,
        purchasedAt: paidAt,
        expiresAt,
        effectiveExpiresAt: expiresAt,
        paid: true,
      },
    ],
  };
  return { a, b, ac, bc, source, target };
}
it('[billing.apple-plan-successor] 已取消- 更新的年度替换属于 B，具有确切的时期、独特的赠款和一等能力重试', async () => {
  const planChange = await prepareApplePlanChange();
  facts.push(planChange.target);
  await synchronizeStoreAccount(await accountId(planChange.b));
  await synchronizeStoreAccount(await accountId(planChange.b));
  const rows = (
    await database.pool.query(
      `SELECT t.interval,t.starts_at,t.ends_at,t.billing_account_id,g.billing_account_id AS owner FROM billing_store_transactions t JOIN billing_grants g ON g.store_transaction_id=t.id WHERE t.provider_transaction_id='year_tx'`,
    )
  ).rows;

  expect(rows).toEqual([
    {
      interval: 'year',
      starts_at: planChange.target.startsAt,
      ends_at: planChange.target.endsAt,
      billing_account_id: await accountId(planChange.b),
      owner: await accountId(planChange.b),
    },
  ]);
  expect((await readPaidEntitlement(planChange.b)).active).toBe(true);
  expect((await readPaidEntitlement(planChange.a)).active).toBe(false);
  expect(
    (await database.pool.query('SELECT state,transaction_id FROM billing_store_plan_changes')).rows,
  ).toEqual([{ state: 'fulfilled', transaction_id: expect.any(String) }]);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
});
it('[billing.apple-plan-change-durable] 旧订阅到期事件先于新年付交易到达时，保留原账户的换购凭证', async () => {
  const planChange = await prepareApplePlanChange();
  await synchronizeStoreAccount(await accountId(planChange.b));
  expect(
    (await database.pool.query('SELECT state FROM billing_store_plan_changes')).rows[0].state,
  ).toBe('pending');

  facts.push(planChange.target);

  await synchronizeStoreAccount(await accountId(planChange.b));
  expect((await readPaidEntitlement(planChange.b)).active).toBe(true);
});
it('升级现有持久化待处理产品快照，不重写财务历史', async () => {
  const planChange = await prepareApplePlanChange();
  await database.pool.query('DELETE FROM billing_store_plan_changes');
  const before = (await database.pool.query('SELECT * FROM billing_grants')).rows;
  facts.push(planChange.target);

  await synchronizeStoreAccount(await accountId(planChange.b));
  expect(
    (await database.pool.query('SELECT * FROM billing_grants WHERE id=$1', [before[0].id])).rows,
  ).toEqual(before);
  expect((await readPaidEntitlement(planChange.b)).active).toBe(true);
});
it('结果不依赖于旧和新订阅标识符的词法顺序', async () => {
  const planChange = await prepareApplePlanChange();
  planChange.target.originalId = '000_first';
  facts = [planChange.target, planChange.source];

  await synchronizeStoreAccount(await accountId(planChange.b));
  expect((await readPaidEntitlement(planChange.b)).active).toBe(true);
});
type ApplePlanChange = Awaited<ReturnType<typeof prepareApplePlanChange>>;

it.each<{ reason: string; arrange: (change: ApplePlanChange) => void | Promise<unknown> }>([
  {
    reason: '没有待生效的变更',
    arrange: async () => {
      await database.pool.query('DELETE FROM billing_store_plan_changes');
      await database.pool.query('UPDATE billing_store_subscriptions SET pending_product_id = NULL');
    },
  },
  {
    reason: '用户取消了周期变更',
    arrange: async ({ source, b }) => {
      source.state = 'active';
      source.autoRenews = true;
      source.endsAt = new Date(Date.now() + 60_000);
      source.accessExpiresAt = source.endsAt;
      await synchronizeStoreAccount(await accountId(b));

      source.state = 'expired';
      source.autoRenews = false;
      source.endsAt = new Date(Date.now() - 10_000);
      source.accessExpiresAt = null;
    },
  },
  {
    reason: '变更尚未到生效时间',
    arrange: () =>
      database.pool.query(
        "UPDATE billing_store_plan_changes SET effective_after = now() + interval '1 hour'",
      ),
  },
  {
    reason: '续费发生在观察到变更之前',
    arrange: () =>
      database.pool.query(
        "UPDATE billing_store_plan_changes SET observed_at = now() + interval '1 hour'",
      ),
  },
  {
    reason: '原始商店账户不匹配',
    arrange: ({ target }) => {
      target.originalAppUserId = randomUUID();
    },
  },
  {
    reason: 'App 不匹配',
    arrange: ({ target }) => {
      target.appId = 'other_app';
    },
  },
  {
    reason: '环境不匹配',
    arrange: ({ target }) => {
      target.environment = 'live';
    },
  },
  {
    reason: '原订阅属于另一账户',
    arrange: async ({ a }) => {
      await database.pool.query('UPDATE billing_store_subscriptions SET billing_account_id = $1', [
        await accountId(a),
      ]);
    },
  },
  {
    reason: '付款历史属于另一账户',
    arrange: async ({ a }) => {
      await database.pool.query('UPDATE billing_store_transactions SET billing_account_id = $1', [
        await accountId(a),
      ]);
    },
  },
  {
    reason: '原订阅仍将续费',
    arrange: ({ source }) => {
      source.autoRenews = true;
    },
  },
  {
    reason: '原订阅与新账期重叠',
    arrange: ({ source }) => {
      source.accessExpiresAt = new Date(Date.now() + 60_000);
    },
  },
  {
    reason: '另一账户已有匹配的购买意图',
    arrange: async ({ a, target }) => {
      const competingPurchase = await prepareStorePurchase(a, {
        requestId: randomUUID(),
        store: 'apple',
        productId: target.productId,
        basePlanId: null,
        subscriptionId: null,
        acceptance,
      });
      await recordStorePurchaseOutcome(a, competingPurchase.id, 'started');
      await database.pool.query(
        "UPDATE billing_store_orders SET accepted_at = now() - interval '1 minute' WHERE id = $1",
        [competingPurchase.id],
      );
    },
  },
  {
    reason: '两条不同的年付交易链同时匹配',
    arrange: ({ target }) => {
      const competingSubscription = structuredClone(target);
      competingSubscription.id = 'rc_other';
      competingSubscription.originalId = 'other_chain';
      competingSubscription.transactions[0]!.id = 'other_tx';
      facts.push(competingSubscription);
    },
  },
])(
  '[billing.apple-plan-successor-guards] $reason时不登记年付交易也不授予权益',
  async ({ arrange }) => {
    const planChange = await prepareApplePlanChange();
    await arrange(planChange);
    // The store first returns the current purchase, and then returns other candidates from the same batch.
    const [previousSubscription, ...competingSubscriptions] = facts;
    facts = [previousSubscription!, planChange.target, ...competingSubscriptions];

    await expect(synchronizeStoreAccount(await accountId(planChange.b))).rejects.toBeDefined();

    const annualTransactions = await database.pool.query(
      "SELECT id FROM billing_store_transactions WHERE interval = 'year'",
    );
    expect(annualTransactions.rows).toEqual([]);
    expect((await readPaidEntitlement(planChange.b)).active).toBe(false);
  },
);
it('消耗的证据无法授权第二个新的年度链', async () => {
  const planChange = await prepareApplePlanChange();
  facts.push(planChange.target);
  await synchronizeStoreAccount(await accountId(planChange.b));
  const extra = structuredClone(planChange.target);
  extra.id = 'rc_second';
  extra.originalId = 'second_chain';
  extra.transactions[0]!.id = 'second_year';
  facts.push(extra);

  await expect(synchronizeStoreAccount(await accountId(planChange.b))).rejects.toMatchObject({
    reason: 'ownership_conflict',
  });
  expect(
    (
      await database.pool.query(
        "SELECT count(*) n FROM billing_store_transactions WHERE interval='year'",
      )
    ).rows[0].n,
  ).toBe('1');
});
