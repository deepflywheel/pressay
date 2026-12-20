import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CREATE_WEBSITE_SESSION_ENDPOINT,
  DELETE_WEBSITE_SESSION_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
  WEBSITE_LOGIN_RECEIPT_HEADER,
} from '@pressay/contracts';

import { resetServerEnvForTests } from '../../src/config/env.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import {
  readWebsiteSessionToken,
  issueWebsiteCookies,
  hasWebsiteCredential,
  serializeExpiredWebsiteSessionCookie,
  serializeWebsiteSessionCookie,
} from '../../src/platform/http/website-session.js';
import { useIsolatedDatabase, type TestPostgresDatabase } from '../helpers/postgres-test-db.js';

const INTERESTED_EMAIL = 'preview@pressay.ai';

process.env['NODE_ENV'] = 'test';

let database: TestPostgresDatabase;

useIsolatedDatabase((created) => {
  database = created;
});

beforeEach(() => {
  resetServerEnvForTests();
});

const apps = new Set<ReturnType<typeof Fastify>>();

function createTestApp(): ReturnType<typeof Fastify> {
  const app = Fastify();
  apps.add(app);
  registerAuthRoutes(app);
  return app;
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all([...apps].map((app) => app.close()));
  apps.clear();
});

describe('官网内测 Session', () => {
  it.each([false, true])(
    '网站换号后先前的续期和登出回执都无法覆盖新会话，旧版会话为 %s',
    async (legacy) => {
      const app = createTestApp();
      const create = async (email: string) =>
        sessionRepository.create((await userRepository.findOrCreateByEmail(email)).id, 3600);
      const sessionA = await create('a@example.com');
      const sessionB = await create('b@example.com');
      const jar = new Map<string, string>();
      const apply = (cookies: string | string[] | undefined) => {
        for (const line of [cookies].flat()) {
          const [name, value] = line!.split(';')[0]!.split('=');
          if (value) jar.set(name!, value);
          else jar.delete(name!);
        }
      };
      const header = () => [...jar].map(([key, value]) => key + '=' + value).join('; ');
      const a = { ...sessionA, isProduction: false };
      apply(legacy ? serializeWebsiteSessionCookie(a) : issueWebsiteCookies(a, undefined).cookies);
      const cookie = header();
      const delayed = await app.inject({
        method: 'GET',
        url: GET_WEBSITE_SESSION_ENDPOINT.path,
        headers: { cookie },
      });
      expect(delayed.statusCode).toBe(200);
      const loginB = issueWebsiteCookies({ ...sessionB, isProduction: false }, cookie);
      apply(loginB.cookies);
      apply(delayed.headers['set-cookie']);
      expect(readWebsiteSessionToken(header(), false)).toBe(sessionB.token);
      const signOut = await app.inject({
        method: 'DELETE',
        url: DELETE_WEBSITE_SESSION_ENDPOINT.path,
        headers: { cookie },
      });
      apply(signOut.headers['set-cookie']);
      const current = await app.inject({
        method: 'GET',
        url: GET_WEBSITE_SESSION_ENDPOINT.path,
        headers: { cookie: header() },
      });
      expect(current.json().user.email).toBe('b@example.com');
      expect(current.headers[WEBSITE_LOGIN_RECEIPT_HEADER]).toBe(loginB.receipt);
      expect(delayed.headers[WEBSITE_LOGIN_RECEIPT_HEADER]).not.toBe(loginB.receipt);
      if (legacy) expect(delayed.headers[WEBSITE_LOGIN_RECEIPT_HEADER]).toBeUndefined();
      expect(hasWebsiteCredential(header(), false)).toBe(true);
      expect(readWebsiteSessionToken('pressay_session_active=broken; ' + cookie, false)).toBeNull();
      const { cookies: secure } = issueWebsiteCookies(
        { ...sessionB, isProduction: true },
        undefined,
      );
      expect(secure.every((value) => value.startsWith('__Host-') && value.includes('Secure'))).toBe(
        true,
      );
      expect(readWebsiteSessionToken(secure.join('; '), true)).toBe(sessionB.token);
    },
  );
  it('[auth.website-cookie] 为完成 Email OTP 的邮箱设置 HttpOnly Cookie，并可供门禁逐请求验证', async () => {
    const { code, challengeToken } = await issueDeliveredChallengeToken(INTERESTED_EMAIL);
    const app = createTestApp();

    const created = await app.inject({
      method: 'POST',
      url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
      payload: {
        grantType: 'email_otp',
        challengeToken,
        emailOtpCode: code,
      },
    });

    expect(created.statusCode).toBe(204);
    expect(created.body).toBe('');
    const setCookie = String(created.headers['set-cookie']);

    expect(setCookie).toEqual(expect.stringContaining('pressay_session_active='));
    expect(setCookie).toEqual(expect.stringContaining('HttpOnly'));
    expect(setCookie).toEqual(expect.stringContaining('SameSite=Strict'));
    expect(setCookie).not.toContain('Secure');

    const cookie = created.cookies
      .map((c: { name: string; value: string }) => c.name + '=' + c.value)
      .join('; ');
    const access = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });
    // GET must return: the website should obtain both "logged in" and "who is it" at once.
    // no-store is globally injected by installHttpSemantics, and is asserted by http-semantics.test.ts.
    expect(access.statusCode, access.body).toBe(200);
    const receipt = created.headers[WEBSITE_LOGIN_RECEIPT_HEADER];
    expect(receipt).toMatch(/^[a-f0-9]{64}$/u);
    expect(cookie).not.toContain(receipt);
    expect(access.headers[WEBSITE_LOGIN_RECEIPT_HEADER]).toBe(receipt);
    expect(access.json()).toEqual({
      entitlement: { source: 'free' },
      user: {
        id: expect.any(String),
        email: INTERESTED_EMAIL,
        avatarVersion: null,
        createdAt: expect.any(String),
      },
    });
  });

  it('[auth.website-session-rolls] 门禁命中即延长过期时间并重发同值 Cookie，token 不换发', async () => {
    const user = await userRepository.findOrCreateByEmail(INTERESTED_EMAIL);
    const session = await sessionRepository.create(user.id, 3600);
    const app = createTestApp();
    // Verify sliding window with a remaining one-hour real session; JavaScript fake clock cannot advance the database clock.
    const issued = serializeWebsiteSessionCookie({ ...session, isProduction: false });
    const cookie = issued.split(';', 1)[0];
    const issuedExpires = Date.parse(issued.match(/Expires=([^;]+)/u)![1]!);

    const access = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });

    expect(access.statusCode).toBe(200);
    const rolled = String(access.headers['set-cookie']);

    expect(rolled.split(';', 1)[0]).toBe(cookie);
    expect(Date.parse(rolled.match(/Expires=([^;]+)/u)![1]!)).toBeGreaterThan(issuedExpires);
  });

  it('[auth.website-session-registers] 任何邮箱验证成功后都会创建兴趣用户账户并进入官网', async () => {
    const email = 'interested@example.com';
    const { code, challengeToken } = await issueDeliveredChallengeToken(email);
    const app = createTestApp();

    const response = await app.inject({
      method: 'POST',
      url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
      payload: {
        grantType: 'email_otp',
        challengeToken,
        emailOtpCode: code,
      },
    });

    expect(response.statusCode).toBe(204);
    expect(await userRepository.findByEmail(email)).toMatchObject({ email });
    expect(String(response.headers['set-cookie'])).toContain('pressay_session_active=');
  });

  it('[auth.website-session-issuance-atomic] 官网签发与 Bearer 走同一事务：写会话失败不留半建状态', async () => {
    const email = 'atomic-website@example.com';
    const { code, challengeToken } = await issueDeliveredChallengeToken(email);
    const app = createTestApp();
    const payload = { grantType: 'email_otp', challengeToken, emailOtpCode: code };

    await database.pool.query('ALTER TABLE sessions RENAME TO sessions_hidden');
    try {
      const failed = await app.inject({
        method: 'POST',
        url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
        payload,
      });

      expect(failed.statusCode).toBe(500);
      expect(failed.headers['set-cookie']).toBeUndefined();
      // Three-step transaction: The session is not written, the verification code does not count as a consumption, and the account is not stored in the database.
      expect(await userRepository.findByEmail(email)).toBeNull();
    } finally {
      await database.pool.query('ALTER TABLE sessions_hidden RENAME TO sessions');
    }

    const retried = await app.inject({
      method: 'POST',
      url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
      payload,
    });

    expect(retried.statusCode).toBe(204);
  });

  it('[auth.website-gate-cookie-only] Bearer 凭据不能通过官网会话门禁', async () => {
    const { code, challengeToken } = await issueDeliveredChallengeToken(INTERESTED_EMAIL);
    const app = createTestApp();
    const created = await app.inject({
      method: 'POST',
      url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
      payload: { grantType: 'email_otp', challengeToken, emailOtpCode: code },
    });
    const cookie = created.cookies
      .map((c: { name: string; value: string }) => c.name + '=' + c.value)
      .join('; ');
    const token = readWebsiteSessionToken(cookie, false)!;

    // The same token sent in Bearer format to the website access control is not accepted; it can be sent normally in Cookie format.
    const viaBearer = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(viaBearer.statusCode).toBe(401);

    const viaCookie = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });

    expect(viaCookie.statusCode).toBe(200);
  });

  it('[auth.website-logout-revokes] 携带 Cookie 吊销底层 session，未携带只清 Cookie，两种都 204', async () => {
    const { code, challengeToken } = await issueDeliveredChallengeToken(INTERESTED_EMAIL);
    const app = createTestApp();
    const created = await app.inject({
      method: 'POST',
      url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
      payload: { grantType: 'email_otp', challengeToken, emailOtpCode: code },
    });
    const cookie = created.cookies
      .map((c: { name: string; value: string }) => c.name + '=' + c.value)
      .join('; ');

    const signedOut = await app.inject({
      method: 'DELETE',
      url: DELETE_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });

    expect(signedOut.statusCode).toBe(204);
    expect(String(signedOut.headers['set-cookie'])).toContain('Max-Age=0');
    // The underlying session has been revoked: Using the same Cookie again will only result in a 401 error.
    const after = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie },
    });

    expect(after.statusCode).toBe(401);

    const anonymous = await app.inject({
      method: 'DELETE',
      url: DELETE_WEBSITE_SESSION_ENDPOINT.path,
    });

    expect(anonymous.statusCode).toBe(204);
    expect(String(anonymous.headers['set-cookie'])).toContain('Max-Age=0');
  });

  it('[auth.prod-cookie] 生产 Cookie 使用 __Host- 前缀、Secure 与可靠过期语义', () => {
    const cookie = serializeWebsiteSessionCookie({
      token: 'a'.repeat(43),
      expiresAt: '2030-01-02T03:04:05.000Z',
      isProduction: true,
    });

    expect(cookie).toContain('__Host-pressay_session=');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Secure');
    expect(cookie).not.toContain('Domain=');
    expect(readWebsiteSessionToken(cookie, true)).toBe('a'.repeat(43));

    const expired = serializeExpiredWebsiteSessionCookie(true);

    expect(expired).toContain('Max-Age=0');
    expect(expired).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  });
});
