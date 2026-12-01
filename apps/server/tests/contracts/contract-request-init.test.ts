import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import * as contracts from '@pressay/contracts';
import {
  API_ERROR_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  externalApiPath,
  toRequestInit,
  type EndpointMeta,
} from '@pressay/contracts';

import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Contract package request construction × server-side access control for incoming and outgoing messages.
 *
 * Four TS clients all use `toRequestInit` derived request headers; here, each endpoint without a request body is constructed according to it.
 * The real form is sent to the server, and it is asserted that the admission layer (framework parsing, route pre-processing) does not reject it—refresh / log out / account cancellation has been attempted.
 * The client sent a `content-type: application/json` request to the framework, resulting in a 400 response. It was successful 0 times in the devlog.
 * After access, authentication or business processing follows. 401/404/2xx are all considered successful; 400 indicates that the constructor is not isomorphic to the server.
 * 5xx represents a server-side defect, which cannot be falsely reported as a success due to the weak assertion of "not 400".
 */

const ENDPOINTS: readonly EndpointMeta[] = Object.values(contracts).flatMap((value) => {
  if (!value || typeof value !== 'object') return [];
  const meta = value as Partial<EndpointMeta>;
  if (typeof meta.key !== 'string' || typeof meta.method !== 'string') return [];
  if (typeof meta.path !== 'string' || typeof meta.auth !== 'string') return [];
  if (typeof meta.idempotent !== 'boolean' || typeof meta.maxBodyBytes !== 'number') return [];
  return [meta as EndpointMeta];
});

const BODYLESS = ENDPOINTS.filter(
  (meta) => meta.maxBodyBytes === REQUEST_BODY_LIMIT.none && !meta.path.startsWith('/ws/'),
);
const WELL_FORMED_TOKEN = 'a'.repeat(64);

function paramsOf(meta: EndpointMeta): Record<string, string> {
  const params: Record<string, string> = {};
  for (const match of meta.path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/gu))
    params[match[1] as string] = 'probe';
  return params;
}

let app: FastifyInstance;

useIsolatedDatabase(async () => {
  const { createApp } = await import('../../src/app.js');
  app = await createApp();
});

afterAll(async () => {
  await app?.close();
});

describe('契约包请求构造 × 服务端准入', () => {
  it('契约包里存在无请求体端点', () => {
    expect(BODYLESS.map((meta) => meta.key)).toContain('auth.sessions.delete');
  });

  for (const meta of BODYLESS) {
    it(`${meta.method} ${externalApiPath(meta.path)}（${meta.key}）按 toRequestInit 形态发送不被准入层拒绝`, async () => {
      const init = toRequestInit(meta, {
        ...(meta.auth === 'bearer-session' || meta.auth === 'admin-session'
          ? { token: WELL_FORMED_TOKEN }
          : {}),
        params: paramsOf(meta),
        headers: { [contracts.DF_CLIENT_HEADER]: 'pressay-macos/0.9.0' },
      });

      expect(init.headers).not.toHaveProperty('content-type');
      expect(init.body).toBeUndefined();

      const response = await app.inject({
        method: init.method,
        url: externalApiPath(init.path),
        headers: { ...init.headers },
      });
      if (response.statusCode >= 400) {
        const body = API_ERROR_RESPONSE_SCHEMA.strict().safeParse(response.json());
        expect(body.success, `${meta.key}：错误体不是契约错误体 ${response.body}`).toBe(true);
      }
      // The OAuth callback must carry the state provided by Google; probes without a query should proceed to business verification and be rejected.
      // The successful query callback is verified by google-routes.test.ts, without expanding the admission assertion for other non-core interfaces.
      if (meta.key === 'auth.google.callback') {
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ code: 'invalid_request', message: 'Google 回调无效' });
        return;
      }

      expect(
        response.statusCode,
        `${meta.key}：无体请求不应触发客户端形状错误或服务端异常：${response.body}`,
      ).toSatisfy((status: number) => [200, 204, 401, 404].includes(status));
    });
  }
});
