import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { GET_BILLING_ACCOUNT_ENDPOINT, CREATE_BILLING_ORDER_ENDPOINT } from '@pressay/contracts';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { installHttpSemantics, routeOptions } from '../../src/platform/http/http-semantics.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

process.env.NODE_ENV = 'development';
useIsolatedDatabase();
afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
async function fixture() {
  const user = await userRepository.findOrCreateByEmail('billing-session@pressay.ai');
  const session = await sessionRepository.create(user.id, 3600);
  const app = Fastify();
  installHttpSemantics(app);
  app.get(
    '/api' + GET_BILLING_ACCOUNT_ENDPOINT.path,
    routeOptions(GET_BILLING_ACCOUNT_ENDPOINT),
    async (request) => ({ userId: request.authUser?.id }),
  );
  app.post(
    '/api' + CREATE_BILLING_ORDER_ENDPOINT.path,
    routeOptions(CREATE_BILLING_ORDER_ENDPOINT),
    async (request) => ({ userId: request.authUser?.id }),
  );
  return { app, user, session, cookie: 'pressay_session=' + session.token };
}
describe('Billing 双载体鉴权', () => {
  it.each([
    {
      scenario: '无 Origin 的 Bearer 读取',
      method: 'GET',
      url: '/api/v1/billing/account',
      carrier: 'bearer',
      origin: undefined,
    },
    {
      scenario: '无 Origin 的 Cookie 读取',
      method: 'GET',
      url: '/api/v1/billing/account',
      carrier: 'cookie',
      origin: undefined,
    },
    {
      scenario: '同源 Cookie 写入',
      method: 'POST',
      url: '/api/v1/billing/orders',
      carrier: 'cookie',
      origin: 'http://127.0.0.1:10041',
    },
    {
      scenario: '无 Origin 的 Bearer 写入',
      method: 'POST',
      url: '/api/v1/billing/orders',
      carrier: 'bearer',
      origin: undefined,
    },
  ] as const)('$scenario 返回当前用户且禁止缓存', async ({ method, url, carrier, origin }) => {
    const { app, user, session, cookie } = await fixture();
    const credentials = {
      bearer: { authorization: `Bearer ${session.token}` },
      cookie: { cookie },
    };
    try {
      const response = await app.inject({
        method,
        url,
        headers: { ...credentials[carrier], ...(origin ? { origin } : {}) },
        ...(method === 'POST' ? { payload: {} } : {}),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ userId: user.id });
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });
  it.each([undefined, 'null', 'https://evil.test', 'http://localhost:10041'])(
    'Cookie写入拒绝缺失或错误Origin %s',
    async (origin) => {
      const buyerSession = await fixture();
      try {
        const response = await buyerSession.app.inject({
          method: 'POST',
          url: '/api/v1/billing/orders',
          headers: { cookie: buyerSession.cookie, ...(origin ? { origin } : {}) },
          payload: {},
        });
        expect(response.statusCode).toBe(403);
      } finally {
        await buyerSession.app.close();
      }
    },
  );
  it.each(['pressay_session=bad', 'pressay_session=', 'pressay_session'])(
    '坏Cookie也不能与Bearer同时提交 %s',
    async (cookie) => {
      const buyerSession = await fixture();
      try {
        const response = await buyerSession.app.inject({
          method: 'GET',
          url: '/api/v1/billing/account',
          headers: { cookie, authorization: 'Bearer ' + buyerSession.session.token },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe('invalid_request');
      } finally {
        await buyerSession.app.close();
      }
    },
  );
  it('过期/撤销会话不可用，401 challenge反映实际载体', async () => {
    const buyerSession = await fixture();
    try {
      await sessionRepository.revoke(buyerSession.session.token);
      const cookie = await buyerSession.app.inject({
        method: 'GET',
        url: '/api/v1/billing/account',
        headers: { cookie: buyerSession.cookie },
      });
      expect(cookie.statusCode).toBe(401);
      expect(cookie.headers['www-authenticate']).toBe(
        'Cookie realm="pressay", error="invalid_token"',
      );

      const bearer = await buyerSession.app.inject({
        method: 'GET',
        url: '/api/v1/billing/account',
        headers: { authorization: 'Bearer ' + buyerSession.session.token },
      });
      expect(bearer.statusCode).toBe(401);
      expect(bearer.headers['www-authenticate']).toBe(
        'Bearer realm="pressay", error="invalid_token"',
      );
    } finally {
      await buyerSession.app.close();
    }
  });
});
