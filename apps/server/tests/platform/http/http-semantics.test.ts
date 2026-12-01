import { describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import * as contracts from '@pressay/contracts';
import {
  GET_ME_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
  READYZ_ENDPOINT,
  DELETE_AUTH_SESSION_ENDPOINT,
  REQUEST_BODY_LIMIT,
  externalApiPath,
  type EndpointMeta,
} from '@pressay/contracts';

import type { FastifyInstance } from 'fastify';

import { websiteSessionCookieName } from '../../../src/platform/http/website-session.js';
import { useIsolatedDatabase } from '../../helpers/postgres-test-db.js';

/**
 * Runtime reconciliation of HTTP semantics (the contract format).
 *
 * The criterion is in the Control Plane, the fact is in the contract package, and the behavior is in installHttpSemantics; here it is asserted that it has actually occurred.
 * Without this layer, defects such as "401: no challenge provided" and "responses can be cached by proxies" are not within the scope of any testing.
 */

const API = '/api';
const installedClient = { 'X-DF-Client': 'pressay-ios/1.2.1' };
/** Cookie value that is valid in shape but corresponds to no session, used to trigger "Credentials exist but invalid". */
const WELL_FORMED_COOKIE = 'a'.repeat(64);

async function buildApp(): Promise<FastifyInstance> {
  const { createApp } = await import('../../../src/app.js');
  return createApp();
}

useIsolatedDatabase(async () => {});

/** Enumerate all HTTP endpoints from the contract registry (excluding WS channels), ensuring that the test does not manually copy the list. */
const ENDPOINT_METAS: readonly EndpointMeta[] = Object.values(contracts).flatMap((value) => {
  if (!value || typeof value !== 'object') return [];
  const meta = value as Partial<EndpointMeta>;
  if (typeof meta.key !== 'string' || typeof meta.method !== 'string') return [];
  if (typeof meta.path !== 'string' || typeof meta.auth !== 'string') return [];
  if (typeof meta.idempotent !== 'boolean' || typeof meta.maxBodyBytes !== 'number') return [];
  return [meta as EndpointMeta];
});

function probeUrl(meta: EndpointMeta): string {
  return externalApiPath(meta.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/gu, 'probe'));
}

describe('鉴权从契约派生（守卫）', () => {
  // The authentication preHandler has been derived from the contract auth by routeOptions, and the handwritten code is not present in the structure;
  // This test prevents regression in the derived layer itself: enumerating all endpoints, with no credential requests returning a 401 status except for public and optional forms.
  it('无凭据请求：public 与 optional 之外的每个端点都是 401 且带 challenge', async () => {
    const requiresAuth = ENDPOINT_METAS.filter(
      (meta) =>
        meta.auth !== 'public' &&
        meta.auth !== 'optional-website-session' &&
        meta.auth !== 'stripe-signature',
    );

    expect(requiresAuth.length).toBeGreaterThanOrEqual(20);

    const app = await buildApp();
    try {
      for (const meta of requiresAuth) {
        const bodyless = meta.maxBodyBytes === REQUEST_BODY_LIMIT.none;
        const response = await app.inject({
          method: meta.method,
          url: probeUrl(meta),
          // The solid endpoints provide the minimum JSON body according to the contract format, ensuring that the admission layer can be observed even in cases where authentication rejection occurs earlier;
          // Authentication occurs before body verification (preHandler before handler's parseBody), an empty object is sufficient.
          headers: installedClient,
          ...(bodyless ? {} : { payload: {} }),
        });
        expect(response.statusCode, `${meta.key}：无凭据必须 401`).toBe(401);
        expect(
          response.headers['www-authenticate'],
          `${meta.key}：401 必须携带 challenge`,
        ).toBeDefined();
      }
    } finally {
      await app.close();
    }
  });

  it('路由手写 preHandler/preValidation 在注册期抛错，而不是被派生结果静默覆盖', async () => {
    const { routeOptions } = await import('../../../src/platform/http/http-semantics.js');
    const noop = async () => {};

    expect(() => routeOptions(GET_ME_ENDPOINT, { preHandler: [noop] })).toThrow(/不得手写/u);
    expect(() => routeOptions(GET_ME_ENDPOINT, { preValidation: noop })).toThrow(/不得手写/u);
  });

  it('admin-session 端点对非白名单会话一律 403（403 面见 admin-quota 全量对账）', async () => {
    // Each endpoint on the admin side has a 403 assertion, and zero-side-effect assertions are written in admin-quota.test.ts.
    // It is also driven by the enumeration of contracts. Here, it is merely asserted that the “admin” entity indeed exists within the contract structure, thereby preventing any issues related to the degradation of derived tables along with the contract itself.
    expect(
      ENDPOINT_METAS.filter((meta) => meta.auth === 'admin-session').length,
    ).toBeGreaterThanOrEqual(8);
  });
});

describe('HTTP 语义', () => {
  it('声明无请求体的端点收到多余 body 时 400，而不是静默忽略', async () => {
    // README: The request body must strictly follow the object structure. Unknown fields will result in a 400 error. The endpoint that checks against EMPTY_REQUEST_SCHEMA was not previously validated.
    // DELETE session requires a small JSON payload, and it must be rejected—access precedes authentication, so no valid session is needed here.
    const app = await buildApp();

    const stray = await app.inject({
      method: 'DELETE',
      url: `${API}${DELETE_AUTH_SESSION_ENDPOINT.path}`,
      headers: { ...installedClient, 'content-type': 'application/json' },
      payload: { extra: true },
    });

    expect(stray.statusCode).toBe(400);
    expect(stray.json()).toMatchObject({ code: 'invalid_request' });

    // Inorganic form of the real client: neither with Content-Type nor with body (`toRequestInit` derived result).
    // Previously, `payload: {}` was posted with a JSON header, effectively bypassing the framework behavior of "declaring JSON with an empty body → 400".
    const empty = await app.inject({
      method: 'DELETE',
      url: `${API}${DELETE_AUTH_SESSION_ENDPOINT.path}`,
      headers: installedClient,
    });
    // Access granted, proceed to authentication: 401 for no credentials.
    expect(empty.statusCode).toBe(401);

    await app.close();
  });

  it('每个响应都带 Cache-Control: no-store，含运维端点与未匹配路由', async () => {
    const app = await buildApp();

    const readyz = await app.inject({ method: 'GET', url: READYZ_ENDPOINT.path });

    expect(readyz.headers['cache-control']).toBe('no-store');

    const removedHealth = await app.inject({ method: 'GET', url: '/health' });

    expect(removedHealth.statusCode).toBe(404);
    expect(removedHealth.headers['cache-control']).toBe('no-store');

    const missing = await app.inject({ method: 'GET', url: `${API}/v1/nope` });

    expect(missing.statusCode).toBe(404);
    expect(missing.headers['cache-control']).toBe('no-store');

    await app.close();
  });

  it('Bearer 端点的 401 带 Bearer challenge，携带凭据时标注 invalid_token', async () => {
    const app = await buildApp();
    const url = `${API}${GET_ME_ENDPOINT.path}`;

    const anonymous = await app.inject({ method: 'GET', url, headers: installedClient });

    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers['www-authenticate']).toBe('Bearer realm="pressay"');
    expect(anonymous.headers['cache-control']).toBe('no-store');

    const rejected = await app.inject({
      method: 'GET',
      url,
      headers: { ...installedClient, authorization: 'Bearer 00000000000000000000000000000000' },
    });

    expect(rejected.statusCode).toBe(401);
    expect(rejected.headers['www-authenticate']).toBe(
      'Bearer realm="pressay", error="invalid_token"',
    );

    await app.close();
  });

  it('Cookie 端点的 401 带 Cookie challenge，scheme 跟着凭据载体走', async () => {
    const app = await buildApp();
    const url = `${API}${GET_WEBSITE_SESSION_ENDPOINT.path}`;

    const anonymous = await app.inject({ method: 'GET', url });

    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers['www-authenticate']).toBe('Cookie realm="pressay"');

    const rejected = await app.inject({
      method: 'GET',
      url,
      headers: { cookie: `${websiteSessionCookieName(false)}=${WELL_FORMED_COOKIE}` },
    });

    expect(rejected.statusCode).toBe(401);
    expect(rejected.headers['www-authenticate']).toBe(
      'Cookie realm="pressay", error="invalid_token"',
    );

    await app.close();
  });

  it('超过端点请求体上限的请求走框架层出口，返回统一错误体', async () => {
    const app = await buildApp();
    const oversized = 'x'.repeat(REQUEST_BODY_LIMIT.compact + 1024);

    const response = await app.inject({
      method: 'POST',
      url: `${API}/v1/auth/email-otp/challenges`,
      headers: { ...installedClient, 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'preview@pressay.ai', note: oversized }),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ message: '请求无法解析', code: 'invalid_request' });

    await app.close();
  });
});
