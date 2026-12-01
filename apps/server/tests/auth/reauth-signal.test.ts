import { readFileSync } from 'node:fs';

import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import {
  API_ERROR_RESPONSE_SCHEMA,
  GET_ME_ENDPOINT,
  GET_SPEECH_PROVIDERS_ENDPOINT,
  LIST_DICTIONARY_ENTRIES_ENDPOINT,
  clientActionFor,
} from '@pressay/contracts';

import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

const API = '/api';

/** Three-terminal shared failure signal sample: The server checks this, and both native terminals consume the same sample as needed. */
const REAUTH_SIGNAL_FIXTURE = new URL(
  '../../../../packages/contracts/fixtures/reauth-signal.json',
  import.meta.url,
);

interface ReauthSignal {
  status: number;
  bodyFields: string[];
  frozen: { code: string };
  action: string;
  diagnosticOnly: string[];
}

function reauthSignal(): ReauthSignal {
  return JSON.parse(readFileSync(REAUTH_SIGNAL_FIXTURE, 'utf8')) as ReauthSignal;
}

/** Bearer with valid shape but not corresponding to any session: After completing the authentication process, a real invalidation signal is received. */
const NOT_A_SESSION = 'Bearer 00000000000000000000000000000000';

let app: FastifyInstance;

useIsolatedDatabase(async () => {
  const { createApp } = await import('../../src/app.js');
  app = await createApp();
});

afterAll(async () => {
  await app?.close();
});

describe('失效信号', () => {
  it('[auth.reauth-signal-frozen] 每个 bearer 端点的失效信号同形，客户端可依赖面只有 status、code 与行动', async () => {
    // Bearer endpoints of three different resource families: Signals must come from the same layer, rather than each endpoint writing their own copy.
    const endpoints = [
      GET_ME_ENDPOINT,
      GET_SPEECH_PROVIDERS_ENDPOINT,
      LIST_DICTIONARY_ENTRIES_ENDPOINT,
    ];
    const signals: { endpoint: string; status: number; fields: string[]; code: string }[] = [];

    for (const endpoint of endpoints) {
      const response = await app.inject({
        method: endpoint.method,
        url: `${API}${endpoint.path}`,
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: NOT_A_SESSION },
      });
      // The strict parsing asserts that the set of fields is exactly `message` and `code`: every additional field represents a fact that more clients will rely on.
      const body = API_ERROR_RESPONSE_SCHEMA.strict().safeParse(response.json());
      expect(body.success, `${endpoint.key}：失效响应不是契约错误体 ${response.body}`).toBe(true);
      if (!body.success) continue;
      signals.push({
        endpoint: endpoint.key,
        status: response.statusCode,
        fields: Object.keys(response.json() as object).sort(),
        code: body.data.code,
      });
    }

    // It is expected that the sample used for three-terminal sharing will be taken from this document; no literal values will be written separately in this document: the sample is the factual source of the frozen surface.
    const frozen = reauthSignal();

    expect(signals).toHaveLength(endpoints.length);
    for (const signal of signals) {
      expect(signal.status, `${signal.endpoint}：失效状态码漂移`).toBe(frozen.status);
      expect(signal.code, `${signal.endpoint}：失效错误码漂移`).toBe(frozen.frozen.code);
      expect(signal.fields, `${signal.endpoint}：错误体字段集合漂移`).toEqual(
        [...frozen.bodyFields].sort(),
      );
    }
    // The client acts on the action branch instead of the code branch, and the action mapping is part of the signal.
    expect(clientActionFor(frozen.frozen.code)).toBe(frozen.action);
    // If the diagnostic field remains outside the frozen area, otherwise changing the wording would result in compatibility issues.
    expect(frozen.diagnosticOnly).not.toContain('code');
    expect(frozen.bodyFields).toEqual(expect.arrayContaining(frozen.diagnosticOnly));
  });
});
