import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { ENTERPRISE_INQUIRY_INPUT_SCHEMA } from '@pressay/contracts';
import {
  createEnterpriseInquiry,
  listEnterpriseInquiries,
} from '../../src/data-access/enterprise-inquiry.repository.js';
import { getPool } from '../../src/platform/db/database.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { registerEnterpriseInquiryRoutes } from '../../src/modules/enterprise-inquiries/route.js';
import { installHttpSemantics } from '../../src/platform/http/http-semantics.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

process.env['NODE_ENV'] = 'development';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'owner@pressay.ai';
useIsolatedDatabase();
const input = (overrides = {}) =>
  ENTERPRISE_INQUIRY_INPUT_SCHEMA.parse({
    submissionId: randomUUID(),
    workEmail: ' Buyer@Example.com ',
    companyName: ' Example ',
    companySize: '11-50',
    expectedUsers: '1-10',
    jobTitle: ' Lead ',
    message: '',
    locale: 'zh-CN',
    ...overrides,
  });
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});
async function server() {
  app = Fastify();
  installHttpSemantics(app);
  await app.register(
    async (instance) => {
      registerEnterpriseInquiryRoutes(instance);
      registerAuthRoutes(instance, { apple: null, google: null });
    },
    { prefix: '/api' },
  );
  return app;
}
describe('企业咨询', () => {
  it('[enterprise.retry-is-idempotent] 重试不新增、不覆盖，不同内容冲突', async () => {
    const value = input();

    expect(
      await Promise.all(Array.from({ length: 8 }, () => createEnterpriseInquiry(value))),
    ).toEqual(Array(8).fill('accepted'));
    expect(await createEnterpriseInquiry({ ...value, companyName: 'Changed' })).toBe('conflict');
    expect(await createEnterpriseInquiry({ ...value, workEmail: 'other@example.com' })).toBe(
      'conflict',
    );

    const rows = await listEnterpriseInquiries({});

    expect(rows.totalItems).toBe(1);
    expect(rows.items[0]).toMatchObject({
      id: value.submissionId,
      workEmail: 'buyer@example.com',
      companyName: 'Example',
    });
  });
  it('[enterprise.concurrent-email-limit] 同邮箱并发只收五条，重试不占额度，小时后恢复', async () => {
    const first = input();

    expect(await createEnterpriseInquiry(first)).toBe('accepted');

    const results = await Promise.all(
      Array.from({ length: 9 }, () => createEnterpriseInquiry(input())),
    );

    expect(results.filter((value) => value === 'accepted')).toHaveLength(4);
    expect(results.filter((value) => value === 'rate-limited')).toHaveLength(5);
    expect(await createEnterpriseInquiry(first)).toBe('accepted');

    await getPool().query(
      "UPDATE enterprise_inquiries SET created_at = now() - interval '2 hours'",
    );

    expect(await createEnterpriseInquiry(input())).toBe('accepted');
  });
  it('[enterprise.search-and-pagination] 搜索字面通配符、稳定分页、空页仍返回总数', async () => {
    for (const companyName of ['Alpha %_', 'ALPHA', 'Beta'])
      await createEnterpriseInquiry(input({ companyName }));

    expect((await listEnterpriseInquiries({ search: '%_' })).items).toHaveLength(1);
    const first = await listEnterpriseInquiries({ search: 'alpha', pageSize: 1 });
    const second = await listEnterpriseInquiries({ search: 'alpha', pageSize: 1, page: 2 });

    expect(first.totalItems).toBe(2);
    expect(second.totalItems).toBe(2);
    expect(first.items[0]?.id).not.toBe(second.items[0]?.id);
    expect(await listEnterpriseInquiries({ search: 'alpha', page: 10 })).toMatchObject({
      totalItems: 2,
      items: [],
    });
    expect((await listEnterpriseInquiries({ search: "' OR true --" })).totalItems).toBe(0);
  });
  it('公开提交真实落库，校验必填、枚举、长度和未知字段，冲突与限流返回真实错误', async () => {
    const api = await server();
    for (const patch of [
      { companyName: ' ' },
      { workEmail: 'invalid' },
      { expectedUsers: '999' },
      { jobTitle: 'x'.repeat(201) },
      { message: 'x'.repeat(5001) },
      { unknown: true },
    ]) {
      expect(
        (
          await api.inject({
            method: 'POST',
            url: '/api/v1/enterprise-inquiries',
            payload: { ...input(), ...patch },
          })
        ).statusCode,
      ).toBe(400);
    }
    const value = input();

    expect(
      (
        await api.inject({ method: 'POST', url: '/api/v1/enterprise-inquiries', payload: value })
      ).json(),
    ).toEqual({ accepted: true });
    const httpResponse = await api.inject({
      method: 'POST',
      url: '/api/v1/enterprise-inquiries',
      payload: { ...value, jobTitle: 'Other' },
    });
    expect(httpResponse.statusCode).toBe(409);
    expect((await listEnterpriseInquiries({})).totalItems).toBe(1);
    await api.inject({ method: 'POST', url: '/api/v1/enterprise-inquiries', payload: value });
    await api.inject({ method: 'POST', url: '/api/v1/enterprise-inquiries', payload: value });
    const response = await api.inject({
      method: 'POST',
      url: '/api/v1/enterprise-inquiries',
      payload: value,
    });

    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBeDefined();
    expect(response.headers['cache-control']).toBe('no-store');
  });
  it('[enterprise.admin-session-issued] 专用入口验证 OTP，客户登录无管理标记，拒绝非管理邮箱与错误验证码', async () => {
    const { authService } = await import('../../src/modules/auth/service.js');
    const challenge = await authService.createEmailOtpChallenge({ email: 'dev@df.test' });

    expect(challenge.ok).toBe(true);
    if (!challenge.ok) return;
    const api = await server();
    const body = {
      grantType: 'email_otp',
      challengeToken: challenge.body.challengeToken,
      emailOtpCode: '123456',
    };

    const httpResponse = await api.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/sessions',
      payload: { ...body, emailOtpCode: '000000' },
    });

    expect(httpResponse.statusCode).toBe(400);

    const response = await api.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/sessions',
      payload: body,
    });

    expect(response.statusCode).toBe(200);
    const token = response.json().session.accessToken as string;

    expect(await sessionRepository.hasAdminScope(token)).toBe(true);
    const requestResponse = await api.inject({
      method: 'GET',
      url: '/api/v1/admin/enterprise-inquiries',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(requestResponse.statusCode).toBe(200);
    expect(
      (
        await api.inject({
          method: 'POST',
          url: '/api/v1/admin/auth/sessions',
          payload: { grantType: 'handoff_ticket', ticket: 'x' },
        })
      ).statusCode,
    ).toBe(400);
    const { encodeChallengeToken } = await import('../../src/modules/auth/challenge-token.js');
    const forbidden = await api.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/sessions',
      payload: {
        ...body,
        challengeToken: encodeChallengeToken({
          email: 'member@example.com',
          challengeId: randomUUID(),
          locale: 'en-US',
        }),
      },
    });

    expect(forbidden.statusCode).toBe(403);
  });
  it('[enterprise.admin-only] 只允许管理会话和当前管理资格同时成立的查询', async () => {
    const api = await server();
    await createEnterpriseInquiry(input());
    const owner = await userRepository.findOrCreateByEmail('owner@pressay.ai');
    const member = await userRepository.findOrCreateByEmail('member@example.com');
    const customerSession = await sessionRepository.create(owner.id, 3600);
    const memberSession = await sessionRepository.create(member.id, 3600);
    const adminSession = await sessionRepository.create(owner.id, 3600);
    await getPool().query('UPDATE sessions SET admin_scope = true WHERE id = $1', [
      adminSession.id,
    ]);
    const read = (token?: string, suffix = '') =>
      api.inject({
        method: 'GET',
        url: '/api/v1/admin/enterprise-inquiries' + suffix,
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });

    expect((await read()).statusCode).toBe(401);
    expect((await read(memberSession.token)).statusCode).toBe(403);
    expect((await read(customerSession.token)).statusCode).toBe(403);
    expect((await read(adminSession.token)).json()).toMatchObject({
      totalItems: 1,
      items: [{ companyName: 'Example' }],
    });
    expect((await read(adminSession.token, '?page=0')).statusCode).toBe(400);
    expect((await read(adminSession.token, '?pageSize=101')).statusCode).toBe(400);
    expect((await read(adminSession.token, '?unknown=x')).statusCode).toBe(400);

    await getPool().query("UPDATE users SET email = 'revoked@example.com' WHERE id = $1", [
      owner.id,
    ]);

    expect((await read(adminSession.token)).statusCode).toBe(403);

    await getPool().query(
      "UPDATE sessions SET expires_at = now() - interval '1 second' WHERE id = $1",
      [adminSession.id],
    );

    expect((await read(adminSession.token)).statusCode).toBe(401);
  });
});
