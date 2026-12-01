import { describe, expect, it, vi } from 'vitest';

import { getSpeechFromEnv } from '../src/env.js';

const RELAY_ENV = {
  DF_SPEECH_PROVIDER: 'soniox',
  DF_SPEECH_TRANSPORT: 'product-relay',
  DF_SPEECH_MODEL: 'stt-rt-v5',
  DF_SPEECH_PROVIDER_API_KEY: 'sample-product-long-lived-provider-key',
};

const GRANT_ENV = {
  DF_SPEECH_PROVIDER: 'soniox',
  DF_SPEECH_TRANSPORT: 'direct-grant',
  DF_SPEECH_MAX_SESSION_SECONDS: '7200',
  DF_SPEECH_PROVIDER_API_KEY: 'other-product-long-lived-provider-key',
};

const BAILIAN_GRANT_ENV = {
  ...GRANT_ENV,
  DF_SPEECH_PROVIDER: 'bailian',
  DF_SPEECH_MODEL: 'qwen-audio-3.0-asr-flash-streaming',
  DF_SPEECH_REGION: 'cn',
  DF_SPEECH_GRANT_TTL_SECONDS: '120',
};

describe('getSpeechFromEnv', () => {
  it('缺 DF_SPEECH_PROVIDER / DF_SPEECH_TRANSPORT / 凭据时 fail-fast', () => {
    expect(() => getSpeechFromEnv({ env: {} })).toThrow(
      expect.objectContaining({ code: 'invalid_config' }),
    );
    expect(() => getSpeechFromEnv({ env: { DF_SPEECH_PROVIDER: 'soniox' } })).toThrow(
      expect.objectContaining({ code: 'invalid_config' }),
    );
    expect(() =>
      getSpeechFromEnv({
        env: {
          DF_SPEECH_PROVIDER: 'soniox',
          DF_SPEECH_TRANSPORT: 'product-relay',
          DF_SPEECH_MODEL: 'stt-rt-v5',
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });

  it('provider / transport 非法值 fail-fast', () => {
    expect(() =>
      getSpeechFromEnv({
        env: { ...RELAY_ENV, DF_SPEECH_PROVIDER: 'whisper' },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    expect(() =>
      getSpeechFromEnv({
        env: { ...RELAY_ENV, DF_SPEECH_TRANSPORT: 'shared-relay' },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });

  it('product-relay 缺 DF_SPEECH_MODEL 时 fail-fast', () => {
    const { DF_SPEECH_MODEL: _omitted, ...rest } = RELAY_ENV;
    expect(() => getSpeechFromEnv({ env: rest })).toThrow(
      expect.objectContaining({ code: 'invalid_config' }),
    );
  });

  it('direct-grant 缺 DF_SPEECH_MAX_SESSION_SECONDS 时 fail-fast，三家供应商均可组装', () => {
    const { DF_SPEECH_MAX_SESSION_SECONDS: _omitted, ...rest } = GRANT_ENV;
    expect(() => getSpeechFromEnv({ env: rest })).toThrow(
      expect.objectContaining({ code: 'invalid_config' }),
    );
    expect(() => getSpeechFromEnv({ env: BAILIAN_GRANT_ENV })).not.toThrow();
  });

  it('生产环境 URL 覆盖必须属于声明的供应商', () => {
    expect(() =>
      getSpeechFromEnv({
        env: {
          ...RELAY_ENV,
          DF_SPEECH_WEBSOCKET_URL: 'wss://evil.example.com/stream',
          NODE_ENV: 'production',
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    expect(() =>
      getSpeechFromEnv({
        env: {
          ...RELAY_ENV,
          DF_SPEECH_WEBSOCKET_URL: 'wss://stt-rt.soniox.com/transcribe-websocket',
          NODE_ENV: 'production',
        },
      }),
    ).not.toThrow();
    expect(() =>
      getSpeechFromEnv({
        env: {
          ...RELAY_ENV,
          DF_SPEECH_WEBSOCKET_URL: 'https://stt-rt.soniox.com/transcribe-websocket',
          NODE_ENV: 'production',
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });

  it('product-relay 配置拒绝签发客户端 grant；direct-grant 配置拒绝后端开流', async () => {
    const relay = getSpeechFromEnv({ env: RELAY_ENV });
    await expect(
      relay.issueClientGrant({
        clientReference: 'hash:stream-0',
        maxSessionSeconds: 1_200,
      }),
    ).rejects.toMatchObject({ code: 'grant_unsupported' });

    const grant = getSpeechFromEnv({ env: GRANT_ENV });
    expect(() => grant.openStream({ sampleRateHz: 16_000, handlers: {} })).toThrow(
      expect.objectContaining({ code: 'invalid_config' }),
    );
  });
});

describe('issueClientGrant（Soniox 临时凭据）', () => {
  it('签发单次限时凭据并回传标准 grant', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            api_key: 'temporary-key-abcdef',
            expires_at: '2099-07-25T12:00:00.000Z',
          }),
          { status: 201 },
        ),
    );
    const runtime = getSpeechFromEnv({ env: GRANT_ENV });
    const grant = await runtime.issueClientGrant({
      clientReference: 'actor-hash:stream-1',
      maxSessionSeconds: 7_200,
      fetch: fetchMock,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.soniox.com/v1/auth/temporary-api-key',
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body).toMatchObject({
      usage_type: 'transcribe_websocket',
      expires_in_seconds: 120,
      client_reference_id: 'actor-hash:stream-1',
      single_use: true,
      max_session_duration_seconds: 7_200,
    });
    expect(grant).toEqual({
      version: 1,
      provider: 'soniox',
      model: 'stt-rt-v4',
      region: 'us',
      credentialSecret: 'temporary-key-abcdef',
      websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
      expiresAt: '2099-07-25T12:00:00.000Z',
      maxSessionSeconds: 7_200,
    });
  });

  it('grant TTL 由 DF_SPEECH_GRANT_TTL_SECONDS 部署期固定', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            api_key: 'temporary-key-abcdef',
            expires_at: '2099-07-25T12:00:00.000Z',
          }),
          { status: 201 },
        ),
    );
    const runtime = getSpeechFromEnv({
      env: { ...GRANT_ENV, DF_SPEECH_GRANT_TTL_SECONDS: '60' },
    });
    await runtime.issueClientGrant({
      clientReference: 'hash:stream-0',
      maxSessionSeconds: 1_200,
      fetch: fetchMock,
    });
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body).toMatchObject({ expires_in_seconds: 60 });
  });

  it('grant 请求超出部署声明的 session 时长上限时拒绝', async () => {
    const fetchMock = vi.fn();
    const runtime = getSpeechFromEnv({ env: GRANT_ENV });
    await expect(
      runtime.issueClientGrant({
        clientReference: 'hash:stream-0',
        maxSessionSeconds: 7_201,
        fetch: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'invalid_config' });
    await expect(
      runtime.issueClientGrant({
        clientReference: '   ',
        maxSessionSeconds: 7_200,
        fetch: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'invalid_config' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [429, 'rate_limited', true],
    [401, 'unauthorized', false],
    [503, 'unavailable', true],
  ])('把 provider %d 映射为 %s', async (status, code, retryable) => {
    const runtime = getSpeechFromEnv({ env: GRANT_ENV });
    await expect(
      runtime.issueClientGrant({
        clientReference: 'hash:stream-0',
        maxSessionSeconds: 1_200,
        fetch: vi.fn(async () => new Response('{}', { status })),
      }),
    ).rejects.toMatchObject({ code, retryable });
  });

  it('请求超时映射为 connect_timeout，响应畸形映射为 unavailable', async () => {
    const runtime = getSpeechFromEnv({ env: GRANT_ENV });
    const timeoutError = new Error('timed out');
    timeoutError.name = 'TimeoutError';
    await expect(
      runtime.issueClientGrant({
        clientReference: 'hash:stream-0',
        maxSessionSeconds: 1_200,
        fetch: vi.fn(async () => {
          throw timeoutError;
        }),
      }),
    ).rejects.toMatchObject({ code: 'connect_timeout', retryable: true });
    await expect(
      runtime.issueClientGrant({
        clientReference: 'hash:stream-0',
        maxSessionSeconds: 1_200,
        fetch: vi.fn(async () => new Response('{"api_key":42}', { status: 200 })),
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('issueClientGrant（百炼短期 key）', () => {
  it('复用长期 key 换取短期 key 并绑定 Qwen Audio Streaming', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            token: 'st-bailian-temporary-key',
            expires_at: 1_800_000_000,
          }),
          { status: 200 },
        ),
    );
    const runtime = getSpeechFromEnv({ env: BAILIAN_GRANT_ENV });
    const grant = await runtime.issueClientGrant({
      clientReference: 'actor-hash:stream-3',
      maxSessionSeconds: 1_200,
      fetch: fetchMock,
    });
    const requestUrl = fetchMock.mock.calls[0]?.[0] as URL;
    expect(requestUrl.origin + requestUrl.pathname).toBe(
      'https://dashscope.aliyuncs.com/api/v1/tokens',
    );
    expect(requestUrl.searchParams.get('expire_in_seconds')).toBe('120');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Bearer other-product-long-lived-provider-key' },
    });
    expect(grant).toEqual({
      version: 1,
      provider: 'bailian',
      model: 'qwen-audio-3.0-asr-flash-streaming',
      region: 'cn',
      credentialSecret: 'st-bailian-temporary-key',
      websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      expiresAt: '2027-01-15T08:00:00.000Z',
      maxSessionSeconds: 1_200,
    });
  });
});

it('已移除 AWS 实时供应商不能再组装 runtime', () => {
  expect(() => getSpeechFromEnv({ env: { DF_SPEECH_PROVIDER: 'aws-transcribe' } })).toThrow();
});
