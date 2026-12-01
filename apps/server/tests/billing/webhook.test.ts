import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { BILLING_STRIPE_WEBHOOK_ENDPOINT } from '@pressay/contracts';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import * as logger from '../../src/platform/logger.js';
import { PressayStripeProvider } from '../../src/modules/billing/provider.js';
import { registerBillingWebhook } from '../../src/modules/billing/routes.js';
import { billingTestConfig, configureBillingFixture, fakeProvider } from './fixture.js';

let database: EmbeddedPostgresDatabase;
let app: ReturnType<typeof Fastify>;
let assertAccount: () => Promise<void>;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
}, 30000);
afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
});
beforeEach(async () => {
  await database.pool.query('TRUNCATE billing_events,billing_tasks CASCADE');
  const actual = new PressayStripeProvider(billingTestConfig);
  const provider = fakeProvider();
  provider.event = actual.event.bind(actual);
  assertAccount = vi.fn(async () => undefined);
  provider.assertAccount = assertAccount;
  configureBillingFixture(provider);
  vi.spyOn(logger, 'logServerEvent').mockImplementation(() => undefined);
  app = Fastify();
  await registerBillingWebhook(app);
});
afterEach(async () => {
  await app.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const sdk = new Stripe(billingTestConfig.secretKey);
const sentinel = 'private-fixture-token-and-checkout-url-must-not-persist';
function payload(override: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'evt_pressay_signed',
    object: 'event',
    type: 'invoice.paid',
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: 'in_pressay_signed', object: 'invoice', internal_fixture: sentinel } },
    ...override,
  });
}
function signature(raw: string, timestamp?: number): string {
  return sdk.webhooks.generateTestHeaderString({
    payload: raw,
    secret: billingTestConfig.webhookSecret,
    ...(timestamp ? { timestamp } : {}),
  });
}
function send(raw: string, signed = signature(raw)) {
  return app.inject({
    method: 'POST',
    url: BILLING_STRIPE_WEBHOOK_ENDPOINT.path,
    headers: { 'content-type': 'application/json', 'stripe-signature': signed },
    payload: raw,
  });
}
async function expectEmpty(): Promise<void> {
  expect((await database.pool.query('SELECT id FROM billing_events')).rows).toEqual([]);
  expect((await database.pool.query('SELECT id FROM billing_tasks')).rows).toEqual([]);
}

it.each([
  {
    reason: '原始请求字节在签名后被改动',
    request: (raw: string) => ({ body: `${raw} `, header: signature(raw) }),
  },
  { reason: '签名无效', request: (raw: string) => ({ body: raw, header: 't=1,v1=bad' }) },
  {
    reason: '签名已过一小时',
    request: (raw: string) => ({
      body: raw,
      header: signature(raw, Math.floor(Date.now() / 1000) - 3600),
    }),
  },
  {
    reason: 'Sandbox 收到 Live 事件',
    request: () => {
      const body = payload({ livemode: true });
      return { body, header: signature(body) };
    },
  },
  {
    reason: '事件属于其他 Stripe 账户',
    request: () => {
      const body = payload({ account: 'acct_foreign' });
      return { body, header: signature(body) };
    },
  },
])('$reason时返回 400，数据库无事件或任务', async ({ request }) => {
  const { body, header } = request(payload());

  const response = await send(body, header);

  expect(response.statusCode).toBe(400);
  await expectEmpty();
  expect(assertAccount).not.toHaveBeenCalled();
});

it('[billing.event-deduplication] 相同签名事件只落库一次，同一事件 ID 的不同字节触发告警', async () => {
  const raw = payload();
  const signed = signature(raw);

  const first = await send(raw, signed);
  expect(first.statusCode).toBe(204);
  expect(first.body).toBe('');
  expect((await send(raw, signed)).statusCode).toBe(204);

  const accepted = (await database.pool.query('SELECT * FROM billing_events')).rows;

  expect(accepted).toHaveLength(1);
  expect(accepted[0]).toMatchObject({
    environment: 'sandbox',
    provider_account_id: billingTestConfig.accountId,
    provider_event_id: 'evt_pressay_signed',
    object_id: 'in_pressay_signed',
    status: 'accepted',
    payload_digest: createHash('sha256').update(raw).digest('hex'),
  });
  expect((await database.pool.query('SELECT kind, target_id FROM billing_tasks')).rows).toEqual([
    { kind: 'event', target_id: accepted[0].id },
  ]);

  const changed = payload({
    data: { object: { id: 'in_different', object: 'invoice', internal_fixture: sentinel } },
  });

  expect((await send(changed)).statusCode).toBe(400);
  expect((await database.pool.query('SELECT * FROM billing_events')).rows).toEqual(accepted);
  expect((await database.pool.query('SELECT id FROM billing_tasks')).rows).toHaveLength(1);
  expect(logger.logServerEvent).toHaveBeenCalledWith('warn', {
    eventName: 'billing.webhook.rejected',
    decisionReason: 'payload_conflict',
    retryable: false,
  });

  const serialized = JSON.stringify([accepted, vi.mocked(logger.logServerEvent).mock.calls]);
  for (const forbidden of [
    sentinel,
    signed,
    billingTestConfig.webhookSecret,
    billingTestConfig.secretKey,
    raw,
  ]) {
    expect(serialized).not.toContain(forbidden);
  }

  expect(
    vi
      .mocked(logger.logServerEvent)
      .mock.calls.every(
        ([, event]) => Object.keys(event).sort().join(',') === 'decisionReason,eventName,retryable',
      ),
  ).toBe(true);
});

it('缺失签名被拒绝，未知事件忽略无金融工作', async () => {
  const missing = await app.inject({
    method: 'POST',
    url: BILLING_STRIPE_WEBHOOK_ENDPOINT.path,
    headers: { 'content-type': 'application/json' },
    payload: payload(),
  });
  expect(missing.statusCode).toBe(400);

  await expectEmpty();
  expect(logger.logServerEvent).toHaveBeenCalledWith('warn', {
    eventName: 'billing.webhook.rejected',
    decisionReason: 'invalid_envelope',
    retryable: false,
  });
  expect(
    (await send(payload({ type: 'product.updated', data: { object: { id: 'prod_fixture' } } })))
      .statusCode,
  ).toBe(204);
  expect(
    (await database.pool.query('SELECT status, object_type FROM billing_events')).rows,
  ).toEqual([{ status: 'ignored', object_type: 'unknown' }]);
  expect((await database.pool.query('SELECT id FROM billing_tasks')).rows).toEqual([]);
});

it('收件箱与任务编辑同步回滚；重试成功后存储恢复', async () => {
  const raw = payload();
  await database.pool.query('ALTER TABLE billing_tasks RENAME TO billing_tasks_hidden');
  try {
    expect((await send(raw)).statusCode).toBe(500);
    expect((await database.pool.query('SELECT id FROM billing_events')).rows).toEqual([]);
    expect(logger.logServerEvent).toHaveBeenCalledWith('warn', {
      eventName: 'billing.webhook.rejected',
      decisionReason: 'ingestion_failed',
      retryable: true,
    });
  } finally {
    await database.pool.query('ALTER TABLE billing_tasks_hidden RENAME TO billing_tasks');
  }

  expect((await send(raw)).statusCode).toBe(204);
  expect((await database.pool.query('SELECT id FROM billing_events')).rows).toHaveLength(1);
  expect((await database.pool.query('SELECT id FROM billing_tasks')).rows).toHaveLength(1);
});
