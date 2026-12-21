import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as contracts from '@pressay/contracts';
import type { EndpointMeta } from '@pressay/contracts';
import { resetServerEnvForTests, getServerEnv } from '../../src/config/env.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { authService } from '../../src/modules/auth/service.js';
import { getPool, withTransaction } from '../../src/platform/db/database.js';
import { hasAdminQualification } from '../../src/platform/auth/admin-access.js';
import { requireAdmin } from '../../src/platform/http/admin-authorize.js';
import { registerAdminClientPolicies } from '../../src/modules/client-policy/route.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { registerAdminRoutes } from '../../src/modules/admin/route.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { registerEnterpriseInquiryRoutes } from '../../src/modules/enterprise-inquiries/route.js';
import { registerAdminFeedbackRoutes } from '../../src/modules/feedback/route.js';
import { createApp } from '../../src/app.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';

process.env['NODE_ENV'] = 'development';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'admin-boundary@example.invalid';
useIsolatedDatabase();
const endpoints: readonly EndpointMeta[] = Object.values(contracts).flatMap((value) => {
  if (!value || typeof value !== 'object') return [];
  const meta = value as Partial<EndpointMeta>;
  return typeof meta.path === 'string' && meta.auth === 'admin-session'
    ? [meta as EndpointMeta]
    : [];
});
const ownerEmail = 'admin-boundary@example.invalid';
let app: FastifyInstance;
beforeEach(async () => {
  resetServerEnvForTests();
  app = await createApp();
});
afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
const payloads: Record<string, object> = {
  'admin.featureFlags.replace': { enabled: true, reason: '权限边界验证' },
  'admin.speechPolicy.replace': {
    enabledProviderIds: ['soniox'],
    expectedRevision: 1,
    reason: '权限边界验证',
  },
  'admin.feedback.status.replace': { status: 'resolved' },
  'admin.feedback.delete': { reason: '权限边界验证' },
};
async function snapshot() {
  const tables = [
    'users',
    'feature_flags',
    'admin_audit_logs',
    'client_version_policies',
    'speech_provider_policies',
    'enterprise_inquiries',
    'billing_tasks',
    'feedback',
    'feedback_audio_purges',
  ];
  return Promise.all(
    tables.map(
      async (table) =>
        (
          await getPool().query(
            `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]') value FROM ${table} t`,
          )
        ).rows[0]?.value,
    ),
  );
}
async function denied(token: string | undefined, status: number) {
  const before = await snapshot();
  for (const endpoint of endpoints) {
    const response = await app.inject({
      method: endpoint.method,
      url: contracts.externalApiPath(
        endpoint.path
          .replace(':userId', randomUUID())
          .replace(':eventId', randomUUID())
          .replace(':feedbackId', randomUUID())
          .replace(':key', 'desktopOnboardingSurvey'),
      ),
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(payloads[endpoint.key] ? { payload: payloads[endpoint.key] } : {}),
    });
    expect(response.statusCode, endpoint.key).toBe(status);
    expect(response.json().code, endpoint.key).toBe(status === 401 ? 'unauthorized' : 'forbidden');
    expect(response.headers['cache-control']).toBe('no-store');
  }
  expect(await snapshot()).toEqual(before);
}
async function session(email = ownerEmail, admin = false) {
  const user = await userRepository.findOrCreateByEmail(email);
  return admin
    ? withTransaction((client) => sessionRepository.createAdmin(user.id, 3600, client))
    : sessionRepository.create(user.id, 3600);
}

describe('全部 Admin 入口的统一权限边界', () => {
  it('[feature-flags.desktop-survey-default-and-scope] 默认关闭，开启后仅桌面端生效', async () => {
    const admin = await session(ownerEmail, true);
    const customer = await session('feature-flags@example.invalid');
    const read = (kind: string) =>
      app.inject({
        url: '/api/v1/feature-flags',
        headers: { authorization: 'Bearer ' + customer.token, 'x-df-client': kind + '/1.4.0' },
      });
    const desktop = await read('pressay-macos');

    expect(desktop.statusCode).toBe(200);
    expect(desktop.json()).toEqual({ flags: { desktopOnboardingSurvey: false } });

    const enabled = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/feature-flags/desktopOnboardingSurvey',
      headers: { authorization: 'Bearer ' + admin.token },
      payload: { enabled: true, reason: '开启问卷' },
    });

    expect(enabled.statusCode).toBe(200);
    expect((await read('pressay-macos')).json()).toEqual({
      flags: { desktopOnboardingSurvey: true },
    });
    expect((await read('pressay-windows')).json()).toEqual({
      flags: { desktopOnboardingSurvey: true },
    });
    expect((await read('pressay-ios')).json()).toEqual({
      flags: { desktopOnboardingSurvey: false },
    });
  });

  it('[feature-flags.admin-write-audit] 管理变更写审计，重复相同设置不新增记录', async () => {
    const admin = await session(ownerEmail, true);
    const write = (key: string, enabled: boolean) =>
      app.inject({
        method: 'PUT',
        url: '/api/v1/admin/feature-flags/' + key,
        headers: { authorization: 'Bearer ' + admin.token },
        payload: { enabled, reason: '  问卷验证  ' },
      });

    expect((await write('unknown', true)).statusCode).toBe(400);
    expect((await write('desktopOnboardingSurvey', true)).json()).toEqual({
      key: 'desktopOnboardingSurvey',
      enabled: true,
    });
    expect((await write('desktopOnboardingSurvey', true)).statusCode).toBe(200);

    const logs = await app.inject({
      url: '/api/v1/admin/audit-logs',
      headers: { authorization: 'Bearer ' + admin.token },
    });

    expect(logs.json().logs).toMatchObject([
      {
        actorEmail: ownerEmail,
        targetEmail: null,
        action: 'feature_flag_updated',
        before: { key: 'desktopOnboardingSurvey', enabled: false },
        after: { key: 'desktopOnboardingSurvey', enabled: true },
        reason: '问卷验证',
      },
    ]);
  });

  it.each([
    ['pressay-android-direct', 'pressay-android'],
    ['pressay-harmony', 'pressay-harmony'],
  ])(
    '[admin.client-policy-isolation] 管理员独立保存 %s 版本线，公开裁决立即生效，非法写入不改变原值',
    async (kind, client) => {
      const { token } = await session(ownerEmail, true);
      const path = '/api/v1/admin/client-policies';
      const headers = { authorization: 'Bearer ' + token, 'x-df-client': 'garbage' };
      const list = async () => (await app.inject({ url: path, headers })).json().policies;
      const original = await list();

      expect(original).toHaveLength(6);
      expect(original).toContainEqual({
        kind: 'pressay-harmony',
        minimumVersion: '0.0.0',
        recommendedVersion: '0.0.0',
      });
      const update = (payload: object) =>
        app.inject({ method: 'PUT', url: path + '/' + kind, headers, payload });
      const line = { minimumVersion: '1.1.0', recommendedVersion: '1.2.0' };

      expect((await update(line)).statusCode).toBe(200);
      for (const payload of [
        {},
        { ...line, minimumVersion: '3.0.0' },
        { ...line, recommendedVersion: '1.2.0-beta' },
        { ...line, downloadUrl: 'https://example.com/' },
      ])
        expect((await update(payload)).statusCode).toBe(400);
      const changed = await list();

      expect(changed).toEqual(
        original.map((row: { kind: string }) => (row.kind === kind ? { ...row, ...line } : row)),
      );

      const policy = await app.inject({
        url: '/api/client-policy',
        headers: { 'x-df-client': client + '/1.0.0' },
      });

      expect(policy.json()).toEqual({
        ...line,
        status: 'unsupported',
        downloadUrl: 'https://pressay.ai/en/download/',
      });
    },
  );
  it('[admin.customer-session-denied] 白名单账户的客户会话与普通账户都不能访问全部 Admin 端点，不写库、不吊销客户凭据', async () => {
    expect(endpoints).toHaveLength(19);
    const customer = await session();
    await denied(customer.token, 403);
    await denied((await session('member-boundary@example.invalid')).token, 403);
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${customer.token}`, 'x-df-client': 'pressay-macos/1.3.1' },
    });

    expect(me.statusCode).toBe(200);
    expect(await sessionRepository.hasAdminScope(customer.token)).toBe(false);
  });
  it('[admin.scope-and-qualification] 有管理标记仍必须具备当前资格，资格撤销后下一请求全部拒绝', async () => {
    const admin = await session(ownerEmail, true);

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${admin.token}` },
    });

    expect(response.statusCode).toBe(200);
    vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', '');
    resetServerEnvForTests();
    await denied(admin.token, 403);

    expect(await sessionRepository.resolve(admin.token)).not.toBeNull();
    expect(await sessionRepository.hasAdminScope(admin.token)).toBe(true);
  });
  it('[admin.expired-revoked-denied] 缺失、过期、吊销的管理凭据均不能读取或写入任一 Admin 资源', async () => {
    await denied(undefined, 401);
    const expired = await session(ownerEmail, true);
    await getPool().query(
      "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [expired.id],
    );
    await denied(expired.token, 401);

    expect(await sessionRepository.resolve(expired.token)).toBeNull();
    const revoked = await session(ownerEmail, true);
    await sessionRepository.revoke(revoked.token);
    await denied(revoked.token, 401);
  });
  it('[admin.entry-surface] 全部真实后台 URL 除专用登录外均声明 admin-session 并挂公共 requireAdmin', async () => {
    const seen = new Set<string>();
    const probe = Fastify({ exposeHeadRoutes: false });
    probe.addHook('onRoute', (route) => {
      if (!route.url.startsWith('/api/v1/admin/')) return;
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        if (method === 'HEAD') continue;
        if (route.url === contracts.externalApiPath(contracts.CREATE_ADMIN_SESSION_ENDPOINT.path)) {
          expect(method).toBe('POST');
          continue;
        }
        const meta = endpoints.find(
          (endpoint) =>
            contracts.externalApiPath(endpoint.path) === route.url && endpoint.method === method,
        );
        expect(meta, `${method} ${route.url}`).toBeDefined();
        const hooks = Array.isArray(route.preHandler) ? route.preHandler : [route.preHandler];
        expect(hooks).toContain(requireAdmin);
        seen.add(`${method} ${route.url}`);
      }
    });
    try {
      await probe.register(
        async (instance) => {
          registerAuthRoutes(instance, { apple: null, google: null });
          registerAdminClientPolicies(instance);
          registerMeRoutes(instance);
          registerAdminRoutes(instance);
          registerEnterpriseInquiryRoutes(instance);
          registerAdminFeedbackRoutes(instance);
        },
        { prefix: '/api' },
      );
      await probe.ready();
    } finally {
      await probe.close();
    }

    expect([...seen].sort()).toEqual(
      endpoints
        .map((endpoint) => `${endpoint.method} ${contracts.externalApiPath(endpoint.path)}`)
        .sort(),
    );
  });
  it('[admin.normal-login-unprivileged] 普通登录不标记管理作用域，专用 OTP 入口才签发新管理会话', async () => {
    const challenge = await issueDeliveredChallengeToken(ownerEmail);
    const input = {
      grantType: 'email_otp' as const,
      challengeToken: challenge.challengeToken,
      emailOtpCode: challenge.code,
    };
    const ordinary = await authService.createSession(input);

    expect(ordinary.ok).toBe(true);
    if (!ordinary.ok) return;
    await denied(ordinary.body.session.accessToken, 403);
    await getPool().query(
      "UPDATE email_otp_challenges SET created_at=clock_timestamp()-interval '2 minutes'",
    );
    const adminChallenge = await issueDeliveredChallengeToken(ownerEmail);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/sessions',
      payload: {
        ...input,
        challengeToken: adminChallenge.challengeToken,
        emailOtpCode: adminChallenge.code,
      },
    });

    expect(response.statusCode).toBe(200);
    const token = response.json().session.accessToken as string;

    expect(token).not.toBe(ordinary.body.session.accessToken);
    expect(await sessionRepository.hasAdminScope(token)).toBe(true);
    expect(await sessionRepository.hasAdminScope(ordinary.body.session.accessToken)).toBe(false);
    const httpResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(httpResponse.statusCode).toBe(200);
    // Verification code has been consumed; no further verification codes can be issued for managing the session.
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/sessions',
      payload: {
        ...input,
        challengeToken: adminChallenge.challengeToken,
        emailOtpCode: adminChallenge.code,
      },
    });

    expect(replay.statusCode).toBe(400);
  });
  it('Development 资格也不等于作用域；Production、Staging 和冲突信号均禁用固定身份资格', async () => {
    const env = getServerEnv();

    expect(hasAdminQualification('dev@df.test', env)).toBe(true);
    expect(hasAdminQualification('dev@df.test', { ...env, NODE_ENV: 'production' })).toBe(false);
    expect(hasAdminQualification('dev@df.test', { ...env, DF_ENVIRONMENT: 'staging' })).toBe(false);
    await denied((await session('dev@df.test')).token, 403);
  });
});

it('浏览器登录仅返回公开标识，跨站、缺 Cookie 和错配标识均不能访问，退出后重放失败', async () => {
  const challenge = await issueDeliveredChallengeToken(ownerEmail);
  const payload = {
    grantType: 'email_otp',
    challengeToken: challenge.challengeToken,
    emailOtpCode: challenge.code,
  };
  const origin = 'http://localhost:10042';
  const headers = { host: 'localhost:10042', origin, 'x-pressay-admin-browser': '1' };
  const url = '/api/v1/admin/auth/sessions';
  expect(
    (
      await app.inject({
        method: 'POST',
        url,
        payload,
        headers: { ...headers, origin: 'https://other.invalid' },
      })
    ).statusCode,
  ).toBe(403);
  const login = await app.inject({ method: 'POST', url, payload, headers });
  expect(login.statusCode).toBe(200);
  const id = login.json().session.accessToken as string;
  expect(id).toMatch(/^browser\./);
  const cookie = login.cookies[0]!;
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/', maxAge: 2592000 });
  expect(login.body).not.toContain(cookie.value);
  const auth = {
    ...headers,
    authorization: 'Bearer ' + id,
    cookie: cookie.name + '=' + cookie.value,
  };
  const users = (h: Record<string, string>) =>
    app.inject({ url: '/api/v1/admin/users', headers: h });
  expect((await users({ ...auth, cookie: '' })).statusCode).toBe(401);
  expect((await users({ ...auth, authorization: '' })).statusCode).toBe(401);
  expect((await users({ ...auth, authorization: 'Bearer browser.other' })).statusCode).toBe(401);
  expect((await users({ ...auth, 'sec-fetch-site': 'same-site' })).statusCode).toBe(403);
  expect((await users(auth)).statusCode).toBe(200);
  const logout = await app.inject({ method: 'DELETE', url: url + '/current', headers: auth });
  expect(logout.statusCode).toBe(204);
  expect(logout.cookies[0]).toMatchObject({ name: cookie.name, maxAge: 0 });
  const replay = await users(auth);
  expect(replay.statusCode).toBe(401);
  expect(replay.cookies[0]).toMatchObject({ name: cookie.name, maxAge: 0 });
});

it('管理会话签发后最多空闲七天，活跃续期不超过签发后三十天，过期不能复活', async () => {
  const account = await userRepository.findOrCreateByEmail(ownerEmail);
  const admin = await withTransaction((client) =>
    sessionRepository.createAdmin(account.id, 30 * 86400, client),
  );
  expect(Date.parse(admin.expiresAt) - Date.now()).toBeLessThanOrEqual(7 * 86400000 + 1000);
  const age = async (days: number, idle: number) =>
    getPool().query(
      "UPDATE sessions SET created_at=clock_timestamp()-$2 * interval '24 hours', last_seen_at=clock_timestamp()-$3 * interval '24 hours', expires_at=clock_timestamp()+interval '10 days' WHERE id=$1",
      [admin.id, days, idle],
    );
  await age(29, 1);
  const active = await sessionRepository.resolve(admin.token);
  expect(Date.parse(active!.expiresAt) - Date.now()).toBeCloseTo(86400000, -4);
  for (const [days, idle] of [
    [31, 1],
    [9, 8],
  ] as const) {
    await age(days, idle);
    expect(await sessionRepository.resolve(admin.token)).toBeNull();
    expect(await sessionRepository.hasAdminScope(admin.token)).toBe(false);
  }
});
