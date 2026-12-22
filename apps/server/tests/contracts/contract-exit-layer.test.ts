import {
  contractDocumentPath,
  hasContractDocuments,
} from '../../../../packages/contracts/testing/documentation.mjs';
import { readFileSync } from 'node:fs';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';
// Only the unsupported-client probe uses a version below this minimum.
process.env['DF_CLIENT_POLICY'] = JSON.stringify({ 'pressay-macos': { minimumVersion: '0.5.0' } });

import {
  API_ERROR_RESPONSE_SCHEMA,
  API_ERROR_STATUS,
  type ApiErrorCode,
  CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
  DF_CLIENT_HEADER,
  GET_ME_ENDPOINT,
  DELETE_AUTH_SESSION_ENDPOINT,
  UPDATE_MY_PREFERENCES_ENDPOINT,
} from '@pressay/contracts';

import { parseApiDocument } from '../../../../scripts/toolchain/scripts/contracts/grammar.mjs';

import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Runtime probe for exit layer errors (the contract format "Exit Layer Errors", the contract verification rules "Verification Layer").
 *
 * The exit layer refers to each layer where a response is generated outside of the processor: framework parsing, route pre-checking, unmatched routes, and uncaptured exceptions.
 * Their `(status, code)` combinations are defined only once in the `shared` exit table; here, the actual requests are listed layer by layer.
 * Assert that the table contains every probed combination and that at least one probe covers each row. Assert the shared error body and `Cache-Control` at the response boundary.
 */

const API = '/api';
const THROWING_ROUTE = '/__contract_probe/throw';

interface ExitRow {
  status: number;
  code: string;
  layer: string;
  condition: string;
  lineNumber: number;
}

function exitTable(): ExitRow[] {
  const document = parseApiDocument(
    readFileSync(contractDocumentPath('api', '_shared.md'), 'utf8'),
    '_shared.md',
  ) as unknown as { exitTable: ExitRow[] };
  return document.exitTable;
}

function pairKey(status: number, code: string, layer?: string): string {
  return layer ? `${layer} ${status} ${code}` : `${status} ${code}`;
}

async function buildApp(): Promise<FastifyInstance> {
  const { createApp } = await import('../../src/app.js');
  const app = await createApp();
  // Uncaught exceptions can only be triggered by a deliberately misplaced route; it does not belong to the contract surface and exists only within this test process.
  app.get(THROWING_ROUTE, async () => {
    throw new Error('contract exit-layer probe');
  });
  return app;
}

interface Probe {
  readonly name: string;
  readonly layer: '框架解析' | '路由前置' | '未匹配路由' | '未捕获异常';
  run(app: FastifyInstance): Promise<LightMyRequestResponse>;
}

const PROBES: readonly Probe[] = [
  {
    name: '缺少客户端身份头',
    layer: '路由前置',
    run: (app) => app.inject({ url: '/api/v1/me' }),
  },
  {
    name: '非法客户端身份',
    layer: '路由前置',
    run: (app) => app.inject({ url: '/api/v1/me', headers: { 'x-df-client': 'broken' } }),
  },
  {
    name: '未知路由',
    layer: '未匹配路由',
    run: (app) => app.inject({ method: 'GET', url: `${API}/v1/does-not-exist` }),
  },
  {
    name: '非法 JSON',
    layer: '框架解析',
    run: (app) =>
      app.inject({
        method: 'POST',
        url: `${API}${CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.path}`,
        headers: { [DF_CLIENT_HEADER]: 'pressay-macos/1.3.1', 'content-type': 'application/json' },
        payload: '{"email": ',
      }),
  },
  {
    name: '超过端点请求体上限',
    layer: '框架解析',
    run: (app) =>
      app.inject({
        method: 'POST',
        url: `${API}${CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.path}`,
        headers: { [DF_CLIENT_HEADER]: 'pressay-macos/1.3.1', 'content-type': 'application/json' },
        payload: JSON.stringify({
          email: 'x'.repeat(CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.maxBodyBytes + 1024),
        }),
      }),
  },
  {
    name: 'Content-Type 不符',
    layer: '框架解析',
    run: (app) =>
      app.inject({
        method: 'POST',
        url: `${API}${CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.path}`,
        headers: { [DF_CLIENT_HEADER]: 'pressay-macos/1.3.1', 'content-type': 'text/plain' },
        payload: 'email=preview@pressay.ai',
      }),
  },
  {
    name: '声明 JSON Content-Type 而请求体为空',
    layer: '框架解析',
    // The client mistakenly sent a request with the correct content-type, which was not accepted by the framework at the parsing layer. The request did not proceed to the routing phase or authentication.
    run: (app) =>
      app.inject({
        method: DELETE_AUTH_SESSION_ENDPOINT.method,
        url: `${API}${DELETE_AUTH_SESSION_ENDPOINT.path}`,
        headers: {
          [DF_CLIENT_HEADER]: 'pressay-macos/1.3.1',
          'content-type': 'application/json',
          authorization: 'Bearer 00000000000000000000000000000000',
        },
      }),
  },
  {
    name: '无请求体端点收到非空 body',
    layer: '路由前置',
    // Access precedes authentication: A forged Bearer will not trigger a 401 first.
    run: (app) =>
      app.inject({
        method: 'DELETE',
        url: `${API}${DELETE_AUTH_SESSION_ENDPOINT.path}`,
        headers: {
          [DF_CLIENT_HEADER]: 'pressay-macos/1.3.1',
          'content-type': 'application/json',
          authorization: 'Bearer 00000000000000000000000000000000',
        },
        payload: { extra: true },
      }),
  },
  {
    name: '客户端版本低于硬档线',
    layer: '路由前置',
    // Access precedes authentication: A forged Bearer will not trigger a 401 first.
    run: (app) =>
      app.inject({
        method: 'GET',
        url: `${API}${GET_ME_ENDPOINT.path}`,
        headers: {
          authorization: 'Bearer 00000000000000000000000000000000',
          [DF_CLIENT_HEADER]: 'pressay-macos/0.4.9',
        },
      }),
  },
  {
    name: '未捕获异常',
    layer: '未捕获异常',
    run: (app) => app.inject({ method: 'GET', url: THROWING_ROUTE }),
  },
];

interface Observed {
  readonly probe: string;
  readonly layer: string;
  readonly status: number;
  readonly code: ApiErrorCode;
}

let app: FastifyInstance;
let observed: Observed[] = [];

useIsolatedDatabase(async () => {
  app = await buildApp();
  observed = [];
  for (const probe of PROBES) {
    const response = await probe.run(app);
    const body = API_ERROR_RESPONSE_SCHEMA.strict().safeParse(response.json());
    expect(body.success, `${probe.name}：出口层漏出非契约错误体 ${response.body}`).toBe(true);
    expect(response.headers['cache-control'], `${probe.name}：缺少 Cache-Control: no-store`).toBe(
      'no-store',
    );
    if (body.success)
      observed.push({
        probe: probe.name,
        layer: probe.layer,
        status: response.statusCode,
        code: body.data.code,
      });
  }
});

afterAll(async () => {
  await app?.close();
});

it('错误出口探针逐一返回契约错误体、禁止缓存且状态码与错误码一致', () => {
  expect(observed).toHaveLength(PROBES.length);
  for (const item of observed) {
    expect(item.status, item.probe).toBe(API_ERROR_STATUS[item.code]);
  }
});

describe.skipIf(!hasContractDocuments)('出口层错误对账', () => {
  it('每个探针探到的 (层, status, code) 都在 shared 出口表内', () => {
    const rows = new Set(exitTable().map((row) => pairKey(row.status, row.code, row.layer)));
    const outside = observed.filter(
      (item) => !rows.has(pairKey(item.status, item.code, item.layer)),
    );

    expect(
      outside,
      outside
        .map((item) => `${item.probe}：${item.layer} \`${item.status} ${item.code}\` 不在出口表`)
        .join('\n'),
    ).toEqual([]);
    expect(observed.length).toBe(PROBES.length);
  });

  it('出口表每一行都被至少一个探针命中', () => {
    const hit = new Set(observed.map((item) => pairKey(item.status, item.code, item.layer)));
    const rows = exitTable();

    expect(rows.length).toBeGreaterThan(0);
    const missed = rows.filter((row) => !hit.has(pairKey(row.status, row.code, row.layer)));

    expect(
      missed,
      missed
        .map(
          (row) =>
            `_shared.md:${row.lineNumber} ${row.layer} \`${row.status} ${row.code}\`（${row.condition}）没有探针覆盖`,
        )
        .join('\n'),
    ).toEqual([]);
  });

  it('带未知字段的请求打到 bearer 端点，响应组合属于「端点 Errors ∪ 出口表」', async () => {
    // The order of authentication and shape verification is a matter of implementation details, but no matter who does it first, the issued combination must have an owner.
    const response = await app.inject({
      method: UPDATE_MY_PREFERENCES_ENDPOINT.method,
      url: `${API}${UPDATE_MY_PREFERENCES_ENDPOINT.path}`,
      headers: {
        [DF_CLIENT_HEADER]: 'pressay-macos/1.3.1',
        'content-type': 'application/json',
        authorization: 'Bearer 00000000000000000000000000000000',
      },
      payload: { bogus: 1 },
    });
    const body = API_ERROR_RESPONSE_SCHEMA.strict().safeParse(response.json());

    expect(body.success, `响应不是契约错误体：${response.body}`).toBe(true);
    expect(response.headers['cache-control']).toBe('no-store');
    if (!body.success) return;

    const document = parseApiDocument(
      readFileSync(contractDocumentPath('api', 'me.md'), 'utf8'),
      'me.md',
    ) as unknown as {
      endpoints: { method: string; path: string; errors: { status: number; code: string }[] }[];
    };
    const endpoint = document.endpoints.find(
      (item) =>
        item.method === UPDATE_MY_PREFERENCES_ENDPOINT.method &&
        item.path === `${API}${UPDATE_MY_PREFERENCES_ENDPOINT.path}`,
    );

    expect(endpoint, 'me.md 缺少 PATCH /api/v1/me/preferences').toBeDefined();
    const allowed = new Set([
      ...exitTable().map((row) => pairKey(row.status, row.code)),
      ...(endpoint?.errors ?? []).map((error) => pairKey(error.status, error.code)),
    ]);
    const pair = pairKey(response.statusCode, body.data.code);

    expect(allowed.has(pair), `\`${pair}\` 既不在端点 Errors 也不在出口表`).toBe(true);
  });
});
