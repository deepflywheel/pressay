import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CLAIM_BETA_PRO_ENDPOINT,
  CREATE_WEBSITE_SESSION_ENDPOINT,
  GET_ME_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
} from '@pressay/contracts';

import { resetServerEnvForTests } from '../../src/config/env.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { registerProductRoutes } from '../../src/modules/product/route.js';
import { getPool } from '../../src/platform/db/database.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

const CLAIMER = 'beta-claimer@pressay.ai';
const ADMIN = 'owner@pressay.ai';

process.env['NODE_ENV'] = 'test';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = ADMIN;
process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = '50000';

useIsolatedDatabase();

const apps = new Set<ReturnType<typeof Fastify>>();

beforeEach(() => {
  resetServerEnvForTests();
});

afterEach(async () => {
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
  it('[auth.website-session-entitlement] 官网会话读取的权益来源与 /v1/me 相同，领取已结束', async () => {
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

    expect(after.json().entitlement).toEqual({ source: 'free' });
    expect(after.json().entitlement.source).toBe((await meOf(app, CLAIMER)).entitlement.source);
  });

  it('[commerce.beta-pro-claim-closed] retired claims never write or restore access', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, CLAIMER);
    const claim = () =>
      app.inject({ method: 'POST', url: CLAIM_BETA_PRO_ENDPOINT.path, headers: { cookie } });
    expect((await claim()).statusCode).toBe(403);
    expect(await grantCount()).toBe(0);
    const user = (await userRepository.findByEmail(CLAIMER))!;
    await getPool().query('INSERT INTO beta_pro_grants (user_id, granted_at) VALUES ($1,now())', [
      user.id,
    ]);
    const closed = await claim();
    expect(closed.statusCode).toBe(403);
    expect(closed.json().code).toBe('forbidden');
    expect(await grantCount()).toBe(1);
    expect(await meOf(app, CLAIMER)).toMatchObject({
      entitlement: { source: 'free' },
      quota: { wordsLimitPerPeriod: 50000 },
    });
  });
});
