import { describe, expect, it } from 'vitest';

import { REQUEST_BODY_LIMIT, type EndpointMeta } from './endpoint.js';
import { ContractRequestError, externalApiPath, toRequestInit } from './request-init.js';
import {
  GET_BILLING_ACCOUNT_ENDPOINT,
  CREATE_BILLING_ORDER_ENDPOINT,
} from '../http/v1/billing.contract.js';

const bodyless: EndpointMeta = {
  key: 'probe.bodyless',
  method: 'DELETE',
  path: '/v1/probe/current',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '',
};

const bodied: EndpointMeta = {
  key: 'probe.bodied',
  method: 'PUT',
  path: '/v1/probe/:userId/thing',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '',
};

const cookie: EndpointMeta = {
  ...bodyless,
  key: 'probe.cookie',
  method: 'GET',
  auth: 'website-session',
};
const open: EndpointMeta = {
  ...bodied,
  key: 'probe.public',
  method: 'POST',
  path: '/v1/probe',
  auth: 'public',
};

describe('toRequestInit', () => {
  it.each([GET_BILLING_ACCOUNT_ENDPOINT, CREATE_BILLING_ORDER_ENDPOINT])(
    'Billing $method 请求按 token 选择 Bearer 或同源 Cookie',
    (endpoint) => {
      const body = endpoint.maxBodyBytes === REQUEST_BODY_LIMIT.none ? {} : { body: {} };
      const bearer = toRequestInit(endpoint, { ...body, token: 'session-token' });

      expect(bearer.headers.authorization).toBe('Bearer session-token');
      expect(bearer.credentials).toBeUndefined();
      const website = toRequestInit(endpoint, body);

      expect(website.headers.authorization).toBeUndefined();
      expect(website.credentials).toBe('same-origin');
    },
  );

  it('Provider 签名回调不得被客户端 JSON 构造器当作匿名请求发送', () => {
    expect(() => toRequestInit({ ...open, auth: 'stripe-signature' }, { body: {} })).toThrow(
      ContractRequestError,
    );
  });

  it('无请求体的端点不带 Content-Type，也不得携带 body', () => {
    const init = toRequestInit(bodyless, { token: 't' });

    expect(init).toEqual({
      method: 'DELETE',
      path: '/v1/probe/current',
      headers: { authorization: 'Bearer t' },
    });
    expect('content-type' in init.headers).toBe(false);
    expect('body' in init).toBe(false);
    expect(() => toRequestInit(bodyless, { token: 't', body: {} })).toThrow(ContractRequestError);
  });

  it('有请求体的端点必须给 body，并序列化为 JSON、带 Content-Type', () => {
    const init = toRequestInit(bodied, { token: 't', body: { a: 1 }, params: { userId: 'u 1' } });

    expect(init.path).toBe('/v1/probe/u%201/thing');
    expect(init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer t' });
    expect(init.body).toBe('{"a":1}');
    expect(() => toRequestInit(bodied, { token: 't', params: { userId: 'u' } })).toThrow(
      /必须携带 body/u,
    );
  });

  it('路径参数必须恰好覆盖路径里的全部参数', () => {
    expect(() => toRequestInit(bodied, { token: 't', body: {} })).toThrow(/:userId 缺失/u);
    expect(() =>
      toRequestInit(bodied, { token: 't', body: {}, params: { userId: 'u', extra: 'x' } }),
    ).toThrow(/:extra/u);
  });

  it('认证形态决定凭据载体：bearer 必填 token，Cookie 形态带同源凭据且不接受 token，public 不接受 token', () => {
    expect(() => toRequestInit(bodyless, {})).toThrow(/token/u);
    expect(toRequestInit(cookie, {})).toEqual({
      method: 'GET',
      path: '/v1/probe/current',
      headers: {},
      credentials: 'same-origin',
    });
    expect(() => toRequestInit(cookie, { token: 't' })).toThrow(ContractRequestError);
    expect(toRequestInit(open, { body: { email: 'a' } }).headers).toEqual({
      'content-type': 'application/json',
    });
    expect(() => toRequestInit(open, { body: {}, token: 't' })).toThrow(ContractRequestError);
  });

  it('额外请求头归一为小写，且不得覆盖契约拥有的头', () => {
    const init = toRequestInit(bodyless, {
      token: 't',
      headers: { Accept: 'text/event-stream', traceparent: '00-a-b-01' },
    });

    expect(init.headers).toEqual({
      accept: 'text/event-stream',
      traceparent: '00-a-b-01',
      authorization: 'Bearer t',
    });
    expect(() =>
      toRequestInit(bodyless, { token: 't', headers: { 'Content-Type': 'text/plain' } }),
    ).toThrow(/不得手写/u);
    expect(() => toRequestInit(bodyless, { token: 't', headers: { Authorization: 'x' } })).toThrow(
      /不得手写/u,
    );
  });

  it('externalApiPath 只给 /v1 业务路径补 /api 前缀', () => {
    expect(externalApiPath('/v1/me')).toBe('/api/v1/me');
    expect(externalApiPath('/readyz')).toBe('/readyz');
  });
});

describe('查询参数', () => {
  it('query 编码进路径，undefined 的键不出现', async () => {
    const { LIST_DICTIONARY_ENTRIES_ENDPOINT } = await import('../http/v1/dictionary.contract.js');
    const init = toRequestInit(LIST_DICTIONARY_ENTRIES_ENDPOINT, {
      token: 't',
      query: { sinceRevision: 42, skip: undefined },
    });

    expect(init.path).toBe('/v1/dictionary/entries?sinceRevision=42');
    expect(toRequestInit(LIST_DICTIONARY_ENTRIES_ENDPOINT, { token: 't', query: {} }).path).toBe(
      '/v1/dictionary/entries',
    );
  });
});
