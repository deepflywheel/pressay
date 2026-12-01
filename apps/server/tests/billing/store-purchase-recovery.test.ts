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
  storePurchaseView,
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
async function prepareExpiredAppleHistory() {
  const a = await billingUser();
  const b = await billingUser();
  const aContext = await storeContext(a, 'apple');
  const bContext = await storeContext(b, 'apple');
  const product = STORE_PRODUCTS.apple[0]!;
  const start = new Date(Date.now() - 3_600_000);
  const end = new Date(start.getTime() + 900_000);
  const sub: StoreSubscription = {
    id: 'rc_subscription',
    originalId: 'historical_tx',
    appId: config.appleAppId,
    store: 'apple',
    environment: 'sandbox',
    appUserId: aContext.appUserId,
    originalAppUserId: aContext.appUserId,
    ...product,
    state: 'expired',
    autoRenews: false,
    startsAt: start,
    endsAt: end,
    accessExpiresAt: null,
    pendingProductId: null,
    pendingBasePlanId: null,
    transactions: [
      {
        id: 'historical_tx',
        ...product,
        purchasedAt: start,
        expiresAt: end,
        effectiveExpiresAt: end,
        paid: true,
      },
    ],
  };
  facts = [sub];
  await synchronizeStoreAccount(await accountId(a));
  const request = () => ({
    requestId: randomUUID(),
    store: 'apple' as const,
    productId: product.productId,
    basePlanId: null,
    subscriptionId: null,
    acceptance,
  });
  const intent = await prepareStorePurchase(b, request());
  await recordStorePurchaseOutcome(b, intent.id, 'started');
  await recordStorePurchaseOutcome(b, intent.id, 'unknown');
  // Reconstruct the first-round legacy state: a real payment was recorded under A,
  // while B's matching request remained unresolved. Never mutate production data.
  await database.pool.query(
    `UPDATE billing_store_orders SET accepted_at=$2,expires_at=$3 WHERE id=$1`,
    [intent.id, new Date(start.getTime() - 5_000), new Date(start.getTime() + 895_000)],
  );
  const history = (await database.pool.query('SELECT * FROM billing_grants')).rows;
  return { a, b, bContext, sub, intent, request, history };
}
it('[billing.store-history-recovery] 校验过期的苹果历史解锁块 B 而不移动或复制 A 赠款；下次购买属于 B', async () => {
  const expiredApplePurchase = await prepareExpiredAppleHistory();
  expect(await storeContext(expiredApplePurchase.b, 'apple')).toMatchObject({
    canPurchase: false,
    pendingOrderId: expiredApplePurchase.intent.id,
  });
  expect((await storeContext(expiredApplePurchase.a, 'apple')).pendingOrderId).toBeUndefined();
  expect(
    (await storeContext(expiredApplePurchase.b, 'google_play')).pendingOrderId,
  ).toBeUndefined();

  expiredApplePurchase.sub.appUserId = expiredApplePurchase.bContext.appUserId; // Official SDK has transferred the expired receipt.
  await synchronizeStoreAccount(await accountId(expiredApplePurchase.b));
  await synchronizeStoreAccount(await accountId(expiredApplePurchase.b));
  expect(
    (await storePurchaseView(expiredApplePurchase.intent.id, expiredApplePurchase.b)).state,
  ).toBe('fulfilled');
  expect(await storeContext(expiredApplePurchase.b, 'apple')).toMatchObject({ canPurchase: true });
  expect((await storeContext(expiredApplePurchase.b, 'apple')).pendingOrderId).toBeUndefined();
  expect((await database.pool.query('SELECT * FROM billing_grants')).rows).toEqual(
    expiredApplePurchase.history,
  );
  expect((await readPaidEntitlement(expiredApplePurchase.a)).active).toBe(false);
  expect((await readPaidEntitlement(expiredApplePurchase.b)).active).toBe(false);

  const next = await prepareStorePurchase(expiredApplePurchase.b, expiredApplePurchase.request());
  await recordStorePurchaseOutcome(expiredApplePurchase.b, next.id, 'started');
  const start = new Date();
  const end = new Date(start.getTime() + 900_000);
  expiredApplePurchase.sub.state = 'active';
  expiredApplePurchase.sub.autoRenews = true;
  expiredApplePurchase.sub.startsAt = start;
  expiredApplePurchase.sub.endsAt = end;
  expiredApplePurchase.sub.accessExpiresAt = end;
  expiredApplePurchase.sub.transactions.push({
    ...expiredApplePurchase.sub.transactions[0]!,
    id: 'new_b_payment',
    purchasedAt: start,
    expiresAt: end,
    effectiveExpiresAt: end,
  });

  await synchronizeStoreAccount(await accountId(expiredApplePurchase.b));
  expect((await storePurchaseView(next.id, expiredApplePurchase.b)).state).toBe('fulfilled');
  expect((await readPaidEntitlement(expiredApplePurchase.b)).active).toBe(true);
  expect((await readPaidEntitlement(expiredApplePurchase.a)).active).toBe(false);

  const owner = await database.pool.query(
    'SELECT billing_account_id FROM billing_store_transactions WHERE provider_transaction_id=$1',
    ['new_b_payment'],
  );
  expect(owner.rows).toEqual([{ billing_account_id: await accountId(expiredApplePurchase.b) }]);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
});
it('[billing.store-history-recovery-resumed] 续接的付款单在过期历史中途转移时保留意图；新付款归 B', async () => {
  // 1.4.0 iOS B31 Final: B continues payment after A expires, receiving the transferred history first, followed by the current payment.
  const f = await prepareExpiredAppleHistory();
  const claimed = await recordStorePurchaseOutcome(f.b, f.intent.id, 'resume');
  expect(claimed).toMatchObject({ state: 'pending' });
  f.sub.appUserId = f.bContext.appUserId;
  await synchronizeStoreAccount(await accountId(f.b));
  expect((await storePurchaseView(f.intent.id, f.b)).state).toBe('pending');
  // Apple has launched a new subscription chain for this redesign. The original customers tracked by RevenueCat remain A.
  const start = new Date();
  const end = new Date(start.getTime() + 900_000);
  facts.push({
    ...structuredClone(f.sub),
    id: 'rc_resubscription',
    originalId: 'resumed_b_payment',
    state: 'active',
    autoRenews: true,
    startsAt: start,
    endsAt: end,
    accessExpiresAt: end,
    transactions: [
      {
        ...f.sub.transactions[0]!,
        id: 'resumed_b_payment',
        purchasedAt: start,
        expiresAt: end,
        effectiveExpiresAt: end,
      },
    ],
  });
  await synchronizeStoreAccount(await accountId(f.b));
  const owner = await database.pool.query(
    'SELECT id,billing_account_id FROM billing_store_transactions WHERE provider_transaction_id=$1',
    ['resumed_b_payment'],
  );
  expect(owner.rows.map((r) => r.billing_account_id)).toEqual([await accountId(f.b)]);
  expect(await storePurchaseView(f.intent.id, f.b)).toMatchObject({ state: 'fulfilled' });
  expect(
    (
      await database.pool.query('SELECT transaction_id FROM billing_store_orders WHERE id=$1', [
        f.intent.id,
      ])
    ).rows[0].transaction_id,
  ).toBe(owner.rows[0].id);
  expect((await readPaidEntitlement(f.b)).active).toBe(true);
  expect((await readPaidEntitlement(f.a)).active).toBe(false);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
});
it('[billing.store-history-recovery-lapsed-attempt] 续接的付款单租约过期且未付款时，仍由已核验的历史关闭', async () => {
  const f = await prepareExpiredAppleHistory();
  await recordStorePurchaseOutcome(f.b, f.intent.id, 'resume');
  await database.pool.query(
    "UPDATE billing_store_orders SET attempt_expires_at=now()-interval '1 second' WHERE id=$1",
    [f.intent.id],
  );
  f.sub.appUserId = f.bContext.appUserId;
  await synchronizeStoreAccount(await accountId(f.b));
  expect((await storePurchaseView(f.intent.id, f.b)).state).toBe('fulfilled');
  expect((await database.pool.query('SELECT * FROM billing_grants')).rows).toEqual(f.history);
  expect(await storeContext(f.b, 'apple')).toMatchObject({ canPurchase: true });
});
type ExpiredApplePurchase = Awaited<ReturnType<typeof prepareExpiredAppleHistory>>;

it.each<{
  reason: string;
  arrange: (purchase: ExpiredApplePurchase) => void | Promise<unknown>;
  expectedError?: { reason: string };
}>([
  {
    reason: 'Apple 收据未转移',
    arrange: async ({ a, sub }) => {
      sub.appUserId = (await storeContext(a, 'apple')).appUserId;
    },
  },
  {
    reason: '商店响应缺少历史交易',
    arrange: ({ sub }) => {
      sub.transactions = [];
    },
  },
  {
    reason: '交易发生在意图有效期之后',
    arrange: ({ intent }) =>
      database.pool.query(
        "UPDATE billing_store_orders SET accepted_at = accepted_at - interval '1 day', expires_at = expires_at - interval '1 day' WHERE id = $1",
        [intent.id],
      ),
  },
  {
    reason: 'App 不匹配',
    arrange: ({ intent }) =>
      database.pool.query("UPDATE billing_store_orders SET app_id = 'other' WHERE id = $1", [
        intent.id,
      ]),
  },
  {
    reason: 'RevenueCat 项目不匹配',
    arrange: ({ intent }) =>
      database.pool.query("UPDATE billing_store_orders SET project_id = 'other' WHERE id = $1", [
        intent.id,
      ]),
  },
  {
    reason: '商店不匹配',
    arrange: ({ intent }) =>
      database.pool.query(
        "UPDATE billing_store_orders SET provider = 'google_play' WHERE id = $1",
        [intent.id],
      ),
  },
  {
    reason: '商品不匹配',
    arrange: ({ intent }) =>
      database.pool.query("UPDATE billing_store_orders SET product_id = 'other' WHERE id = $1", [
        intent.id,
      ]),
  },
  {
    reason: '两份意图同时匹配一笔历史交易',
    arrange: ({ intent }) =>
      database.pool.query(
        `INSERT INTO billing_store_orders
     SELECT (jsonb_populate_record(NULL::billing_store_orders,
       to_jsonb(original) || jsonb_build_object('id', $2::text, 'request_id', $3::text))).*
     FROM billing_store_orders original WHERE id = $1`,
        [intent.id, randomUUID(), randomUUID()],
      ),
  },
  {
    reason: '原订阅仍将续费',
    arrange: ({ sub }) => {
      sub.autoRenews = true;
    },
  },
  {
    reason: '原订阅仍在有效期内',
    expectedError: { reason: 'ownership_conflict' },
    arrange: async ({ sub }) => {
      sub.accessExpiresAt = new Date(Date.now() + 900_000);
      sub.state = 'active';
      await database.pool.query('UPDATE billing_store_subscriptions SET access_expires_at = $1', [
        sub.accessExpiresAt,
      ]);
    },
  },
])(
  '[billing.store-history-recovery-guard] $reason时购买保持待核对且不授予权益',
  async ({ arrange, expectedError }) => {
    const purchase = await prepareExpiredAppleHistory();
    const { b: buyer, bContext, sub, intent, history } = purchase;
    sub.appUserId = bContext.appUserId;
    await arrange(purchase);

    const reconciliation = synchronizeStoreAccount(await accountId(buyer));
    if (expectedError) await expect(reconciliation).rejects.toMatchObject(expectedError);
    else await reconciliation;

    expect((await storePurchaseView(intent.id, buyer)).state).toBe('attention');
    expect((await storeContext(buyer, 'apple')).canPurchase).toBe(false);
    expect((await database.pool.query('SELECT * FROM billing_grants')).rows).toEqual(history);
    expect((await readPaidEntitlement(buyer)).active).toBe(false);
  },
);
