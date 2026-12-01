import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { usageRecordRepository } from '../../src/data-access/usage-record.repository.js';
import { hasQuotaRemaining } from '../../src/modules/speech-runs/quota.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import {
  storeContext,
  reconcileStorePurchases,
} from '../../src/modules/billing/store-repository.js';
import { processStoreAccount } from '../../src/modules/billing/store-service.js';
import {
  claimTasks,
  finishTask,
  readBillingMetrics,
} from '../../src/modules/billing/repository.js';
import { settlePayment, settleRefund } from '../../src/modules/billing/settlement.js';
import {
  STORE_PRODUCTS,
  type StoreBillingConfig,
  type StoreProvider,
  type StoreSubscription,
} from '../../src/modules/billing/store-model.js';
import {
  billingUser,
  configureBillingFixture,
  metadata,
  prepareMonthlyStripePayment,
} from './fixture.js';

// External facts are controllable; databases, migrations, task leases, fulfillment transactions, and account authorizations are all implemented in a real-world manner.
const config: StoreBillingConfig = {
  projectId: 'proj_minimum',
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
  stripePublicKey: '',
  reviewSandboxEnabled: false,
};
let database: EmbeddedPostgresDatabase;
let observations: StoreSubscription[];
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
  await database.pool.query('DELETE FROM billing_metrics');
  configureBillingFixture();
  observations = [];
  provider = {
    event: vi.fn(),
    subscriptions: vi.fn(async () => structuredClone(observations)),
    importStripe: vi.fn(async () => undefined),
  };
  configureStoreBilling(config, provider);
  vi.stubEnv('PRESSAY_REVENUECAT_PROJECT_ID', config.projectId);
  vi.stubEnv('PRESSAY_REVENUECAT_SECRET_KEY', config.secretKey);
  vi.stubEnv('PRESSAY_REVENUECAT_WEBHOOK_AUTHORIZATION', config.webhookAuthorization);
  vi.stubEnv('PRESSAY_REVENUECAT_WEBHOOK_SIGNING_SECRET', config.webhookSigningSecret);
  resetServerEnvForTests();
});
afterEach(() => vi.unstubAllEnvs());

async function sync(user: string) {
  await reconcileStorePurchases(user);
  const account = await database.pool.query<{ id: string }>(
    'SELECT id FROM billing_accounts WHERE user_id=$1',
    [user],
  );
  const tasks = await claimTasks(
    100,
    randomUUID(),
    new Date(Date.now() + 1),
    new Date(Date.now() + 300_000),
  );
  const task = tasks.find(
    (row) => row.kind === 'store_account' && row.target_id === account.rows[0]!.id,
  );
  expect(task, '核对必须领取真实持久任务').toBeDefined();
  // When receiving batches from other accounts at the same time, complete them normally without occupying the lease and discarding them.
  for (const other of tasks) {
    if (other.kind !== 'store_account' || other.id === task!.id) continue;
    assert(other.target_id, '商店账户核对任务必须有目标账户');
    await processStoreAccount(other.target_id, other);
    await finishTask(other, false);
  }
  await processStoreAccount(account.rows[0]!.id, task!);
  await finishTask(task!, false);
}

async function storeFacts(
  user: string,
  store: 'apple' | 'google_play',
  interval: 'month' | 'year' = 'month',
): Promise<StoreSubscription> {
  const context = await storeContext(user, store);
  const product = STORE_PRODUCTS[store].find((row) => row.interval === interval)!;
  const start = new Date(Date.now() - 3_600_000);
  // The specific start and end times are observed by the provider, and calendar calculations are not implemented here.
  const end = new Date(
    Date.UTC(
      start.getUTCFullYear() + (interval === 'year' ? 1 : 0),
      start.getUTCMonth() + (interval === 'month' ? 1 : 0),
      1,
    ),
  );
  const id = randomUUID();
  return {
    id,
    originalId: `tx_${id}`,
    store,
    environment: 'sandbox',
    appId: store === 'apple' ? config.appleAppId! : config.googleAppId!,
    appUserId: context.appUserId,
    originalAppUserId: context.appUserId,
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
        id: `tx_${id}`,
        ...product,
        purchasedAt: start,
        expiresAt: end,
        effectiveExpiresAt: end,
        paid: true,
      },
    ],
  };
}

it('[LC-04/RC-02] 未过期 Apple 所有者无法在另一账号拥有相同购买意图时收集新购买', async () => {
  vi.mocked(provider.subscriptions).mockImplementation(async (appUserId) =>
    structuredClone(observations.filter((row) => row.appUserId === appUserId)),
  );
  const a = await billingUser();
  const b = await billingUser();
  const remote = await storeFacts(a, 'apple');
  const oldStart = new Date(Date.now() - 1_200_000);
  const oldEnd = new Date(Date.now() - 600_000);
  remote.startsAt = oldStart;
  remote.endsAt = oldEnd;
  remote.state = 'expired';
  remote.autoRenews = false;
  remote.accessExpiresAt = null;
  remote.transactions[0] = {
    ...remote.transactions[0]!,
    purchasedAt: oldStart,
    expiresAt: oldEnd,
    effectiveExpiresAt: oldEnd,
  };
  observations = [remote];
  await sync(a);
  const bContext = await storeContext(b, 'apple');
  const { prepareStorePurchase, recordStorePurchaseOutcome } =
    await import('../../src/modules/billing/store-repository.js');
  const intent = await prepareStorePurchase(b, {
    requestId: randomUUID(),
    store: 'apple',
    productId: remote.productId,
    basePlanId: null,
    subscriptionId: null,
    acceptance: { termsVersion: '2026-11-05', refundPolicyVersion: '2026-11-05', locale: 'en-US' },
  });
  await recordStorePurchaseOutcome(b, intent.id, 'started');
  const newStart = new Date();
  const newEnd = new Date(newStart.getTime() + 900_000);
  remote.state = 'active';
  remote.autoRenews = true;
  remote.endsAt = newEnd;
  remote.accessExpiresAt = newEnd;
  remote.transactions.push({
    ...remote.transactions[0]!,
    id: 'new-account-period',
    purchasedAt: newStart,
    expiresAt: newEnd,
    effectiveExpiresAt: newEnd,
  });

  await expect(sync(a)).rejects.toMatchObject({ reason: 'ownership_conflict' });
  expect((await readPaidEntitlement(a)).active).toBe(false);
  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('1');

  remote.appUserId = bContext.appUserId;

  await sync(b);
  expect((await readPaidEntitlement(b)).active).toBe(true);
  expect((await readPaidEntitlement(a)).active).toBe(false);

  const owners = await database.pool.query(
    'SELECT a.user_id FROM billing_store_transactions t JOIN billing_accounts a ON a.id=t.billing_account_id WHERE t.provider_transaction_id=$1',
    ['new-account-period'],
  );
  expect(owners.rows).toEqual([{ user_id: b }]);
});

it.each([
  ['apple', 'month'],
  ['apple', 'year'],
  ['google_play', 'month'],
  ['google_play', 'year'],
] as const)(
  '[LC-06/LC-10] %s %s 连续两次续期、重放与精确到期不重发或赠送时长',
  async (store, interval) => {
    const user = await billingUser();
    const remote = await storeFacts(user, store, interval);
    const dates = (
      interval === 'month'
        ? ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']
        : ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28']
    ).map((day) => new Date(`${day}T12:00:00Z`));
    remote.startsAt = dates[0]!;
    remote.transactions = [];
    observations = [remote];
    for (let cycle = 0; cycle < 3; cycle++) {
      remote.transactions.push({
        id: `${remote.originalId}_${cycle}`,
        productId: remote.productId,
        basePlanId: remote.basePlanId,
        interval,
        purchasedAt: dates[cycle]!,
        expiresAt: dates[cycle + 1]!,
        effectiveExpiresAt: dates[cycle + 1]!,
        paid: true,
      });
      remote.endsAt = dates[cycle + 1]!;
      remote.accessExpiresAt = remote.endsAt;
      await sync(user);
      await sync(user);
      expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
        String(cycle + 1),
      );
      expect(
        (await database.pool.query('SELECT count(*) n FROM billing_store_transactions')).rows[0].n,
      ).toBe(String(cycle + 1));
      const end = dates[cycle + 1]!;
      expect(await readPaidEntitlement(user, new Date(end.getTime() - 1))).toEqual({
        active: true,
        paidThrough: end.toISOString(),
      });
      expect(await readPaidEntitlement(user, end)).toEqual({ active: false, paidThrough: null });
      expect(await readPaidEntitlement(user, new Date(end.getTime() + 1))).toEqual({
        active: false,
        paidThrough: null,
      });
    }

    expect(await readBillingMetrics()).toEqual({
      monthlyProUsersTotal: interval === 'month' ? 1 : 0,
      yearlyProUsersTotal: interval === 'year' ? 1 : 0,
    });
  },
);

it('[LC-06] Stripe 首购与连续两次续期各自落账，乱序重放不重复累计', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const payments = [0, 1, 2].map((cycle) => {
    const start = purchase.start + cycle * 2_592_000;
    const end = start + 2_592_000;
    const intent = `pi_minimum_${cycle}`;
    const charge = `ch_minimum_${cycle}`;
    return {
      ...purchase.payment,
      invoice: {
        ...purchase.payment.invoice,
        id: `in_minimum_${cycle}`,
        billingReason: cycle ? 'subscription_cycle' : 'subscription_create',
        paymentIntentIds: [intent],
        chargeIds: [charge],
        payments: [
          { ...purchase.payment.invoice.payments[0]!, paymentIntentId: intent, chargeId: charge },
        ],
        lines: [{ ...purchase.payment.invoice.lines[0]!, periodStart: start, periodEnd: end }],
      },
      intent: { ...purchase.payment.intent, id: intent, latestChargeId: charge },
      charge: { ...purchase.payment.charge, id: charge, paymentIntentId: intent },
    };
  });
  for (const cycle of [0, 1, 2, 0, 2, 1])
    await settlePayment(purchase.subscription, payments[cycle]!);

  expect((await database.pool.query('SELECT id FROM billing_orders')).rows).toEqual([
    { id: purchase.order.id },
  ]);

  for (const table of ['billing_transactions', 'billing_tax_entries', 'billing_grants'])
    expect((await database.pool.query(`SELECT count(*) n FROM ${table}`)).rows[0].n).toBe('3');

  expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 1, yearlyProUsersTotal: 0 });
});

it.each(['stripe', 'apple', 'google_play'] as const)(
  '[LC-05] %s 实际付费授权放行额度已耗尽用户，退款后重新拒绝',
  async (source) => {
    const purchase = await prepareMonthlyStripePayment();
    const user = await userRepository.findById(purchase.user);
    expect(user).not.toBeNull();

    await usageRecordRepository.record({
      userId: purchase.user,
      feature: 'dictate',
      rawWordCount: 50_000,
      wordCount: 50_000,
      asrDurationMs: 1000,
      detectedLanguage: 'zh',
      requestId: randomUUID(),
    });
    expect(await hasQuotaRemaining(user!)).toBe(false);

    if (source === 'stripe') await settlePayment(purchase.subscription, purchase.payment);
    else {
      observations = [await storeFacts(purchase.user, source)];
      await sync(purchase.user);
    }

    expect(await hasQuotaRemaining(user!)).toBe(true);

    if (source === 'stripe')
      await settleRefund(
        {
          id: 're_quota',
          livemode: false,
          amount: 1500,
          currency: 'usd',
          status: 'succeeded',
          chargeId: purchase.payment.charge.id,
          paymentIntentId: purchase.payment.intent.id,
          createdAt: Math.floor(Date.now() / 1000),
          reason: null,
          failureReason: null,
          metadata,
        },
        null,
      );
    else {
      observations[0]!.transactions[0]!.paid = false;
      observations[0]!.transactions[0]!.effectiveExpiresAt =
        observations[0]!.transactions[0]!.purchasedAt;
      await sync(purchase.user);
    }

    expect(await hasQuotaRemaining(user!)).toBe(false);
  },
);

it.each([
  ['stripe', 'apple'],
  ['apple', 'stripe'],
  ['stripe', 'google_play'],
  ['google_play', 'stripe'],
  ['apple', 'google_play'],
  ['google_play', 'apple'],
] as const)('[XC-03/XC-04] %s 退款后 %s 继续有效，重复核对不重发', async (removed, retained) => {
  const stripe = await prepareMonthlyStripePayment();
  const sources = [removed, retained];
  if (sources.includes('stripe')) await settlePayment(stripe.subscription, stripe.payment);
  for (const store of ['apple', 'google_play'] as const)
    if (sources.includes(store)) observations.push(await storeFacts(stripe.user, store));

  await sync(stripe.user);
  expect((await readPaidEntitlement(stripe.user)).active).toBe(true);

  if (removed === 'stripe') {
    await settleRefund(
      {
        id: 're_minimum',
        livemode: false,
        amount: 1500,
        currency: 'usd',
        status: 'succeeded',
        chargeId: stripe.payment.charge.id,
        paymentIntentId: stripe.payment.intent.id,
        createdAt: Math.floor(Date.now() / 1000),
        reason: null,
        failureReason: null,
        metadata,
      },
      null,
    );
  } else {
    const remote = observations.find((row) => row.store === removed)!;
    remote.state = 'revoked';
    remote.autoRenews = false;
    remote.accessExpiresAt = null;
    remote.transactions[0]!.paid = false;
    remote.transactions[0]!.effectiveExpiresAt = remote.transactions[0]!.purchasedAt;
  }
  await sync(stripe.user);
  await sync(stripe.user);
  expect((await readPaidEntitlement(stripe.user)).active).toBe(true);

  const remaining = observations.find((row) => row.store === retained);
  if (remaining) {
    const end = remaining.transactions[0]!.expiresAt;
    expect((await readPaidEntitlement(stripe.user)).paidThrough).toBe(end.toISOString());
  } else
    expect((await readPaidEntitlement(stripe.user)).paidThrough).toBe(
      new Date(stripe.end * 1000).toISOString(),
    );

  expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
  expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 1, yearlyProUsersTotal: 0 });
});
