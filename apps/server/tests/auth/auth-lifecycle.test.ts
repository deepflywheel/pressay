import { afterEach, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import {
  CREATE_AUTH_SESSION_ENDPOINT,
  DELETE_AUTH_SESSION_ENDPOINT,
  DELETE_ME_ENDPOINT,
  GET_ME_ENDPOINT,
  externalApiPath,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { getServerEnv } from '../../src/config/env.js';
import { getPool } from '../../src/platform/db/database.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Full HTTP chain for registration → login → renewal → exit → cancellation.
 *
 * Each unit case proves one step; here, the same session is carried through the entire lifecycle.
 * Follow the real route and `requireSession`—breaks like "logout never goes through the HTTP endpoint" can only be detected at this level.
 */

useIsolatedDatabase();

const apps: FastifyInstance[] = [];

async function buildApp(): Promise<FastifyInstance> {
  const { createApp } = await import('../../src/app.js');
  const app = await createApp();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  apps.length = 0;
});

async function signIn(app: FastifyInstance, email: string): Promise<string> {
  const { code, challengeToken } = await issueDeliveredChallengeToken(email);
  const created = await app.inject({
    method: 'POST',
    url: externalApiPath(CREATE_AUTH_SESSION_ENDPOINT.path),
    headers: { 'X-DF-Client': 'pressay-ios/1.2.1' },
    payload: { grantType: 'email_otp', challengeToken, emailOtpCode: code },
  });
  expect(created.statusCode).toBe(200);
  return (created.json() as { session: { accessToken: string } }).session.accessToken;
}

function bearer(token: string) {
  return { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${token}` };
}

async function deleteMe(
  app: FastifyInstance,
  token: string,
  payload: { challengeToken: string; emailOtpCode: string },
) {
  return app.inject({
    method: 'DELETE',
    url: externalApiPath(DELETE_ME_ENDPOINT.path),
    headers: bearer(token),
    payload,
  });
}

describe('会话全链路', () => {
  it('注册、登录、续期、退出串成一条链：退出后同一 token 全端点失效', async () => {
    const app = await buildApp();
    const token = await signIn(app, 'lifecycle@pressay.ai');

    const me = await app.inject({
      method: 'GET',
      url: externalApiPath(GET_ME_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(me.statusCode).toBe(200);
    expect((me.json() as { user: { email: string } }).user.email).toBe('lifecycle@pressay.ai');

    const signedOut = await app.inject({
      method: 'DELETE',
      url: externalApiPath(DELETE_AUTH_SESSION_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(signedOut.statusCode).toBe(204);

    for (const [method, path] of [
      ['GET', GET_ME_ENDPOINT.path],
      ['DELETE', DELETE_AUTH_SESSION_ENDPOINT.path],
    ] as const) {
      const replayed = await app.inject({
        method,
        url: externalApiPath(path),
        headers: bearer(token),
      });
      expect(replayed.statusCode, `${method} ${path}`).toBe(401);
    }
  });

  it('[auth.logout-idempotent-unauthorized] 重复吊销已失效的 token 返回 401', async () => {
    const app = await buildApp();
    const token = await signIn(app, 'logout-twice@pressay.ai');

    const first = await app.inject({
      method: 'DELETE',
      url: externalApiPath(DELETE_AUTH_SESSION_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(first.statusCode).toBe(204);

    const second = await app.inject({
      method: 'DELETE',
      url: externalApiPath(DELETE_AUTH_SESSION_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(second.statusCode).toBe(401);
    expect(second.headers['x-pressay-account-deleted']).toBeUndefined();
  });

  it('[me.delete-invalidates-credentials] 注销经真实端点完成：凭据即失效，重复调用返回 401', async () => {
    const app = await buildApp();
    const email = 'delete-me-http@pressay.ai';
    const token = await signIn(app, email);
    // Account closure and re-use login challenge: Request another login verification code via the account email.
    const { code, challengeToken } = await issueDeliveredChallengeToken(email);

    const deleted = await deleteMe(app, token, { challengeToken, emailOtpCode: code });

    expect(deleted.statusCode).toBe(204);

    const me = await app.inject({
      method: 'GET',
      url: externalApiPath(GET_ME_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(me.statusCode).toBe(401);

    const again = await deleteMe(app, token, { challengeToken, emailOtpCode: code });

    expect(again.statusCode).toBe(401);
    expect(again.headers['x-pressay-account-deleted']).toBe('1');
    expect(me.headers['x-pressay-account-deleted']).toBe('1');
    const unrelated = await app.inject({
      method: 'GET',
      url: externalApiPath(GET_ME_ENDPOINT.path),
      headers: bearer('x'.repeat(43)),
    });
    expect(unrelated.statusCode).toBe(401);
    expect(unrelated.headers['x-pressay-account-deleted']).toBeUndefined();
  });

  it('[auth.deleted-receipt] 注销回执只保留被删除会话的摘要和时间，同邮箱重登仍然正常', async () => {
    const app = await buildApp();
    const email = 'deleted-receipt@pressay.ai';
    const token = await signIn(app, email);
    const otp = await issueDeliveredChallengeToken(email);
    expect(
      (await deleteMe(app, token, { challengeToken: otp.challengeToken, emailOtpCode: otp.code }))
        .statusCode,
    ).toBe(204);
    const { getPool } = await import('../../src/platform/db/database.js');
    const { hashToken } = await import('../../src/data-access/session.repository.js');
    expect((await getPool().query('SELECT * FROM account_deletion_receipts')).rows).toEqual([
      { token_hash: hashToken(token), deleted_at: expect.any(Date) },
    ]);
    const replacement = await signIn(app, email);
    const me = await app.inject({
      method: 'GET',
      url: externalApiPath(GET_ME_ENDPOINT.path),
      headers: bearer(replacement),
    });
    expect(me.statusCode).toBe(200);
    expect(me.headers['x-pressay-account-deleted']).toBeUndefined();
  });

  it('[me.delete-requires-email-otp] 错码、缺码与失效挑战都不删任何数据，账户与凭据照常可用', async () => {
    const app = await buildApp();
    const email = 'delete-wrong-code@pressay.ai';
    const token = await signIn(app, email);
    const { code, challengeToken } = await issueDeliveredChallengeToken(email);

    const missing = await app.inject({
      method: 'DELETE',
      url: externalApiPath(DELETE_ME_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(missing.statusCode).toBe(400);
    expect((missing.json() as { code: string }).code).toBe('invalid_request');

    const wrong = await deleteMe(app, token, {
      challengeToken,
      emailOtpCode: code === '000000' ? '111111' : '000000',
    });

    expect(wrong.statusCode).toBe(400);
    expect((wrong.json() as { code: string }).code).toBe('otp_invalid');

    const forged = await deleteMe(app, token, { challengeToken: 'forged', emailOtpCode: code });

    expect(forged.statusCode).toBe(400);
    expect((forged.json() as { code: string }).code).toBe('otp_expired');

    const me = await app.inject({
      method: 'GET',
      url: externalApiPath(GET_ME_ENDPOINT.path),
      headers: bearer(token),
    });

    expect(me.statusCode).toBe(200);

    // The error code only requires one attempt, and the same challenge can still be completed for deletion.
    expect((await deleteMe(app, token, { challengeToken, emailOtpCode: code })).statusCode).toBe(
      204,
    );
  });

  it('[me.delete-rejects-other-account-challenge] 拿别人邮箱的挑战来删号被拒，且不消耗那枚挑战', async () => {
    const app = await buildApp();
    const victim = 'delete-victim@pressay.ai';
    const victimToken = await signIn(app, victim);
    const attackerToken = await signIn(app, 'delete-attacker@pressay.ai');
    const victimChallenge = await issueDeliveredChallengeToken(victim);

    const rejected = await deleteMe(app, attackerToken, {
      challengeToken: victimChallenge.challengeToken,
      emailOtpCode: victimChallenge.code,
    });

    expect(rejected.statusCode).toBe(400);
    expect((rejected.json() as { code: string }).code).toBe('otp_expired');

    const me = await app.inject({
      method: 'GET',
      url: externalApiPath(GET_ME_ENDPOINT.path),
      headers: bearer(attackerToken),
    });

    expect(me.statusCode).toBe(200);

    const attempts = await getPool().query<{ attempts: number; consumed_at: Date | null }>(
      `SELECT attempts, consumed_at FROM email_otp_challenges WHERE email = $1 AND consumed_at IS NULL`,
      [victim],
    );

    expect(attempts.rows).toEqual([{ attempts: 0, consumed_at: null }]);
    expect(
      (
        await deleteMe(app, victimToken, {
          challengeToken: victimChallenge.challengeToken,
          emailOtpCode: victimChallenge.code,
        })
      ).statusCode,
    ).toBe(204);
  });
});

it('官网删除沿用OTP；Cookie必须同源且不能与Bearer混用，成功后全部会话失效', async () => {
  const app = await buildApp();
  const email = 'delete-website@pressay.ai';
  const token = await signIn(app, email);
  const { code, challengeToken } = await issueDeliveredChallengeToken(email);
  const cookie = `pressay_session=${token}`;
  const origin = getServerEnv().billing.websiteOrigin;
  const payload = { challengeToken, emailOtpCode: code };
  for (const [headers, expected] of [
    [{ cookie }, 403],
    [{ cookie, origin: 'https://evil.test' }, 403],
    [{ cookie, origin, authorization: `Bearer ${token}` }, 400],
  ] as const) {
    const result = await app.inject({ method: 'DELETE', url: '/api/v1/me', headers, payload });
    expect(result.statusCode).toBe(expected);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/me', headers: bearer(token) })).statusCode,
    ).toBe(200);
  }
  const wrong = await app.inject({
    method: 'DELETE',
    url: '/api/v1/me',
    headers: { cookie, origin },
    payload: { ...payload, emailOtpCode: code === '000000' ? '111111' : '000000' },
  });

  expect(wrong.statusCode).toBe(400);

  const deleted = await app.inject({
    method: 'DELETE',
    url: '/api/v1/me',
    headers: { cookie, origin },
    payload,
  });

  expect(deleted.statusCode).toBe(204);
  expect(deleted.headers['cache-control']).toBe('no-store');
  const response = await app.inject({ method: 'GET', url: '/api/v1/me', headers: bearer(token) });
  expect(response.statusCode).toBe(401);
  const httpResponse = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/website-sessions/current',
    headers: { cookie },
  });

  expect(httpResponse.statusCode).toBe(401);
});

it('邮箱复验只发放本会话删除凭证，跨会话拒绝，原会话明确确认后才删除', async () => {
  const app = await buildApp();
  const email = 'deletion-proof@example.com';
  const token = await signIn(app, email);
  const other = await signIn(app, email);
  const submit = (payload: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/me/deletion-auth',
      headers: bearer(token),
      payload,
    });
  expect((await submit({ action: 'options' })).json()).toEqual({
    kind: 'options',
    current: 'email_otp',
    methods: ['email_otp'],
  });
  const { challengeToken, code } = await issueDeliveredChallengeToken(email);
  const verified = await submit({ action: 'email', challengeToken, emailOtpCode: code });
  expect(verified.statusCode).toBe(200);
  const { proof } = verified.json();
  expect(proof).toHaveLength(43);
  const remove = (t: string) =>
    app.inject({ method: 'DELETE', url: '/api/v1/me', headers: bearer(t), payload: { proof } });
  expect((await remove(other)).statusCode).toBe(400);
  expect((await remove(token)).statusCode).toBe(204);
  expect((await remove(token)).statusCode).toBe(401);
});
