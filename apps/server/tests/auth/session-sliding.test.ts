import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  CREATE_CLIENT_EVENT_ENDPOINT,
  GET_ADMIN_OVERVIEW_ENDPOINT,
  GET_ME_ENDPOINT,
  GET_SPEECH_PROVIDERS_ENDPOINT,
  UPDATE_MY_PREFERENCES_ENDPOINT,
  externalApiPath,
} from '@pressay/contracts';

import { resetServerEnvForTests } from '../../src/config/env.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { withTransaction, __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
let app: FastifyInstance;
const ttlMs = 30 * 24 * 3600 * 1000;

beforeAll(async () => {
  process.env['NODE_ENV'] = 'test';
  process.env['AUTH_SESSION_TTL_SECONDS'] = String(ttlMs / 1000);
  process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'surfaces@example.com';
  resetServerEnvForTests();
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
  const { createApp } = await import('../../src/app.js');
  app = await createApp();
}, 60_000);

afterAll(async () => {
  await app?.close();
  __setPoolForTests(null);
  await database?.stop();
});

async function signIn(label: string, admin = false) {
  const user = await userRepository.findOrCreateByEmail(`${label}@example.com`);
  return admin
    ? withTransaction((client) => sessionRepository.createAdmin(user.id, ttlMs / 1000, client))
    : sessionRepository.create(user.id, ttlMs / 1000);
}

const me = (token: string) =>
  app.inject({
    method: 'GET',
    url: externalApiPath(GET_ME_ENDPOINT.path),
    headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${token}` },
  });

async function readSession(id: string) {
  const { rows } = await database.pool.query<{
    expires_at: Date;
    last_seen_at: Date;
    database_now: Date;
  }>(
    'SELECT expires_at, last_seen_at, clock_timestamp() AS database_now FROM sessions WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

/**
 * The authentication process is actually stuck at the row lock. The vi.waitFor function only waits for 1 second by default: this is the default behavior when accepting a fully loaded embedded Postgres system.
 * Before the blocking line can be reported in pg_stat_activity, the test case times out, regardless of the tested logic; extending the timeout to 10 seconds still falls within the 30-second limit of the test case.
 */
async function waitForBlockedAuthentication(): Promise<void> {
  await vi.waitFor(
    async () => {
      const { rows } = await database.pool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'UPDATE sessions%'",
      );
      expect(rows[0]!.count).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 50 },
  );
}

describe('服务端会话滑窗', () => {
  it('[auth.session-token-hashed] 真实会话行只保存 token 摘要，明文仍可正常鉴权', async () => {
    const session = await signIn('hashed-token');
    const { rows } = await database.pool.query<{ token_hash: string; stored: string }>(
      'SELECT token_hash, to_jsonb(sessions)::text AS stored FROM sessions WHERE id = $1',
      [session.id],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(createHash('sha256').update(session.token).digest('hex'));
    expect(rows[0]!.stored).not.toContain(session.token);
    expect((await me(session.token)).statusCode).toBe(200);
  });

  it('普通查询、偏好写入、后台上报和 Admin 请求都自动延期，业务失败也不抹掉鉴权活动', async () => {
    const session = await signIn('surfaces', true);
    const requests = [
      { endpoint: GET_SPEECH_PROVIDERS_ENDPOINT, payload: undefined, status: 200 },
      { endpoint: UPDATE_MY_PREFERENCES_ENDPOINT, payload: { locale: 'zh-CN' }, status: 200 },
      {
        endpoint: CREATE_CLIENT_EVENT_ENDPOINT,
        payload: {
          name: 'onboarding_started',
          eventId: 'a1111111-1111-4111-8111-111111111111',
          platform: 'ios',
          clientVersion: '0.9.0',
        },
        status: 204,
      },
      { endpoint: GET_ADMIN_OVERVIEW_ENDPOINT, payload: undefined, status: 200 },
      { endpoint: UPDATE_MY_PREFERENCES_ENDPOINT, payload: { invalid: true }, status: 400 },
    ];
    for (const { endpoint, payload, status } of requests) {
      await database.pool.query(
        "UPDATE sessions SET expires_at = clock_timestamp() + interval '1 day' WHERE id = $1",
        [session.id],
      );
      const response = await app.inject({
        method: endpoint.method,
        url: externalApiPath(endpoint.path),
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode, `${endpoint.key}: ${response.body}`).toBe(status);
      const row = await readSession(session.id);
      const remaining = row.expires_at.getTime() - row.database_now.getTime();
      expect(remaining).toBeGreaterThan(7 * 86400_000 - 5000);
      expect(remaining).toBeLessThanOrEqual(7 * 86400_000);
    }
  });

  it('[auth.session-slides] 普通鉴权把最后一次活动推后 30 天且各会话独立', async () => {
    const session = await signIn('sliding');
    const other = await sessionRepository.create(session.userId, ttlMs / 1000);
    // Simulated login has been performed for 29 days: one day left, far from entering the last 60 seconds of the old client.
    await database.pool.query(
      "UPDATE sessions SET expires_at = clock_timestamp() + interval '1 day', last_seen_at = clock_timestamp() - interval '29 days' WHERE user_id = $1",
      [session.userId],
    );
    const otherBefore = await readSession(other.id);

    expect((await me(session.token)).statusCode).toBe(200);

    const first = await readSession(session.id);

    expect(first.expires_at.getTime() - first.database_now.getTime()).toBeGreaterThan(
      ttlMs - 5_000,
    );
    expect(first.expires_at.getTime() - first.last_seen_at.getTime()).toBe(ttlMs);
    expect((await readSession(other.id)).expires_at).toEqual(otherBefore.expires_at);
    // The same token can still be used after the original expiration date and will continue to slide window; no need to change credentials or make a refresh request.
    await database.pool.query(
      "UPDATE sessions SET created_at = clock_timestamp() - interval '31 days' WHERE id = $1",
      [session.id],
    );

    expect((await me(session.token)).statusCode).toBe(200);
    expect((await readSession(session.id)).expires_at.getTime()).toBeGreaterThanOrEqual(
      first.expires_at.getTime(),
    );
  });

  it('[auth.session-expired-rejected] 已过期、吊销、删除账户和无效 token 均不能复活', async () => {
    const expired = await signIn('expired');
    await database.pool.query(
      "UPDATE sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
      [expired.id],
    );
    const before = await readSession(expired.id);

    expect((await me(expired.token)).statusCode).toBe(401);
    expect((await readSession(expired.id)).expires_at).toEqual(before.expires_at);
    expect((await readSession(expired.id)).last_seen_at).toEqual(before.last_seen_at);
    const revoked = await signIn('revoked');
    await sessionRepository.revoke(revoked.token);

    expect((await me(revoked.token)).statusCode).toBe(401);
    const deleted = await signIn('deleted');
    await database.pool.query('DELETE FROM users WHERE id = $1', [deleted.userId]);

    expect((await me(deleted.token)).statusCode).toBe(401);
    expect((await me('invalid-token')).statusCode).toBe(401);
  });

  it('[auth.session-atomic-clock] 数据库裁定有效期，应用时钟偏差与并发鉴权不能缩短会话', async () => {
    const session = await signIn('clock');
    await database.pool.query(
      "UPDATE sessions SET expires_at = clock_timestamp() + interval '1 day' WHERE id = $1",
      [session.id],
    );
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + ttlMs * 2);
    try {
      expect((await sessionRepository.resolve(session.token))?.id).toBe(session.id);
    } finally {
      clock.mockRestore();
    }
    const first = await readSession(session.id);

    expect(first.expires_at.getTime() - first.database_now.getTime()).toBeGreaterThan(
      ttlMs - 5_000,
    );
    expect(first.expires_at.getTime() - first.database_now.getTime()).toBeLessThanOrEqual(ttlMs);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => sessionRepository.resolve(session.token)),
    );
    const final = await readSession(session.id);
    for (const result of results) {
      expect(result?.id).toBe(session.id);
      expect(final.expires_at.getTime()).toBeGreaterThanOrEqual(Date.parse(result!.expiresAt));
    }
    // The authentication for waiting to delete a transaction lock must recheck whether the row exists; it cannot return a snapshot that has already been deleted.
    const deleting = await database.pool.connect();
    try {
      await deleting.query('BEGIN');
      await deleting.query('DELETE FROM sessions WHERE id = $1', [session.id]);
      const pending = sessionRepository.resolve(session.token);
      await waitForBlockedAuthentication();
      await deleting.query('COMMIT');

      expect(await pending).toBeNull();
    } finally {
      await deleting.query('ROLLBACK');
      deleting.release();
    }
  });

  it('行锁等待后重检有效期，较早开始的鉴权不能覆盖较新的延期', async () => {
    const session = await signIn('lock-order');
    const locker = await database.pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM sessions WHERE id = $1 FOR UPDATE', [session.id]);
      const pending = sessionRepository.resolve(session.token);
      await waitForBlockedAuthentication();
      const newer = await locker.query<{ expires_at: Date }>(
        "UPDATE sessions SET expires_at = clock_timestamp() + interval '30 days', last_seen_at = clock_timestamp() WHERE id = $1 RETURNING expires_at",
        [session.id],
      );
      await locker.query('COMMIT');

      expect((await pending)?.expiresAt).toBe(newer.rows[0]!.expires_at.toISOString());

      await locker.query('BEGIN');
      await locker.query('SELECT id FROM sessions WHERE id = $1 FOR UPDATE', [session.id]);
      const expiring = sessionRepository.resolve(session.token);
      await waitForBlockedAuthentication();
      await locker.query(
        "UPDATE sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [session.id],
      );
      await locker.query('COMMIT');

      expect(await expiring).toBeNull();
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
    }
  });

  it('[auth.refresh-endpoint-removed] 原 refresh 路径返回 404', async () => {
    const session = await signIn('removed');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions/current/refresh',
      headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('not_found');
  });
});
