import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({
  os: 'harmony',
  httpRequest: vi.fn(),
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
        getConstants: () => ({ clientKind: 'pressay-harmony', clientVersion: '1.4.0' }),
        httpRequest: runtime.httpRequest,
        // HarmonyOS takes part in version governance through the same native policy bridge as Android.
        readClientPolicy: () => JSON.stringify({ blocked: false, policy: null, dismissedAt: null }),
        checkClientPolicy: async () => null,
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
  runtime.httpRequest.mockReset();
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const preferences = { ...DEFAULT_MY_PREFERENCES, onboardingCompleted: true };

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
