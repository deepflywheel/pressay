import { productRepository } from '../../src/data-access/product.repository.js';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLAIM_BETA_PRO_ENDPOINT,
  CREATE_WEBSITE_SESSION_ENDPOINT,
  GET_ME_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
} from '@pressay/contracts';

import { resetServerEnvForTests } from '../../src/config/env.js';
import { betaProRepository } from '../../src/data-access/beta-pro.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { adminService } from '../../src/modules/admin/service.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { registerProductRoutes } from '../../src/modules/product/route.js';
import { getPool } from '../../src/platform/db/database.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Test Pilot Pro available for purchase.
 *
 * Claiming is an automated action using the website Cookie session: it writes a record, does not modify the plan, and does not generate an audit.
 * Regarding the rights and privileges related to /v1/me… The system follows the same rules as before. When the switch is turned off, a 403 error will be reported. However, if the rewards have already been received, the account will revert back to its original state, i.e., it will become “Free”.
 */

const CLAIMER = 'beta-claimer@pressay.ai';
const ADMIN = 'owner@pressay.ai';

process.env['NODE_ENV'] = 'test';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = ADMIN;
process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = '50000';

useIsolatedDatabase();

const apps = new Set<ReturnType<typeof Fastify>>();

beforeEach(() => {
  delete process.env['PRESSAY_BETA_PRO_ENABLED'];
  resetServerEnvForTests();
});

afterEach(async () => {
  delete process.env['PRESSAY_BETA_PRO_ENABLED'];
  resetServerEnvForTests();
  await Promise.all([...apps].map((app) => app.close()));
  apps.clear();
});

function createTestApp(): ReturnType<typeof Fastify> {
  const app = Fastify();
  apps.add(app);
  registerAuthRoutes(app, { google: null });
  registerProductRoutes(app);
  registerMeRoutes(app);
  return app;
}

async function signInWebsite(app: ReturnType<typeof Fastify>, email: string): Promise<string> {
  const { code, challengeToken } = await issueDeliveredChallengeToken(email);
  const created = await app.inject({
    method: 'POST',
    url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
    payload: { grantType: 'email_otp', challengeToken, emailOtpCode: code },
  });
  expect(created.statusCode, created.body).toBe(204);
  return created.cookies
    .map((c: { name: string; value: string }) => c.name + '=' + c.value)
    .join('; ');
}

async function meOf(app: ReturnType<typeof Fastify>, email: string) {
  const user = await userRepository.findByEmail(email);
  const session = await sessionRepository.create(user!.id, 3_600);
  const response = await app.inject({
    method: 'GET',
    url: GET_ME_ENDPOINT.path,
    headers: { authorization: `Bearer ${session.token}` },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    quota: { wordsLimitPerPeriod: number | null; noticeLevel: string };
    entitlement: { source: string };
  };
}

async function grantCount(): Promise<number> {
  const result = await getPool().query<{ count: string | number }>(
    'SELECT COUNT(*) AS count FROM beta_pro_grants',
  );
  return Number(result.rows[0]?.count ?? 0);
}

describe('公测 Pro 领取', () => {
  it('[commerce.beta-pro-claim-unlimited] 领取后 /v1/me 的来源为 pro、上限为 null、提示档位为 none', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);

    expect((await meOf(app, CLAIMER)).entitlement.source).toBe('free');

    const claimed = await app.inject({
      method: 'POST',
      url: CLAIM_BETA_PRO_ENDPOINT.path,
      headers: { cookie },
    });

    expect(claimed.statusCode, claimed.body).toBe(200);
    expect(claimed.json()).toEqual({
      grantedAt: expect.any(String),
      entitlement: { source: 'pro' },
    });

    const me = await meOf(app, CLAIMER);

    expect(me.entitlement.source).toBe('pro');
    expect(me.quota.wordsLimitPerPeriod).toBeNull();
    expect(me.quota.noticeLevel).toBe('none');
  });

  it('[auth.website-session-entitlement] 官网会话读取的权益来源与 /v1/me 相同，领取后即为 pro', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);
    const before = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });

    expect(before.json().entitlement).toEqual({ source: 'free' });

    await app.inject({ method: 'POST', url: CLAIM_BETA_PRO_ENDPOINT.path, headers: { cookie } });
    const after = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });

    expect(after.json().entitlement).toEqual({ source: 'pro' });
    expect(after.json().entitlement.source).toBe((await meOf(app, CLAIMER)).entitlement.source);
  });

  it('[commerce.beta-pro-claim-idempotent] 重复领取返回首次的 grantedAt，记录仍只有一行', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);
    const first = await app.inject({
      method: 'POST',
      url: CLAIM_BETA_PRO_ENDPOINT.path,
      headers: { cookie },
    });
    const second = await app.inject({
      method: 'POST',
      url: CLAIM_BETA_PRO_ENDPOINT.path,
      headers: { cookie },
    });

    expect(second.statusCode).toBe(200);
    expect(second.json().grantedAt).toBe(first.json().grantedAt);
    expect(await grantCount()).toBe(1);
    // pg-mem does not support ordered-set aggregates; only non-time-consuming fields are verified here. Time-consuming fields are verified using real PostgreSQL in admin-timing.test.ts.
    const timing = vi.spyOn(productRepository, 'timingOverview').mockResolvedValueOnce({
      stopKeyToDeliveryMs: {
        sampleCount: 0,
        avgMs: null,
        minMs: null,
        maxMs: null,
        p80Ms: null,
        p90Ms: null,
        p95Ms: null,
      },
      stopKeyToFailedMs: { sampleCount: 0, avgMs: null, minMs: null, maxMs: null },
      clientLocalOver600MsSampleCount: 0,
      llmRetryDeliverySampleCount: 0,
      llmFailedDeliverySampleCount: 0,
      llmTimeoutDeliverySampleCount: 0,
      networkTransferOver400MsSampleCount: 0,
      stopKeyToAsrFinishedOver600MsSampleCount: 0,
      finalReceivedToDeliveryOver100MsSampleCount: 0,
      llmFailedDeliveryMaxMs: null,
      deliveryWithoutLlmFailureMaxMs: null,
      deliverySamples: [],
    });
    try {
      expect((await adminService.overview()).betaProGrantCount).toBe(1);
    } finally {
      timing.mockRestore();
    }
  });

  it('[beta-pro-grant.first-claim-wins] 按 user_id 冲突时保留原行，granted_at 不被后到的领取覆盖', async () => {
    const user = await userRepository.findOrCreateByEmail(CLAIMER);
    const first = await betaProRepository.claim(user.id, new Date('2026-09-22T00:00:00Z'));
    const later = await betaProRepository.claim(user.id, new Date('2026-10-01T00:00:00Z'));

    expect(later.grantedAt).toBe(first.grantedAt);
    expect(first.grantedAt).toBe('2026-09-22T00:00:00.000Z');
  });

  it('[commerce.beta-pro-plan-untouched] 领取不改写 plan，账户仍为 free', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);
    await app.inject({ method: 'POST', url: CLAIM_BETA_PRO_ENDPOINT.path, headers: { cookie } });
    const user = await userRepository.findByEmail(CLAIMER);

    expect(user?.plan).toBe('free');

    const raw = await getPool().query<{ plan: string }>('SELECT plan FROM users WHERE email = $1', [
      CLAIMER,
    ]);

    expect(raw.rows[0]?.plan).toBe('free');
  });

  it('[commerce.beta-pro-unlimited] 公测领取后使用 Pro 不限量且 Admin 不下发覆盖字段', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);
    const before = await meOf(app, CLAIMER);

    expect(before.entitlement.source).toBe('free');
    await app.inject({ method: 'POST', url: CLAIM_BETA_PRO_ENDPOINT.path, headers: { cookie } });
    const me = await meOf(app, CLAIMER);

    expect(me.entitlement.source).toBe('pro');
    expect(me.quota.wordsLimitPerPeriod).toBeNull();
    const user = (await adminService.users()).users.find((user) => user.email === CLAIMER);

    expect(user).toMatchObject({ entitlementSource: 'pro', wordsLimitPerPeriod: null });
    expect(user).not.toHaveProperty('quotaOverride');
  });

  it('[commerce.beta-pro-claim-closed] 开关关闭时领取返回 403 forbidden，已领取账户同时回到 Free', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);
    await app.inject({ method: 'POST', url: CLAIM_BETA_PRO_ENDPOINT.path, headers: { cookie } });

    expect((await meOf(app, CLAIMER)).entitlement.source).toBe('pro');

    process.env['PRESSAY_BETA_PRO_ENABLED'] = 'false';
    resetServerEnvForTests();

    const closed = await app.inject({
      method: 'POST',
      url: CLAIM_BETA_PRO_ENDPOINT.path,
      headers: { cookie },
    });

    expect(closed.statusCode).toBe(403);
    expect(closed.json().code).toBe('forbidden');

    const me = await meOf(app, CLAIMER);

    expect(me.entitlement.source).toBe('free');
    expect(me.quota.wordsLimitPerPeriod).toBe(50_000);
    // Record Retention: Restarts to the original state upon reopening, no further user intervention required.
    expect(await grantCount()).toBe(1);
    delete process.env['PRESSAY_BETA_PRO_ENABLED'];
    resetServerEnvForTests();

    expect((await meOf(app, CLAIMER)).entitlement.source).toBe('pro');
  });
});
