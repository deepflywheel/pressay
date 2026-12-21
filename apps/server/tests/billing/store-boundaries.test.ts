import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_ERROR_RESPONSE_SCHEMA,
  BILLING_STORE_CONTEXT_SCHEMA,
  type BillingStorePurchaseRequest,
} from '@pressay/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import {
  prepareStorePurchase,
  recordStorePurchaseOutcome,
  reconcileStorePurchases,
  storeContext,
  storePurchaseView,
} from '../../src/modules/billing/store-repository.js';
import { processStoreAccount } from '../../src/modules/billing/store-service.js';
import { accountView, claimTasks, finishTask, one } from '../../src/modules/billing/repository.js';
import { settlePayment } from '../../src/modules/billing/settlement.js';
import { registerBillingRoutes } from '../../src/modules/billing/routes.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { installHttpSemantics } from '../../src/platform/http/http-semantics.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import type { StoreProvider, StoreSubscription } from '../../src/modules/billing/store-model.js';
import {
  acceptance,
  billingUser,
  configureBillingFixture,
  fakeProvider,
  prepareMonthlyStripePayment,
} from './fixture.js';

let database: EmbeddedPostgresDatabase;
let provider: StoreProvider;
const config = {
  projectId: 'proj_boundary',
  secretKey: 'sk_boundary',
  webhookAuthorization: 'a'.repeat(32),
  webhookSigningSecret: 's'.repeat(32),
  appleAppId: 'app_apple',
  applePublicKey: 'appl_boundary',
  appleEnabled: true,
  googleAppId: 'app_google',
  googlePackageName: 'com.deepflywheel.pressay',
  googlePublicKey: 'goog_boundary',
  googleEnabled: true,
  stripePublicKey: 'strp_boundary',
  reviewSandboxEnabled: false,
};
const request = (): BillingStorePurchaseRequest => ({
  requestId: randomUUID(),
  store: 'apple',
  productId: 'pressay_pro_monthly_v1',
  basePlanId: null,
  subscriptionId: null,
  acceptance,
});

describe('store HTTP boundaries', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = Fastify();
    installHttpSemantics(app);
    await app.register(
      async (instance) => {
        registerBillingRoutes(instance);
        registerMeRoutes(instance);
      },
      { prefix: '/api' },
    );
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
  });

  async function session() {
    const user = await billingUser();
    const token = (await sessionRepository.create(user, 3600)).token;
    return { user, token, headers: { authorization: `Bearer ${token}` } };
  }

  it('[billing.store-account-scope] 账号视图只暴露了所有者商店，而现在的客户仍然接收 Pro', async () => {
    const owner = await session();
    const other = await session();
    const remote = await verifiedSubscription(owner.user);
    provider.subscriptions = vi.fn(async () => [remote]);
    const { account, task } = await accountTask(owner.user);
    await processStoreAccount(account.id, task);
    const own = await app.inject({ url: '/api/v1/billing/account', headers: owner.headers });
    const foreign = await app.inject({ url: '/api/v1/billing/account', headers: other.headers });
    expect(own.statusCode).toBe(200);
    expect(own.json().storeSubscriptions).toHaveLength(1);
    expect(own.json().entitlement.source).toBe('pro');
    expect(own.json().actions).toEqual([]);
    expect(foreign.statusCode).toBe(200);
    expect(foreign.json().storeSubscriptions).toEqual([]);
    expect(foreign.json().entitlement.source).toBe('free');

    const me = await app.inject({ url: '/api/v1/me', headers: owner.headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().entitlement.source).toBe('pro');
  });

  it('[billing.store-business-errors] 无效输入、缺少购买意图、过期同意和禁止购买均沿用对应的 API 错误', async () => {
    const buyerSession = await session();
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/store-orders',
      headers: buyerSession.headers,
      payload: { ...request(), unknown: true },
    });
    const missing = await app.inject({
      url: `/api/v1/billing/store-orders/${randomUUID()}`,
      headers: buyerSession.headers,
    });
    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/store-orders',
      headers: buyerSession.headers,
      payload: { ...request(), acceptance: { ...acceptance, termsVersion: '2026-11-02' } },
    });
    configureStoreBilling({ ...config, appleEnabled: false }, provider);
    const unavailable = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/store-orders',
      headers: buyerSession.headers,
      payload: request(),
    });
    for (const [response, status, code] of [
      [invalid, 400, 'invalid_request'],
      [missing, 404, 'not_found'],
      [conflict, 409, 'conflict'],
      [unavailable, 503, 'upstream_unavailable'],
    ] as const) {
      expect(response.statusCode).toBe(status);
      expect(API_ERROR_RESPONSE_SCHEMA.parse(response.json()).code).toBe(code);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('[billing.store-cookie-origin] 计费拒绝缺席和来自外国的曲奇，接受同一来源的会话', async () => {
    const buyerSession = await session();
    for (const origin of [undefined, 'null', 'https://evil.example']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/billing/orders',
        headers: { cookie: `pressay_session=${buyerSession.token}`, ...(origin ? { origin } : {}) },
        payload: { requestId: randomUUID(), offerId: 'pressay_pro_monthly_usd_v2', acceptance },
      });
      expect(response.statusCode).toBe(403);
      expect(API_ERROR_RESPONSE_SCHEMA.parse(response.json()).code).toBe('forbidden');
    }

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/orders',
      headers: {
        cookie: `pressay_session=${buyerSession.token}`,
        origin: 'http://127.0.0.1:10041',
      },
      payload: { requestId: randomUUID(), offerId: 'pressay_pro_monthly_usd_v2', acceptance },
    });
    expect(response.statusCode).toBe(202);
  });

  it('[billing.store-bearer-authentication] 一个有效的持单人不需要来源；索赔的移动平台从不替换证书', async () => {
    const buyerSession = await session();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/store-orders/context',
          headers: buyerSession.headers,
          payload: { store: 'apple' },
        })
      ).statusCode,
    ).toBe(200);

    const forged = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/store-orders/context',
      headers: { 'x-client-platform': 'ios' },
      payload: { store: 'apple' },
    });
    expect(forged.statusCode).toBe(401);
    expect(API_ERROR_RESPONSE_SCHEMA.parse(forged.json()).code).toBe('unauthorized');
  });

  it('[billing.store-credential-challenge] 已撤销存储会话返回现有的错误信封和实际的认证质疑', async () => {
    const buyerSession = await session();
    await sessionRepository.revoke(buyerSession.token);
    for (const [headers, scheme] of [
      [buyerSession.headers, 'Bearer'],
      [{ cookie: `pressay_session=${buyerSession.token}` }, 'Cookie'],
    ] as const) {
      const response = await app.inject({ url: '/api/v1/billing/account', headers });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe(
        `${scheme} realm="pressay", error="invalid_token"`,
      );
      expect(API_ERROR_RESPONSE_SCHEMA.parse(response.json()).code).toBe('unauthorized');
    }
  });

  it('[billing.store-private-response] 每个采购回复都是无仓库的，上下文只暴露公众的 SDK 配置', async () => {
    const buyerSession = await session();
    const context = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/store-orders/context',
      headers: buyerSession.headers,
      payload: { store: 'apple' },
    });
    expect(context.headers['cache-control']).toBe('no-store');
    expect(context.json().sdkPublicKey).toBe(config.applePublicKey);

    for (const secret of [
      config.secretKey,
      config.webhookAuthorization,
      config.webhookSigningSecret,
    ])
      expect(context.body).not.toContain(secret);

    expect(
      BILLING_STORE_CONTEXT_SCHEMA.parse({
        ...context.json<Record<string, unknown>>(),
        futureField: 'ignored',
      }),
    ).not.toHaveProperty('futureField');

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/store-orders',
      headers: buyerSession.headers,
      payload: request(),
    });
    expect(created.statusCode).toBe(202);

    const id = created.json().id as string;
    const responses = [
      created,
      await app.inject({
        url: `/api/v1/billing/store-orders/${id}`,
        headers: buyerSession.headers,
      }),
      await app.inject({
        method: 'POST',
        url: `/api/v1/billing/store-orders/${id}/outcome`,
        headers: buyerSession.headers,
        payload: { outcome: 'started' },
      }),
      await app.inject({
        method: 'POST',
        url: '/api/v1/billing/store-orders/reconcile',
        headers: buyerSession.headers,
      }),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBeLessThan(300);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('[billing.store-local-polling] 只有车主才能对当地的意图进行民意调查并且投票从不给供应商打电话', async () => {
    const buyerSession = await session();
    const purchase = await prepareStorePurchase(buyerSession.user, request());
    const before = vi.mocked(provider.subscriptions).mock.calls.length;

    expect(
      (
        await app.inject({
          url: `/api/v1/billing/store-orders/${purchase.id}`,
          headers: buyerSession.headers,
        })
      ).statusCode,
    ).toBe(200);

    const other = await session();
    const hidden = await app.inject({
      url: `/api/v1/billing/store-orders/${purchase.id}`,
      headers: other.headers,
    });
    expect(hidden.statusCode).toBe(404);
    expect(API_ERROR_RESPONSE_SCHEMA.parse(hidden.json()).code).toBe('not_found');
    expect(vi.mocked(provider.subscriptions).mock.calls.length).toBe(before);
  });

  it('[billing.store-reconcile-merge]重复调节请求，将一项持久任务合并，无法购买或授权', async () => {
    const buyerSession = await session();
    await storeContext(buyerSession.user, 'apple');
    for (let index = 0; index < 3; index += 1) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/billing/store-orders/reconcile',
            headers: buyerSession.headers,
          })
        ).statusCode,
      ).toBe(202);
    }

    expect(
      (await database.pool.query("SELECT count(*) n FROM billing_tasks WHERE kind='store_account'"))
        .rows[0].n,
    ).toBe('1');
    expect(
      (await database.pool.query('SELECT count(*) n FROM billing_store_orders')).rows[0].n,
    ).toBe('0');
    expect(provider.subscriptions).not.toHaveBeenCalled();
    expect(provider.importStripe).not.toHaveBeenCalled();
    expect((await readPaidEntitlement(buyerSession.user)).active).toBe(false);
  });
});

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

async function verifiedSubscription(user: string): Promise<StoreSubscription> {
  const context = await storeContext(user, 'apple');
  const start = new Date(Date.now() - 1000);
  const end = new Date(Date.now() + 86400000);
  return {
    id: 'rc_subscription',
    originalId: 'store_original',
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
        id: 'store_transaction',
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

async function accountTask(user: string) {
  await reconcileStorePurchases(user);
  const account = (await one<{ id: string }>('SELECT id FROM billing_accounts WHERE user_id=$1', [
    user,
  ]))!;
  const tasks = await claimTasks(
    100,
    randomUUID(),
    new Date(Date.now() + 10),
    new Date(Date.now() + 300000),
  );
  const task = tasks.find((value) => value.target_id === account.id)!;
  expect(task).toBeDefined();
  return { account, task };
}

describe('store purchase boundaries', () => {
  it('[billing.store-overlapping-sources] Stripe、苹果和 Google 赠款共享一项持续权益并暴露购买冲突', async () => {
    const stripe = await prepareMonthlyStripePayment();
    await settlePayment(stripe.subscription, stripe.payment);
    const apple = await verifiedSubscription(stripe.user);
    const google: StoreSubscription = {
      ...apple,
      id: 'rc_google',
      originalId: 'google_original',
      appId: 'app_google',
      store: 'google_play',
      productId: 'pressay_pro',
      basePlanId: 'monthly',
      transactions: [
        {
          ...apple.transactions[0]!,
          id: 'google_transaction',
          productId: 'pressay_pro',
          basePlanId: 'monthly',
        },
      ],
    };
    for (const [sub, days] of [
      [apple, 40],
      [google, 50],
    ] as const) {
      const end = new Date(stripe.end * 1000 + days * 86400000);
      sub.endsAt = end;
      sub.accessExpiresAt = end;
      sub.transactions[0]!.expiresAt = end;
      sub.transactions[0]!.effectiveExpiresAt = end;
    }
    provider.subscriptions = vi.fn(async () => [apple, google]);
    const { account, task } = await accountTask(stripe.user);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect(await readPaidEntitlement(stripe.user)).toEqual({
      active: true,
      paidThrough: google.endsAt!.toISOString(),
    });

    const view = await accountView(stripe.user, 'pro');
    expect(view.hasPurchaseConflict).toBe(true);
    expect(view.storeSubscriptions?.map((sub) => sub.provider).sort()).toEqual([
      'apple',
      'google_play',
    ]);
    expect(view.purchasableOfferIds).toEqual([]);
    expect((await storeContext(stripe.user, 'apple')).canPurchase).toBe(false);
    expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
      '3',
    );
    expect(
      (await database.pool.query('SELECT monthly_pro_users_total n FROM billing_metrics')).rows[0]
        .n,
    ).toBe('1');

    google.transactions[0]!.effectiveExpiresAt = google.transactions[0]!.purchasedAt;
    google.state = 'revoked';
    google.autoRenews = false;
    google.accessExpiresAt = null;
    const next = await accountTask(stripe.user);
    await processStoreAccount(next.account.id, next.task);
    expect(await readPaidEntitlement(stripe.user)).toEqual({
      active: true,
      paidThrough: apple.endsAt!.toISOString(),
    });
  });

  it.each<{ reason: string; change: Partial<BillingStorePurchaseRequest> }>([
    {
      reason: '服务条款过期',
      change: { acceptance: { ...acceptance, termsVersion: '2026-11-02' } },
    },
    {
      reason: '退款条款过期',
      change: { acceptance: { ...acceptance, refundPolicyVersion: '2026-11-02' } },
    },
    { reason: 'Apple 商品未知', change: { productId: 'unknown_product' } },
    { reason: 'Apple 请求使用 Google Play 商品', change: { productId: 'pressay_pro' } },
    { reason: 'Apple 请求带有 Google Play 基础方案', change: { basePlanId: 'monthly' } },
    {
      reason: 'Google Play 请求使用未知周期',
      change: { store: 'google_play', productId: 'pressay_pro', basePlanId: 'weekly' },
    },
    {
      reason: 'Google Play 请求使用 Apple 商品',
      change: { store: 'google_play', productId: 'pressay_pro_monthly_v1', basePlanId: 'monthly' },
    },
  ])(
    '[billing.store-request-boundary] $reason时拒绝请求，且不创建意图或权益',
    async ({ change }) => {
      const user = await billingUser();
      const purchaseRequest = { ...request(), ...change };

      await expect(prepareStorePurchase(user, purchaseRequest)).rejects.toMatchObject({
        code: 'conflict',
      });

      expect((await database.pool.query('SELECT id FROM billing_store_orders')).rows).toEqual([]);
      expect((await database.pool.query('SELECT id FROM billing_grants')).rows).toEqual([]);
      expect((await readPaidEntitlement(user)).active).toBe(false);
    },
  );

  it('[billing.store-outcome-finality] 旧订单过期后不能启动购买，新订单履约后重放客户端结果不改变权益', async () => {
    const user = await billingUser();
    const expired = await prepareStorePurchase(user, request());
    // The first order expired before the retry was accepted, regardless of test speed.
    await database.pool.query(
      `UPDATE billing_store_orders SET accepted_at=now()-interval '17 minutes',
        expires_at=now()-interval '2 minutes' WHERE id=$1`,
      [expired.id],
    );
    await expect(recordStorePurchaseOutcome(user, expired.id, 'started')).rejects.toMatchObject({
      code: 'conflict',
    });
    expect((await storePurchaseView(expired.id, user)).state).toBe('expired');

    const purchase = await prepareStorePurchase(user, request());
    await recordStorePurchaseOutcome(user, purchase.id, 'started');
    await recordStorePurchaseOutcome(user, purchase.id, 'pending');
    await recordStorePurchaseOutcome(user, purchase.id, 'pending');
    await expect(prepareStorePurchase(user, request())).rejects.toMatchObject({ code: 'conflict' });
    expect((await readPaidEntitlement(user)).active).toBe(false);

    const remote = await verifiedSubscription(user);
    await database.pool.query(
      "UPDATE billing_store_orders SET accepted_at=now()-interval '1 minute' WHERE id=$1",
      [purchase.id],
    );
    provider.subscriptions = vi.fn(async () => [remote]);
    const { account, task } = await accountTask(user);
    await processStoreAccount(account.id, task);
    await finishTask(task, false);
    expect((await storePurchaseView(expired.id, user)).state).toBe('expired');
    expect((await storePurchaseView(purchase.id, user)).state).toBe('fulfilled');
    for (const outcome of ['cancelled', 'unknown', 'pending', 'started'] as const) {
      expect((await recordStorePurchaseOutcome(user, purchase.id, outcome)).state).toBe(
        'fulfilled',
      );
    }

    expect((await readPaidEntitlement(user)).active).toBe(true);
    expect((await database.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe(
      '1',
    );
  });

  it('[billing.store-provider-identity-boundary] 错配的客户、应用程序、存储或环境会反弹每个财务事实', async () => {
    const user = await billingUser();
    const valid = await verifiedSubscription(user);
    const cases: Partial<StoreSubscription>[] = [
      { appUserId: randomUUID() },
      { appId: 'app_other' },
      { store: 'google_play' },
      { environment: 'live' },
    ];
    for (const change of cases) {
      provider.subscriptions = vi.fn(async () => [{ ...valid, ...change }]);
      const { account, task } = await accountTask(user);
      await expect(processStoreAccount(account.id, task)).rejects.toMatchObject({
        code: 'upstream_unavailable',
      });
      await finishTask(task, true, 'reference_mismatch');
      for (const table of [
        'billing_store_subscriptions',
        'billing_store_transactions',
        'billing_grants',
        'billing_metrics',
      ]) {
        expect((await database.pool.query(`SELECT count(*) n FROM ${table}`)).rows[0].n).toBe('0');
      }
      expect((await readPaidEntitlement(user)).active).toBe(false);
    }
  });
});
