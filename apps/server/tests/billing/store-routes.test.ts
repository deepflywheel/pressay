import { createHmac, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { configureBillingFixture, billingUser, acceptance, fakeProvider } from './fixture.js';
import { configureStoreBilling } from '../../src/modules/billing/store-runtime.js';
import { registerBillingRoutes } from '../../src/modules/billing/routes.js';
import { installHttpSemantics } from '../../src/platform/http/http-semantics.js';
import { RevenueCatProvider } from '../../src/modules/billing/store-provider.js';
import { registerStoreWebhook } from '../../src/modules/billing/store-routes.js';
let db: EmbeddedPostgresDatabase;
let app: FastifyInstance;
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
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 30000);
afterAll(async () => {
  __setPoolForTests(null);
  await db?.stop();
});
beforeEach(async () => {
  await db.pool.query('TRUNCATE users,billing_accounts,billing_events,billing_tasks CASCADE');
  configureBillingFixture(fakeProvider());
  configureStoreBilling(config, {
    event: (...args) => new RevenueCatProvider(config).event(...args),
    subscriptions: async () => [],
    importStripe: async () => {},
  });
  app = Fastify();
  installHttpSemantics(app);
  await app.register(async (a) => registerBillingRoutes(a), { prefix: '/api' });
  await registerStoreWebhook(app);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

it('[billing.store-webhook-session-independent] 供应商通知不依赖用户会话或客户端版本声明', async () => {
  const raw = JSON.stringify({
    api_version: '1.0',
    event: { id: 'without-session', type: 'TEST', event_timestamp_ms: Date.now() },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = `t=${timestamp},v1=${createHmac('sha256', config.webhookSigningSecret).update(`${timestamp}.`).update(raw).digest('hex')}`;

  const response = await app.inject({
    method: 'POST',
    url: '/api/billing/revenuecat-webhook',
    payload: raw,
    headers: {
      'content-type': 'application/json',
      authorization: config.webhookAuthorization,
      'x-revenuecat-webhook-signature': signature,
      cookie: 'pressay_session=not-a-session',
      'x-df-client': 'not-a-client',
    },
  });
  expect(response.statusCode).toBe(200);
  expect(response.body).toBe('');
  expect((await db.pool.query('SELECT provider_event_id FROM billing_events')).rows).toEqual([
    { provider_event_id: 'without-session' },
  ]);
});
it('[billing.store-api-surface] Bearer 会话读取自己的商店上下文、创建意图并更新结果，拒绝额外字段与跨账户查询', async () => {
  const user = await billingUser();
  const session = await sessionRepository.create(user, 3600);
  const headers = { authorization: `Bearer ${session.token}` };

  const anonymousContext = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/store-orders/context',
    payload: { store: 'apple' },
  });

  expect(anonymousContext.statusCode).toBe(401);

  const context = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/store-orders/context',
    headers,
    payload: { store: 'apple' },
  });
  expect(context.statusCode).toBe(200);
  expect(context.headers['cache-control']).toBe('no-store');
  expect(context.json().appUserId).not.toBe(user);

  const payload = {
    requestId: randomUUID(),
    store: 'apple',
    productId: 'pressay_pro_monthly_v1',
    basePlanId: null,
    subscriptionId: null,
    acceptance,
  };

  const forgedIdentity = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/store-orders',
    headers,
    payload: { ...payload, appUserId: 'forged' },
  });

  expect(forgedIdentity.statusCode).toBe(400);

  const purchase = await app.inject({
    method: 'POST',
    url: '/api/v1/billing/store-orders',
    headers,
    payload,
  });
  expect(purchase.statusCode).toBe(202);

  const id = purchase.json().id;

  const outcome = await app.inject({
    method: 'POST',
    url: `/api/v1/billing/store-orders/${id}/outcome`,
    headers,
    payload: { outcome: 'started' },
  });
  expect(outcome.statusCode).toBe(202);
  expect(outcome.json().state).toBe('pending');

  const other = await sessionRepository.create(await billingUser(), 3600);
  expect(
    (
      await app.inject({
        url: `/api/v1/billing/store-orders/${id}`,
        headers: { authorization: `Bearer ${other.token}` },
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/billing/store-orders/reconcile',
        headers,
      })
    ).statusCode,
  ).toBe(202);
});
it('[billing.store-webhook-http] Webhook 鉴权失败返回 401，持久接收后返回 200 空体，同 ID 改摘要返回 400，写库失败返回 500', async () => {
  const raw = JSON.stringify({
    api_version: '1.0',
    event: { id: 'test', type: 'TEST', event_timestamp_ms: Date.now() },
  });
  const t = Math.floor(Date.now() / 1000);
  const sign = (body: string) =>
    `t=${t},v1=${createHmac('sha256', config.webhookSigningSecret).update(`${t}.`).update(body).digest('hex')}`;
  const headers = {
    'content-type': 'application/json',
    authorization: config.webhookAuthorization,
    'x-revenuecat-webhook-signature': sign(raw),
  };

  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/billing/revenuecat-webhook',
        headers: { ...headers, authorization: 'wrong' },
        payload: raw,
      })
    ).statusCode,
  ).toBe(401);

  const response = await app.inject({
    method: 'POST',
    url: '/api/billing/revenuecat-webhook',
    headers,
    payload: raw,
  });
  expect(response.statusCode).toBe(200);
  expect(response.body).toBe('');
  expect((await db.pool.query('SELECT status FROM billing_events')).rows).toEqual([
    { status: 'ignored' },
  ]);

  const changed = raw + ' ';

  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/billing/revenuecat-webhook',
        headers: { ...headers, 'x-revenuecat-webhook-signature': sign(changed) },
        payload: changed,
      })
    ).statusCode,
  ).toBe(400);

  await db.pool.query(
    `CREATE FUNCTION reject_store_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected database failure'; END $$`,
  );
  await db.pool.query(
    'CREATE TRIGGER reject_store_event BEFORE INSERT ON billing_events FOR EACH ROW EXECUTE FUNCTION reject_store_event()',
  );
  try {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/billing/revenuecat-webhook',
          headers,
          payload: raw,
        })
      ).statusCode,
    ).toBe(500);
  } finally {
    await db.pool.query('DROP TRIGGER reject_store_event ON billing_events');
    await db.pool.query('DROP FUNCTION reject_store_event()');
  }
});
