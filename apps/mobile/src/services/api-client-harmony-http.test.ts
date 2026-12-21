import {
  CLIENT_DOWNLOAD_URLS,
  DEFAULT_MY_PREFERENCES,
  EMAIL_OTP_PURPOSE_HEADER,
} from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({
  os: 'harmony',
  kind: 'pressay-harmony' as string | undefined,
  httpRequest: vi.fn(),
  checkClientPolicy: vi.fn(),
}));
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return runtime.os;
    },
  },
  NativeModules: {
    get PressayMobileRuntime() {
      return {
        getConstants: () => ({ clientKind: runtime.kind, clientVersion: '1.4.0' }),
        httpRequest: runtime.httpRequest,
        // HarmonyOS takes part in version governance through the same native policy bridge as Android.
        readClientPolicy: () => JSON.stringify({ blocked: false, policy: null, dismissedAt: null }),
        checkClientPolicy: runtime.checkClientPolicy,
        dismissClientPolicy: () =>
          JSON.stringify({ blocked: false, policy: null, dismissedAt: null }),
      };
    },
  },
  NativeEventEmitter: class {},
  TurboModuleRegistry: { get: () => null },
}));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('__DEV__', false);
  vi.stubGlobal('fetch', fetchMock);
  runtime.os = 'harmony';
  runtime.kind = 'pressay-harmony';
  runtime.httpRequest.mockReset();
  runtime.checkClientPolicy.mockReset();
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const preferences = { ...DEFAULT_MY_PREFERENCES, onboardingCompleted: true };

const clients = [
  ['ios', 'pressay-ios'],
  ['android', 'pressay-android-play'],
  ['android', 'pressay-android-direct'],
  ['harmony', 'pressay-harmony'],
] as const;

it.each(clients)(
  '%s 的 %s 登录和删号发码仅用请求头区分邮件用途，复验不携带用途',
  async (os, kind) => {
    runtime.os = os;
    runtime.kind = os === 'ios' ? undefined : kind;
    const { requestEmailOtp, deletionAuth } = await import('./api-client');
    const email = 'user@example.com';
    const locale = 'zh-TW';
    const challenge = { challengeToken: 'example-challenge', resendAfterSeconds: 60 };
    for (const purpose of ['login', 'delete_account'] as const) {
      fetchMock.mockResolvedValueOnce(Response.json(challenge));
      await expect(requestEmailOtp(email, locale, purpose)).resolves.toEqual(challenge);
      const [url, options] = fetchMock.mock.calls.at(-1)!;
      const headers = new Headers(options.headers);
      expect(new URL(url).pathname).toBe('/api/v1/auth/email-otp/challenges');
      expect(options.method).toBe('POST');
      expect(headers.get(EMAIL_OTP_PURPOSE_HEADER)).toBe(purpose);
      expect(headers.get('authorization')).toBeNull();
      expect(JSON.parse(options.body)).toEqual({ email, locale });
    }
    const body = {
      action: 'email',
      challengeToken: challenge.challengeToken,
      emailOtpCode: '123456',
    } as const;
    fetchMock.mockResolvedValueOnce(Response.json({ kind: 'verified', proof: 'p'.repeat(43) }));
    await deletionAuth('session', body);
    const [, options] = fetchMock.mock.calls.at(-1)!;
    expect(new Headers(options.headers).has(EMAIL_OTP_PURPOSE_HEADER)).toBe(false);
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer session');
    expect(JSON.parse(options.body)).toEqual(body);
    expect(runtime.httpRequest).not.toHaveBeenCalled();
  },
);

it.each(clients)('主应用 %s 的策略请求头和备用更新入口沿用各自的 %s 分组', async (os, kind) => {
  runtime.os = os;
  runtime.kind = os === 'ios' ? undefined : kind;
  const { CLIENT_EVENT_ORIGIN, getClientPolicy, mobileDownloadUrl, mobilePolicy } =
    await import('./api-client');
  const policy = {
    status: 'deprecated',
    minimumVersion: '1.0.0',
    recommendedVersion: '2.0.0',
    downloadUrl: CLIENT_DOWNLOAD_URLS[kind],
  };

  fetchMock.mockResolvedValueOnce(Response.json(policy));
  await expect(getClientPolicy()).resolves.toEqual(policy);
  const [url, options] = fetchMock.mock.calls[0]!;
  expect(new URL(url).pathname).toBe('/api/client-policy');
  expect(options.method).toBe('GET');
  expect(new Headers(options.headers).get('X-DF-Client')).toBe(kind + '/1.4.0');
  if (os !== 'ios') {
    runtime.checkClientPolicy.mockResolvedValueOnce(JSON.stringify(policy));
    await expect(mobilePolicy.check('manual')).resolves.toEqual(policy);
    expect(runtime.checkClientPolicy).toHaveBeenCalledExactlyOnceWith('manual');
    expect(fetchMock).toHaveBeenCalledOnce();
  }
  expect(mobileDownloadUrl).toBe(CLIENT_DOWNLOAD_URLS[kind]);
  expect(CLIENT_EVENT_ORIGIN.platform).toBe(os === 'ios' ? 'ios' : 'android');
});

describe('HarmonyOS PATCH 走原生远场通信', () => {
  it('PATCH 交给原生 httpRequest，带上请求头与 JSON 请求体，并按响应解析', async () => {
    runtime.httpRequest.mockResolvedValue({
      status: 200,
      headers: JSON.stringify({ 'content-type': 'application/json' }),
      body: JSON.stringify(preferences),
    });
    const { updatePreferences } = await import('./api-client');

    await expect(updatePreferences('token-1', { onboardingCompleted: true })).resolves.toEqual(
      preferences,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(runtime.httpRequest).toHaveBeenCalledTimes(1);
    const [method, url, headersJson, body, timeoutMs] = runtime.httpRequest.mock.calls[0]!;
    expect(method).toBe('PATCH');
    expect(url).toBe('https://api.pressay.ai/api/v1/me/preferences');
    expect(JSON.parse(headersJson as string)).toMatchObject({ authorization: 'Bearer token-1' });
    expect(JSON.parse(body as string)).toEqual({ onboardingCompleted: true });
    expect(timeoutMs).toBeGreaterThan(0);
  });

  it('原生返回非 2xx 时与 fetch 一样抛出 ApiError', async () => {
    runtime.httpRequest.mockResolvedValue({
      status: 401,
      headers: JSON.stringify({ 'content-type': 'application/json' }),
      body: JSON.stringify({ error: { code: 'unauthorized', message: 'no' } }),
    });
    const { updatePreferences } = await import('./api-client');
    const { ApiError } = await import('./api-error');

    await expect(
      updatePreferences('token-1', { onboardingCompleted: true }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('原生传输失败时按无响应处理', async () => {
    runtime.httpRequest.mockRejectedValue(new Error('connect refused'));
    const { updatePreferences } = await import('./api-client');
    const { NoResponseError } = await import('./api-error');

    await expect(
      updatePreferences('token-1', { onboardingCompleted: true }),
    ).rejects.toBeInstanceOf(NoResponseError);
  });

  it('其他平台的 PATCH 仍走 fetch', async () => {
    runtime.os = 'ios';
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(preferences), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const { updatePreferences } = await import('./api-client');

    await updatePreferences('token-1', { onboardingCompleted: true });

    expect(runtime.httpRequest).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'PATCH' });
  });
});
