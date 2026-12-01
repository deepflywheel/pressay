import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import {
  storeContext,
  reconcileStorePurchases,
} from '../../src/modules/billing/store-repository.js';
import { synchronizeStoreAccount } from '../../src/modules/billing/store-service.js';
import {
  type StoreProvider,
  type StoreSubscription,
} from '../../src/modules/billing/store-model.js';
import { billingUser, configureBillingFixture } from './fixture.js';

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
it('[billing.store-refresh-completion] 接受的任务在核实处理完成之前仍待完成；重新运行和关注仍待完成', async () => {
  const user = await billingUser();
  expect((await storeContext(user, 'apple')).reconciliationPending).toBe(false);

  await reconcileStorePurchases(user);
  expect((await storeContext(user, 'apple')).reconciliationPending).toBe(true);

  const billingAccountId = await accountId(user);
  await synchronizeStoreAccount(billingAccountId);
  expect((await storeContext(user, 'apple')).reconciliationPending).toBe(false);

  await database.pool.query('UPDATE billing_tasks SET rerun_requested=true WHERE target_id=$1', [
    billingAccountId,
  ]);
  expect((await storeContext(user, 'apple')).reconciliationPending).toBe(true);

  await database.pool.query(
    "UPDATE billing_tasks SET state='attention',rerun_requested=false WHERE target_id=$1",
    [billingAccountId],
  );
  expect((await storeContext(user, 'apple')).reconciliationPending).toBe(true);

  const other = await billingUser();
  expect((await storeContext(other, 'apple')).reconciliationPending).toBe(false);
});
it('商店查询已发出时仍显示待核对，结果提交后才显示完成', async () => {
  const user = await billingUser();
  await storeContext(user, 'apple');
  const billingAccountId = await accountId(user);
  let resolveProviderResponse!: (subscriptions: StoreSubscription[]) => void;
  const providerResponse = new Promise<StoreSubscription[]>((resolve) => {
    resolveProviderResponse = resolve;
  });
  vi.mocked(provider.subscriptions).mockReturnValueOnce(providerResponse);

  const reconciliation = synchronizeStoreAccount(billingAccountId);
  try {
    await vi.waitFor(() => expect(provider.subscriptions).toHaveBeenCalledTimes(1));

    expect((await storeContext(user, 'apple')).reconciliationPending).toBe(true);
  } finally {
    resolveProviderResponse([]);
    await reconciliation;
  }

  expect((await storeContext(user, 'apple')).reconciliationPending).toBe(false);
});
