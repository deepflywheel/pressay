import {
  contractDocumentPath,
  hasContractDocuments,
} from '../../../../packages/contracts/testing/documentation.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import * as contracts from '@pressay/contracts';
import { SPEECH_RUN_CHANNEL_ROUTE } from '@pressay/contracts';

import { parseApiDocument } from '../../../../scripts/toolchain/scripts/contracts/grammar.mjs';

import { registerEnterpriseInquiryRoutes } from '../../src/modules/enterprise-inquiries/route.js';
import { API_PREFIX, registerOperationalRoutes } from '../../src/app.js';
import { MAX_REQUEST_BODY_BYTES } from '../../src/platform/http/http-semantics.js';
import { registerAdminRoutes } from '../../src/modules/admin/route.js';
import { registerCommandRoutes } from '../../src/modules/writing/route.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import {
  registerAdminClientPolicies,
  registerClientPolicyRoutes,
} from '../../src/modules/client-policy/route.js';
import { registerDictionaryRoutes } from '../../src/modules/dictionary/route.js';
import {
  registerBillingRoutes,
  registerBillingWebhook,
  registerStoreWebhook,
} from '../../src/modules/billing/index.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { registerProductRoutes } from '../../src/modules/product/route.js';
import {
  registerAdminFeedbackRoutes,
  registerFeedbackRoutes,
} from '../../src/modules/feedback/route.js';
import { registerSpeechRoutes } from '../../src/modules/speech/route.js';
import { registerSpeechFileRoutes } from '../../src/modules/speech-files/route.js';
import {
  registerSpeechFlowWebSocket,
  registerSpeechRunRoutes,
} from '../../src/modules/speech-runs/route.js';

/**
 * Endpoint reconciliation (the contract verification rules「Projection Register」).
 *
 * The document is the sole source of facts, and the Machine Contract Package and Server Routing are its two projections: the three must define the same set of endpoints, the same set.
 * HTTP semantics. The document is only read via grammar.mjs (unified syntax). An endpoint is missing in the document, or the routing bypasses the contract.
 * Direct registration fails here.
 */

interface DocEndpoint {
  method: string;
  path: string;
  request: { auth: string; idempotent: boolean };
  response: { body: unknown };
  errors: { status: number; code: string; lineNumber: number }[];
  handshakeErrors: { status: number; code: string; lineNumber: number }[];
}

interface DocField {
  name: string;
  type: { kind: string; max?: number | null };
  children: DocField[];
}

interface ApiDocument {
  file: string;
  endpoints: DocEndpoint[];
  exitTable: { status: number; code: string; lineNumber: number }[];
}

/** Parse the full directory API documentation; if any file cannot be parsed, an error will be thrown, and the "unparseable state" will be marked immediately. */
function loadApiDocs(): ApiDocument[] {
  const documents: ApiDocument[] = [];
  const directory = contractDocumentPath('api');
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.md') || file === 'README.md') continue;
    const text = readFileSync(join(directory, file), 'utf8');
    documents.push(parseApiDocument(text, file) as unknown as ApiDocument);
  }
  return documents;
}

function documentedEndpoints(): { file: string; endpoint: DocEndpoint }[] {
  return loadApiDocs().flatMap((document) =>
    document.endpoints.map((endpoint) => ({ file: document.file, endpoint })),
  );
}

function documentedSurface(): Set<string> {
  // Anchor writes the actual method (SSE is POST, WS upgrade is GET). The delivery format is provided separately by the parser; there's no need to guess here.
  return new Set(
    documentedEndpoints().map(({ endpoint }) => `${endpoint.method} ${endpoint.path}`),
  );
}

function externalPath(path: string): string {
  // The operation endpoint is a complete path; the business endpoints are all hosted under API_PREFIX.
  return path.startsWith('/v1') ? `${API_PREFIX}${path}` : path;
}

function contractMetas(): Map<string, contracts.EndpointMeta> {
  const metas = new Map<string, contracts.EndpointMeta>();
  for (const value of Object.values(contracts)) {
    if (!value || typeof value !== 'object') continue;
    const meta = value as Partial<contracts.EndpointMeta>;
    if (typeof meta.key !== 'string' || typeof meta.method !== 'string') continue;
    if (typeof meta.path !== 'string' || typeof meta.auth !== 'string') continue;
    if (typeof meta.idempotent !== 'boolean' || typeof meta.maxBodyBytes !== 'number') continue;
    metas.set(`${meta.method} ${externalPath(meta.path)}`, meta as contracts.EndpointMeta);
  }
  return metas;
}

function contractSurface(): Set<string> {
  const surface = new Set(contractMetas().keys());
  surface.add(`GET ${SPEECH_RUN_CHANNEL_ROUTE}`);
  return surface;
}

export function contractVisibleRouteMethods(
  method: string | readonly string[],
  url: string,
): string[] {
  const methods = typeof method === 'string' ? [method] : [...method];
  return methods.filter((item) => {
    // The CORS plugin only generates wildcard OPTIONS requests; explicit OPTIONS requests at specific paths are actual routes.
    if (item === 'OPTIONS' && url === '*') return false;
    return true;
  });
}

async function routeSurface(bodyLimits?: Map<string, number>): Promise<Set<string>> {
  const surface = new Set<string>();
  // The reconciliation example does not generate a derived HEAD for Fastify, so the actual explicit HEAD will still be included in the collection.
  const app = Fastify({ exposeHeadRoutes: false });
  app.addHook('onRoute', (route) => {
    for (const method of contractVisibleRouteMethods(route.method, route.url)) {
      surface.add(`${method} ${route.url}`);
      if (bodyLimits && typeof route.bodyLimit === 'number') {
        bodyLimits.set(`${method} ${route.url}`, route.bodyLimit);
      }
    }
  });

  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  registerOperationalRoutes(app);
  registerClientPolicyRoutes(app);
  await registerBillingWebhook(app);
  await registerStoreWebhook(app);
  await app.register(
    async (instance) => {
      registerAuthRoutes(instance);
      registerAdminRoutes(instance);
      registerAdminClientPolicies(instance);
      registerMeRoutes(instance);
      registerBillingRoutes(instance);
      registerSpeechRoutes(instance);
      registerProductRoutes(instance);
      registerEnterpriseInquiryRoutes(instance);
      registerFeedbackRoutes(instance);
      registerAdminFeedbackRoutes(instance);
      registerSpeechRunRoutes(instance);
      registerSpeechFileRoutes(instance);
      registerCommandRoutes(instance);
      registerDictionaryRoutes(instance);
    },
    { prefix: API_PREFIX },
  );
  registerSpeechFlowWebSocket(app);
  await app.ready();
  await app.close();
  return surface;
}

const sorted = (surface: Set<string>): string[] => [...surface].sort();

describe('端点面对账', () => {
  it('只忽略 GET 自动附带的 HEAD 与 CORS 通配 OPTIONS，显式方法仍进入对账面', () => {
    expect(contractVisibleRouteMethods('GET', '/probe')).toEqual(['GET']);
    expect(contractVisibleRouteMethods('HEAD', '/probe')).toEqual(['HEAD']);
    expect(contractVisibleRouteMethods('OPTIONS', '/probe')).toEqual(['OPTIONS']);
    expect(contractVisibleRouteMethods('OPTIONS', '*')).toEqual([]);
  });
  it.skipIf(!hasContractDocuments)('控制面文档与机器契约包定义同一组 endpoint', () => {
    expect(sorted(documentedSurface())).toEqual(sorted(contractSurface()));
  });

  it('机器契约包与运行时路由面定义同一组 endpoint', async () => {
    expect(sorted(await routeSurface())).toEqual(sorted(contractSurface()));
  });

  it.skipIf(!hasContractDocuments)('文档的认证形态与幂等声明与机器契约包逐端点一致', () => {
    // HTTP semantics previously existed only in the natural language of documentation: no 'owner', no reconciliation, and typos would not result in red errors.
    // These two lines are now carried by the syntax line, and the contract package is its projection. Any changes on either side must be synchronized.
    const docs = new Map(
      documentedEndpoints().map(({ endpoint }) => [
        `${endpoint.method} ${endpoint.path}`,
        endpoint.request,
      ]),
    );
    const metas = contractMetas();
    for (const [surface, meta] of metas) {
      const doc = docs.get(surface);
      expect(doc, `${surface}：文档缺少该端点`).toBeDefined();
      expect(doc?.auth, `${surface}：认证形态与契约包不一致`).toBe(meta.auth);
      expect(doc?.idempotent, `${surface}：幂等声明与契约包不一致`).toBe(meta.idempotent);
    }

    expect(metas.size).toBeGreaterThan(20);
  });

  it('GET、PUT 与 DELETE 的幂等声明必须为真', () => {
    // RFC 9110 §9.2.2: Define these three methods as idempotent; if it cannot be filled with "yes", it indicates that the method selection is incorrect.
    // Idempotent refers to the state effect, which has nothing to do with whether the second attempt returns a 404/409 error—this criterion is written as
    // the contract format, this is where its execution takes place.
    for (const [surface, meta] of contractMetas()) {
      if (!['GET', 'PUT', 'DELETE'].includes(meta.method)) continue;
      expect(meta.idempotent, `${surface}：${meta.method} 必须幂等`).toBe(true);
    }
  });

  it('每条路由的请求体上限取自契约，且不高于框架兜底值', async () => {
    const bodyLimits = new Map<string, number>();
    await routeSurface(bodyLimits);
    const metas = contractMetas();
    for (const [surface, meta] of metas) {
      expect(bodyLimits.get(surface), `${surface}：路由未从契约取请求体上限`).toBe(
        meta.maxBodyBytes,
      );
      expect(meta.maxBodyBytes).toBeLessThanOrEqual(MAX_REQUEST_BODY_BYTES);
    }

    expect(bodyLimits.size).toBeGreaterThanOrEqual(metas.size);
  });

  it.skipIf(!hasContractDocuments)('审计列表的截断上限在文档与契约包里是同一个数', () => {
    // The upper limit of truncation is a wire fact: the documentation states 100, but if a different value is taken in implementation, the client will display "the last 100 items".
    // Read as if it's an entire audit. In syntax, it represents the upper limit of the length of the response `logs` array; there can only be one number on either side.
    const surface = `${contracts.GET_ADMIN_AUDIT_LOGS_ENDPOINT.method} ${externalPath(contracts.GET_ADMIN_AUDIT_LOGS_ENDPOINT.path)}`;
    const endpoint = documentedEndpoints().find(
      (item) => `${item.endpoint.method} ${item.endpoint.path}` === surface,
    )?.endpoint;

    expect(endpoint, `${surface}：文档缺少该端点`).toBeDefined();
    const body = endpoint?.response.body;

    expect(Array.isArray(body), `${surface}：响应 Body 必须展开字段`).toBe(true);
    const logs = (body as DocField[]).find((field) => field.name === 'logs');

    expect(logs?.type.kind, `${surface}：响应缺少 logs 数组`).toBe('array');
    expect(logs?.type.max, `${surface}：logs 数组长度上限与 ADMIN_AUDIT_LOG_LIMIT 不一致`).toBe(
      contracts.ADMIN_AUDIT_LOG_LIMIT,
    );
  });

  it.skipIf(!hasContractDocuments)('文档错误行的 status↔code 组合与 API_ERROR_STATUS 一致', () => {
    // The error occurred because it was not present in any reconciliation layer, resulting in "document writing conflicts and invalid requests in implementation".
    // This type of drift will not result in a red status. The status is uniquely derived by the code via API_ERROR_STATUS (server failure()).
    // In the same origin, every pair of handwritten documents—endpoints, error conditions, handshake rejection conditions, and exit tables—must hit that table.
    let checked = 0;
    const verify = (label: string, error: { status: number; code: string }): void => {
      expect(
        contracts.API_ERROR_CODE_SCHEMA.safeParse(error.code).success,
        `${label}：错误码 ${error.code} 不在闭合枚举内`,
      ).toBe(true);
      expect(
        error.status,
        `${label}：\`${error.status} ${error.code}\` 与 API_ERROR_STATUS 不一致`,
      ).toBe(contracts.API_ERROR_STATUS[error.code as keyof typeof contracts.API_ERROR_STATUS]);
      checked += 1;
    };
    for (const document of loadApiDocs()) {
      for (const row of document.exitTable) verify(`${document.file}:${row.lineNumber}`, row);
      for (const endpoint of document.endpoints) {
        for (const error of [...endpoint.errors, ...endpoint.handshakeErrors]) {
          verify(`${document.file}:${error.lineNumber}`, error);
        }
      }
    }
    // An empty match means that the document format has drifted from the parser, and this test will fail silently.
    expect(checked).toBeGreaterThan(50);
  });
});
