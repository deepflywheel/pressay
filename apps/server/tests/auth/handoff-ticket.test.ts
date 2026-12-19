import { createHash } from 'node:crypto';

import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CREATE_AUTH_SESSION_ENDPOINT,
  CREATE_HANDOFF_TICKET_ENDPOINT,
  CREATE_WEBSITE_SESSION_ENDPOINT,
  GET_ME_ENDPOINT,
  HANDOFF_TICKET_TTL_SECONDS,
} from '@pressay/contracts';

import { resetServerEnvForTests } from '../../src/config/env.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { getPool } from '../../src/platform/db/database.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Website ticket system.
 *
 * The ticket is the only way for the website's Cookie session to be transferred to the desktop app: only the summary is stored, for 60 seconds, and can be exchanged once.
 * Signing only for Bearer sessions; absence, expiration, or redemption are the same for the client.
 */

const OWNER = 'handoff-owner@pressay.ai';

process.env['NODE_ENV'] = 'test';

useIsolatedDatabase();

const apps = new Set<ReturnType<typeof Fastify>>();

beforeEach(() => {
  resetServerEnvForTests();
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all([...apps].map((app) => app.close()));
  apps.clear();
});

function createTestApp(): ReturnType<typeof Fastify> {
  const app = Fastify();
  apps.add(app);
  registerAuthRoutes(app, { google: null });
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

async function issueTicket(
  app: ReturnType<typeof Fastify>,
  cookie: string,
): Promise<{ ticket: string; expiresAt: string }> {
  const response = await app.inject({
    method: 'POST',
    url: CREATE_HANDOFF_TICKET_ENDPOINT.path,
    headers: { cookie },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

function redeem(app: ReturnType<typeof Fastify>, ticket: string) {
  return app.inject({
    method: 'POST',
    url: CREATE_AUTH_SESSION_ENDPOINT.path,
    payload: { grantType: 'handoff_ticket', ticket },
  });
}

async function ticketRows(): Promise<{ ticket_hash: string }[]> {
  return (await getPool().query<{ ticket_hash: string }>('SELECT ticket_hash FROM handoff_tickets'))
    .rows;
}

describe('官网唤起票据', () => {
  it('[auth.handoff-ticket-hash-only] 库内只保存票据的 SHA-256 摘要，明文只出现在签发响应里', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const { ticket, expiresAt } = await issueTicket(app, cookie);

    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

    const rows = await ticketRows();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.ticket_hash).toBe(createHash('sha256').update(ticket).digest('hex'));
    expect(rows[0]!.ticket_hash).not.toBe(ticket);
  });

  it('[auth.handoff-ticket-bound-to-account] 兑换签发的会话属于签发票据的官网账户', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const { ticket } = await issueTicket(app, cookie);
    const redeemed = await redeem(app, ticket);

    expect(redeemed.statusCode, redeemed.body).toBe(200);
    expect(redeemed.json().user.email).toBe(OWNER);

    const me = await app.inject({
      method: 'GET',
      url: GET_ME_ENDPOINT.path,
      headers: { authorization: `Bearer ${redeemed.json().session.accessToken}` },
    });

    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(OWNER);
    const options = await app.inject({
      method: 'POST',
      url: '/v1/me/deletion-auth',
      headers: { authorization: 'Bearer ' + redeemed.json().session.accessToken },
      payload: { action: 'options' },
    });
    expect(options.json().current).toBe('email_otp');
  });

  it('[auth.handoff-ticket-single-use] 兑换一次后重放返回 400 invalid_request，不签发第二枚会话', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const { ticket } = await issueTicket(app, cookie);

    expect((await redeem(app, ticket)).statusCode).toBe(200);

    const replay = await redeem(app, ticket);

    expect(replay.statusCode).toBe(400);
    expect(replay.json().code).toBe('invalid_request');

    const sessions = await getPool().query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM sessions',
    );
    // One website Cookie session + one obtained through redemption, no third one.
    expect(Number(sessions.rows[0]?.count)).toBe(2);
  });

  it('[handoff-ticket.redeem-deletes-row] 兑换在同一语句内删除该行，不存在的票据同样 400', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const { ticket } = await issueTicket(app, cookie);

    expect(await ticketRows()).toHaveLength(1);

    await redeem(app, ticket);

    expect(await ticketRows()).toHaveLength(0);

    const unknown = await redeem(app, 'A'.repeat(43));

    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('invalid_request');
  });

  it('[auth.handoff-ticket-expires] 签发 60 秒后的票据返回 400 invalid_request', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const { ticket, expiresAt } = await issueTicket(app, cookie);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(expiresAt) + 1_000));
    const expired = await redeem(app, ticket);

    expect(expired.statusCode).toBe(400);
    expect(expired.json().code).toBe('invalid_request');
    expect(HANDOFF_TICKET_TTL_SECONDS).toBe(60);
  });

  it('[auth.handoff-ticket-fresh-each-call] 每次调用签发新票据，先前未兑换的票据各自仍可兑换', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const first = await issueTicket(app, cookie);
    const second = await issueTicket(app, cookie);

    expect(second.ticket).not.toBe(first.ticket);
    expect(await ticketRows()).toHaveLength(2);
    expect((await redeem(app, first.ticket)).statusCode).toBe(200);
    expect((await redeem(app, second.ticket)).statusCode).toBe(200);
  });

  it('[auth.handoff-grant-bearer-only] 官网会话入口拒绝 handoff_ticket grant 且不消费票据', async () => {
    const app = createTestApp();
    const cookie = await signInWebsite(app, OWNER);
    const { ticket } = await issueTicket(app, cookie);
    const rejected = await app.inject({
      method: 'POST',
      url: CREATE_WEBSITE_SESSION_ENDPOINT.path,
      payload: { grantType: 'handoff_ticket', ticket },
    });

    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().code).toBe('invalid_request');
    expect(rejected.headers['set-cookie']).toBeUndefined();
    expect(await ticketRows()).toHaveLength(1);
    expect((await redeem(app, ticket)).statusCode).toBe(200);
  });

  it('未登录不能签发票据', async () => {
    const app = createTestApp();
    const response = await app.inject({ method: 'POST', url: CREATE_HANDOFF_TICKET_ENDPOINT.path });

    expect(response.statusCode).toBe(401);
  });
});

it('[auth.handoff-pkce] 错误或缺省 verifier 不消费绑定票据，正确 verifier 单次兑换', async () => {
  const app = createTestApp();
  const cookie = await signInWebsite(app, OWNER);
  const verifier = 'V'.repeat(43);
  const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
  const issued = await app.inject({
    method: 'POST',
    url: CREATE_HANDOFF_TICKET_ENDPOINT.path,
    headers: { cookie },
    payload: { codeChallenge },
  });

  expect(issued.statusCode, issued.body).toBe(200);
  const { ticket } = issued.json();

  expect((await redeem(app, ticket)).statusCode).toBe(400);
  const exchange = (codeVerifier: string) =>
    app.inject({
      method: 'POST',
      url: CREATE_AUTH_SESSION_ENDPOINT.path,
      payload: { grantType: 'handoff_ticket', ticket, codeVerifier },
    });

  expect((await exchange('X'.repeat(43))).statusCode).toBe(400);
  expect(await ticketRows()).toHaveLength(1);
  expect((await exchange(verifier)).statusCode).toBe(200);
  expect((await exchange(verifier)).statusCode).toBe(400);
});

it('签发前跨标签页换号时拒绝交接错误账户', async () => {
  const app = createTestApp();
  const cookie = await signInWebsite(app, OWNER);
  const response = await app.inject({
    method: 'POST',
    url: CREATE_HANDOFF_TICKET_ENDPOINT.path,
    headers: { cookie },
    payload: {
      codeChallenge: 'c'.repeat(43),
      expectedUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    },
  });

  expect(response.statusCode).toBe(400);
  expect(await ticketRows()).toHaveLength(0);
});
