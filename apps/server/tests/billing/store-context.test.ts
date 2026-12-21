import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { withTransaction, __setPoolForTests } from '../../src/platform/db/database.js';
import { prepareStorePurchase, storeContext } from '../../src/modules/billing/store-repository.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import type { StoreProvider } from '../../src/modules/billing/store-model.js';
import { scheduleStoreMaintenance } from '../../src/modules/billing/maintenance.js';
import { executeBillingOperation } from '../../src/modules/billing/operations.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { acceptance, billingUser, configureBillingFixture, fakeProvider } from './fixture.js';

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
let database: EmbeddedPostgresDatabase;
let store: StoreProvider;
let stripe: ReturnType<typeof fakeProvider>;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
});
afterAll(async () => {
  __setPoolForTests(null);
  await database?.stop();
});
beforeEach(async () => {
  await database.pool.query('TRUNCATE users,billing_accounts,billing_tasks CASCADE');
  stripe = fakeProvider();
  configureBillingFixture(stripe);
  store = {
    event: vi.fn(),
    subscriptions: vi.fn(async () => []),
    importStripe: vi.fn(async () => {}),
  };
  configureStoreBilling(config, store);
});
afterEach(() => vi.unstubAllEnvs());

it('[billing.store-context-local-identity] 并发 context 只创建稳定随机身份，不触发供应商购买或 Stripe Customer', async () => {
  const user = await billingUser();
  const contexts = await Promise.all([
    storeContext(user, 'apple'),
    storeContext(user, 'google_play'),
    storeContext(user, 'apple'),
  ]);
  expect(new Set(contexts.map((context) => context.appUserId)).size).toBe(1);
  expect(contexts[0]!.appUserId).not.toBe(user);
  expect(contexts[0]!.appUserId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
  expect(
    (
      await database.pool.query(
        'SELECT provider_customer_id, provider_account_id FROM billing_accounts',
      )
    ).rows,
  ).toEqual([{ provider_customer_id: null, provider_account_id: null }]);

  for (const method of Object.values(stripe))
    if (vi.isMockFunction(method)) expect(method).not.toHaveBeenCalled();

  expect(store.subscriptions).not.toHaveBeenCalled();
  expect(store.importStripe).not.toHaveBeenCalled();
  expect((await database.pool.query('SELECT count(*) n FROM billing_store_orders')).rows[0].n).toBe(
    '0',
  );
});

it('[billing.store-context-missing-channel] 停止 Apple 新购后仍返回同一个恢复身份', async () => {
  const user = await billingUser();
  const originalContext = await storeContext(user, 'apple');
  expect(originalContext).toMatchObject({ canPurchase: true, purchaseBlockedReason: null });

  configureStoreBilling({ ...config, appleEnabled: false }, store);
  const pausedContext = await storeContext(user, 'apple');

  expect(pausedContext).toMatchObject({
    appUserId: originalContext.appUserId,
    canPurchase: false,
    purchaseBlockedReason: 'disabled',
  });
  expect(store.subscriptions).not.toHaveBeenCalled();
});

it.each([
  { storeName: 'Apple', storeKind: 'apple', fields: { appleAppId: '' }, missing: 'App ID' },
  { storeName: 'Apple', storeKind: 'apple', fields: { applePublicKey: '' }, missing: '公钥' },
  {
    storeName: 'Google Play',
    storeKind: 'google_play',
    fields: { googleAppId: '' },
    missing: 'App ID',
  },
  {
    storeName: 'Google Play',
    storeKind: 'google_play',
    fields: { googlePublicKey: '' },
    missing: '公钥',
  },
] as const)('$storeName 缺少$missing时拒绝返回购买上下文', async ({ storeKind, fields }) => {
  const user = await billingUser();
  configureStoreBilling({ ...config, ...fields }, store);

  await expect(storeContext(user, storeKind)).rejects.toThrow();

  expect(store.subscriptions).not.toHaveBeenCalled();
});

async function insertSubscription(userId: string, provider = 'google_play'): Promise<string> {
  await storeContext(userId, 'google_play');
  const accountId = (
    await database.pool.query('SELECT id FROM billing_accounts WHERE user_id=$1', [userId])
  ).rows[0].id;
  const id = randomUUID();
  await database.pool.query(
    `INSERT INTO billing_store_subscriptions (
    id,billing_account_id,provider,environment,project_id,app_id,store_app_id,provider_subscription_id,
    product_id,base_plan_id,interval,status,auto_renews,access_expires_at,ownership_reference,observed_at,created_at,updated_at
  ) VALUES ($1,$2,$3,'sandbox','proj_pressay',$4,'test.app',$5,'pressay_pro','monthly','month','active',true,
    now()+interval '1 day','verified',now(),now(),now())`,
    [id, accountId, provider, provider === 'apple' ? 'app_apple' : 'app_google', randomUUID()],
  );
  return id;
}

it('[billing.store-replacement-owner] Google 周期替换拒绝他人订阅、Apple 订阅与已失效续扣关系', async () => {
  const user = await billingUser();
  const other = await billingUser();
  const foreign = await insertSubscription(other);
  const apple = await insertSubscription(user, 'apple');
  const own = await insertSubscription(user);
  const request = (subscriptionId: string) => ({
    requestId: randomUUID(),
    store: 'google_play' as const,
    productId: 'pressay_pro',
    basePlanId: 'yearly',
    subscriptionId,
    acceptance,
  });
  for (const subscriptionId of [foreign, apple])
    await expect(prepareStorePurchase(user, request(subscriptionId))).rejects.toThrow();
  for (const expression of [
    'auto_renews=false',
    "status='expired'",
    "access_expires_at=now()-interval '1 second'",
    "pending_product_id='pressay_pro'",
  ]) {
    await database.pool.query(
      `UPDATE billing_store_subscriptions SET status='active',auto_renews=true,access_expires_at=now()+interval '1 day',pending_product_id=NULL WHERE id=$1`,
      [own],
    );
    await database.pool.query(`UPDATE billing_store_subscriptions SET ${expression} WHERE id=$1`, [
      own,
    ]);
    await expect(prepareStorePurchase(user, request(own))).rejects.toThrow();
  }

  await database.pool.query(
    "UPDATE billing_store_subscriptions SET status='active',auto_renews=true,access_expires_at=now()+interval '1 day',pending_product_id=NULL WHERE id=$1",
    [own],
  );
  expect(await prepareStorePurchase(user, request(own))).toMatchObject({ state: 'prepared' });
  expect(
    (await database.pool.query('SELECT subscription_id FROM billing_store_orders')).rows,
  ).toEqual([{ subscription_id: own }]);
});

async function financialFixture() {
  const userId = await billingUser();
  const subscriptionId = await insertSubscription(userId);
  const accountId = (
    await database.pool.query('SELECT id FROM billing_accounts WHERE user_id=$1', [userId])
  ).rows[0].id as string;
  const transactionId = randomUUID();
  const grantId = randomUUID();
  await database.pool.query(
    `INSERT INTO billing_store_transactions (
    id,billing_account_id,provider,environment,project_id,app_id,store_app_id,subscription_id,provider_transaction_id,
    original_transaction_id,product_id,base_plan_id,interval,seller_entity,purchased_at,starts_at,ends_at,verification_reference,created_at
  ) VALUES ($1,$2,'google_play','sandbox','proj_pressay','app_google','test.app',$3,$4,$4,'pressay_pro','monthly',
    'month','deepflywheel_hk',now()-interval '9 years',now()-interval '9 years',now()-interval '8 years','test:verified',now()-interval '9 years')`,
    [transactionId, accountId, subscriptionId, randomUUID()],
  );
  await database.pool.query(
    `INSERT INTO billing_grants (id,billing_account_id,store_transaction_id,basis,source_key,provider,
    seller_entity,plan,starts_at,ends_at,created_at) VALUES ($1,$2,$3,'store_transaction',$4,'google_play',
    'deepflywheel_hk','pro',now()-interval '9 years',now()-interval '8 years',now()-interval '9 years')`,
    [grantId, accountId, transactionId, `store:test:${transactionId}`],
  );
  return { userId, accountId, subscriptionId, transactionId, grantId };
}

async function insertIntent(
  accountId: string,
  state: string,
  transactionId: string | null = null,
  age = '91 days',
) {
  const id = randomUUID();
  await database.pool.query(
    `INSERT INTO billing_store_orders (
    id,billing_account_id,provider,environment,project_id,app_id,request_id,request_digest,product_id,base_plan_id,interval,
    terms_version,refund_policy_version,acceptance_locale,accepted_at,state,expires_at,transaction_id,created_at,updated_at
  ) VALUES ($1,$2,'google_play','sandbox','proj_pressay','app_google',$1,'digest','pressay_pro','monthly','month',
    'v1','v1','en-US',now()-$5::interval,$3,now()-$5::interval,$4,now()-$5::interval,now()-$5::interval)`,
    [id, accountId, state, transactionId, age],
  );
  return id;
}

it('pressay-rf-2026-11-06-5 说明待处理购买，同时保留购买保护且不泄露另一账号', async () => {
  const owner = await billingUser();
  const other = await billingUser();
  await storeContext(owner, 'google_play');
  const accountId = (
    await database.pool.query('SELECT id FROM billing_accounts WHERE user_id=$1', [owner])
  ).rows[0].id;

  const id = await insertIntent(accountId, 'attention');
  expect(await storeContext(owner, 'google_play')).toMatchObject({
    canPurchase: false,
    purchaseBlockedReason: 'existing_purchase',
  });
  expect(await storeContext(other, 'google_play')).toMatchObject({
    canPurchase: true,
    purchaseBlockedReason: null,
  });
  expect(
    (await database.pool.query('SELECT state FROM billing_store_orders WHERE id=$1', [id])).rows,
  ).toEqual([{ state: 'attention' }]);
});

it('商店账户跨多页按项目完整排队，重复调度只唤醒已完成的任务并保留运行中租约', async () => {
  await database.pool.query(
    `INSERT INTO billing_accounts(id,realm,provider,environment,revenuecat_project_id,revenuecat_app_user_id,detached_at,created_at,updated_at)
     SELECT gen_random_uuid(),'global','stripe','sandbox',CASE WHEN n=502 THEN 'other' ELSE $1 END,
            gen_random_uuid(),now(),now(),now() FROM generate_series(1,502) n`,
    [config.projectId],
  );
  await scheduleStoreMaintenance();
  const tasks = await database.pool.query(
    `SELECT t.target_id FROM billing_tasks t JOIN billing_accounts a ON a.id=t.target_id
     WHERE t.kind='store_account' AND t.state='pending' AND a.revenuecat_project_id=$1
     AND t.business_key='store:' || a.revenuecat_project_id || ':account:' || t.target_id::text`,
    [config.projectId],
  );
  expect(tasks.rowCount).toBe(501);
  const active = tasks.rows[0].target_id;
  const token = randomUUID();
  await database.pool.query("UPDATE billing_tasks SET state='complete'");
  await database.pool.query(
    "UPDATE billing_tasks SET state='running',lease_token=$2,lease_expires_at=now()+interval '5 minutes' WHERE target_id=$1",
    [active, token],
  );
  await scheduleStoreMaintenance();
  expect(
    (await database.pool.query("SELECT id FROM billing_tasks WHERE state='pending'")).rowCount,
  ).toBe(500);
  expect(
    (
      await database.pool.query(
        "SELECT target_id,lease_token,rerun_requested FROM billing_tasks WHERE state='running'",
      )
    ).rows,
  ).toEqual([{ target_id: active, lease_token: token, rerun_requested: true }]);
});

it('[billing.store-intent-retention] 90 天只清无成交终态，保留法律同意、在途结果和法律保全', async () => {
  const paidPurchase = await financialFixture();
  const expired = await insertIntent(paidPurchase.accountId, 'expired');
  const deferred = await insertIntent(paidPurchase.accountId, 'fulfilled');
  const retained = [
    await insertIntent(paidPurchase.accountId, 'fulfilled', paidPurchase.transactionId),
    await insertIntent(paidPurchase.accountId, 'pending'),
    await insertIntent(paidPurchase.accountId, 'attention'),
    await insertIntent(paidPurchase.accountId, 'expired', null, '89 days'),
  ];
  const held = await financialFixture();
  retained.push(await insertIntent(held.accountId, 'expired'));
  await database.pool.query(
    "UPDATE billing_accounts SET retention_hold_reference='legal:hold' WHERE id=$1",
    [held.accountId],
  );
  await scheduleStoreMaintenance();
  const ids = (await database.pool.query('SELECT id FROM billing_store_orders')).rows.map(
    (row) => row.id,
  );

  expect(ids.sort()).toEqual(retained.sort());
  expect(ids).not.toContain(expired);
  expect(ids).not.toContain(deferred);
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
  ).toBe('2');
});

it('[billing.store-financial-retention] 财务满七年才可受审计清理商店关联表，保全与未完成任务始终阻止', async () => {
  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', 'finance@example.com');
  resetServerEnvForTests();
  const actor = await userRepository.findOrCreateByEmail('finance@example.com');
  const token = (
    await withTransaction((client) => sessionRepository.createAdmin(actor.id, 3600, client))
  ).token;
  const paidPurchase = await financialFixture();
  await insertIntent(paidPurchase.accountId, 'fulfilled', paidPurchase.transactionId, '9 years');
  await database.pool.query(
    "UPDATE billing_accounts SET user_id=NULL,detached_at=now()-interval '8 years' WHERE id=$1",
    [paidPurchase.accountId],
  );
  const command = {
    operation: 'retention_purge',
    environment: 'sandbox',
    accountId: paidPurchase.accountId,
    reason: '财务期限核验',
  };

  await expect(executeBillingOperation(command, token)).rejects.toThrow();

  await database.pool.query(
    "UPDATE billing_store_subscriptions SET status='expired',auto_renews=false,access_expires_at=now()-interval '8 years' WHERE id=$1",
    [paidPurchase.subscriptionId],
  );
  await database.pool.query(
    "UPDATE billing_accounts SET retention_hold_reference='legal:hold' WHERE id=$1",
    [paidPurchase.accountId],
  );
  await expect(executeBillingOperation(command, token)).rejects.toThrow();

  await database.pool.query(
    'UPDATE billing_accounts SET retention_hold_reference=NULL WHERE id=$1',
    [paidPurchase.accountId],
  );
  const taskId = randomUUID();

  await database.pool.query(
    `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,next_attempt_at,created_at,updated_at)
    VALUES($1,'store_reconciliation',$2,$3,'attention',now(),now(),now())`,
    [taskId, paidPurchase.transactionId, `retention:${taskId}`],
  );
  await expect(executeBillingOperation(command, token)).rejects.toThrow();

  await database.pool.query("UPDATE billing_tasks SET state='complete' WHERE id=$1", [taskId]);
  await database.pool.query(
    "UPDATE billing_store_transactions SET ends_at=now()-interval '6 years' WHERE id=$1",
    [paidPurchase.transactionId],
  );
  await expect(executeBillingOperation(command, token)).rejects.toThrow();

  await database.pool.query(
    "UPDATE billing_store_transactions SET ends_at=now()-interval '8 years' WHERE id=$1",
    [paidPurchase.transactionId],
  );
  expect(await executeBillingOperation(command, token)).toEqual({ state: 'purged' });

  for (const table of [
    'billing_accounts',
    'billing_store_subscriptions',
    'billing_store_transactions',
    'billing_store_orders',
    'billing_grants',
    'billing_tasks',
  ]) {
    expect((await database.pool.query(`SELECT count(*) n FROM ${table}`)).rows[0].n).toBe('0');
  }

  expect(
    (
      await database.pool.query(
        "SELECT after_json FROM admin_audit_logs WHERE action='billing_operation'",
      )
    ).rows[0].after_json,
  ).toMatchObject({ operation: 'retention_purge', state: 'purged' });
});

it('[billing.store-transfer-retention] 旧账户清理保留仍关联活跃订阅的转移依据，到期后不删除新账户', async () => {
  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', 'finance@example.com');
  resetServerEnvForTests();
  const actor = await userRepository.findOrCreateByEmail('finance@example.com');
  const token = (
    await withTransaction((client) => sessionRepository.createAdmin(actor.id, 3600, client))
  ).token;
  const paidPurchase = await financialFixture();
  const nextUser = await billingUser();
  await storeContext(nextUser, 'google_play');
  const nextAccount = (
    await database.pool.query('SELECT id FROM billing_accounts WHERE user_id=$1', [nextUser])
  ).rows[0].id;
  await database.pool.query(
    "UPDATE billing_accounts SET user_id=NULL,detached_at=now()-interval '8 years' WHERE id=$1",
    [paidPurchase.accountId],
  );
  await database.pool.query(
    'UPDATE billing_store_subscriptions SET billing_account_id=$2 WHERE id=$1',
    [paidPurchase.subscriptionId, nextAccount],
  );
  await database.pool.query(
    `INSERT INTO billing_store_ownership_transfers
    (id,subscription_id,subscription_revision,from_account_id,to_account_id,environment,project_id,verification_reference,created_at)
    VALUES($1,$2,1,$3,$4,'sandbox','proj_pressay','verified:transfer',now()-interval '8 years')`,
    [randomUUID(), paidPurchase.subscriptionId, paidPurchase.accountId, nextAccount],
  );
  const command = {
    operation: 'retention_purge',
    environment: 'sandbox',
    accountId: paidPurchase.accountId,
    reason: '财务期限核验',
  };

  await expect(executeBillingOperation(command, token)).rejects.toThrow();

  await database.pool.query(
    "UPDATE billing_store_subscriptions SET status='expired',auto_renews=false,access_expires_at=now()-interval '6 years' WHERE id=$1",
    [paidPurchase.subscriptionId],
  );
  await expect(executeBillingOperation(command, token)).rejects.toThrow();
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_ownership_transfers')).rows[0]
      .n,
  ).toBe('1');

  await database.pool.query(
    "UPDATE billing_store_subscriptions SET access_expires_at=now()-interval '8 years' WHERE id=$1",
    [paidPurchase.subscriptionId],
  );
  expect(await executeBillingOperation(command, token)).toEqual({ state: 'purged' });
  expect(
    (await database.pool.query('SELECT billing_account_id FROM billing_store_subscriptions')).rows,
  ).toEqual([{ billing_account_id: nextAccount }]);
  expect((await database.pool.query('SELECT id FROM billing_accounts')).rows).toEqual([
    { id: nextAccount },
  ]);
  expect(
    (await database.pool.query('SELECT count(*) n FROM billing_store_ownership_transfers')).rows[0]
      .n,
  ).toBe('0');
});
