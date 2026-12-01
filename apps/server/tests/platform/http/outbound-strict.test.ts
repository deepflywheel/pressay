import { DEFAULT_MY_PREFERENCES, SPEECH_FLOW_SERVER_MESSAGE_SCHEMA } from '@pressay/contracts';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { GET_ME_ENDPOINT } from '@pressay/contracts';

import {
  assertOutboundMessage,
  internalFailure,
  sendServiceResult,
  type ServiceResult,
} from '../../../src/platform/http/service-result.js';

/**
 * Exception proof of strict output validation (the contract verification rules: projection consistency and set closure).
 *
 * The response schema is stripped for the client, and the client parsing no longer deals with fields that were not specified in the contract sent by the server.
 * This layer is guaranteed by the non-production verification of sendServiceResult. This is an intentional deviation from the contract for sending.
 * It’s asserted that it indeed prevents certain behaviors from occurring—otherwise, this layer would degenerate into a state of static inactivity, and no tests would be able to detect its absence at all.
 */
describe('出站严格校验', () => {
  function appWithBody(body: unknown) {
    const instance = Fastify();
    instance.get(GET_ME_ENDPOINT.path, async (_request, reply) =>
      sendServiceResult(reply, { ok: true, body }),
    );
    return instance;
  }

  const validBody = {
    user: {
      id: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
      email: 'a@b.co',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'en-US' },
    quota: {
      wordsUsedThisPeriod: 0,
      wordsLimitPerPeriod: null,
      periodEndsAt: '2026-01-08T00:00:00.000Z',
      noticeLevel: 'none',
    },
    stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
    entitlement: { source: 'free' },
  };

  it('契约内的响应体放行', async () => {
    const instance = appWithBody(validBody);
    const response = await instance.inject({ method: 'GET', url: GET_ME_ENDPOINT.path });

    expect(response.statusCode).toBe(200);
    await instance.close();
  });

  it('顶层越出契约的字段被拦截', async () => {
    const instance = appWithBody({ ...validBody, internalLeak: 'secret' });
    const response = await instance.inject({ method: 'GET', url: GET_ME_ENDPOINT.path });

    expect(response.statusCode).toBe(500);
    await instance.close();
  });

  it('嵌套层越出契约的字段同样被拦截', async () => {
    const instance = appWithBody({
      ...validBody,
      user: { ...validBody.user, passwordHash: 'leak' },
    });
    const response = await instance.inject({ method: 'GET', url: GET_ME_ENDPOINT.path });

    expect(response.statusCode).toBe(500);
    await instance.close();
  });

  it('WebSocket 合法下行放行，顶层和嵌套未知字段都会被拦截', () => {
    expect(() =>
      assertOutboundMessage(SPEECH_FLOW_SERVER_MESSAGE_SCHEMA, { type: 'ready' }, 'ws ready'),
    ).not.toThrow();
    expect(() =>
      assertOutboundMessage(
        SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
        {
          type: 'draft_snapshot',
          revision: 1,
          formattedText: 'text',
          acceptedRawChars: 4,
          quality: 'formatted',
          internal: { passwordHash: 'secret' },
        },
        'ws draft_snapshot',
      ),
    ).toThrow(/下行消息越出契约/u);
  });

  it('错误响应也不能夹带诊断字段', async () => {
    const instance = Fastify();
    // The unified uncaught exception exit of createApp is isomorphic: programmer errors must not allow Fastify default error bodies to overflow.
    instance.setErrorHandler((_error, _request, reply) =>
      sendServiceResult(reply, internalFailure()),
    );
    instance.get('/failure', async (_request, reply) =>
      sendServiceResult(reply, {
        ok: false,
        status: 500,
        body: { code: 'internal_error', message: '失败', internalLeak: 'secret' },
      } as unknown as ServiceResult<never>),
    );
    const response = await instance.inject({ method: 'GET', url: '/failure' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ code: 'internal_error', message: '服务暂时不可用' });
    expect(response.body).not.toContain('secret');
    await instance.close();
  });
});
