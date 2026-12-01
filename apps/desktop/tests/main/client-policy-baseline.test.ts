import { expect, it, vi } from 'vitest';

vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: vi.fn(), log: vi.fn() },
}));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ apiBaseUrl: 'https://pressay.invalid', allowsApiOverride: false }),
}));
vi.mock('../../src/main/app-version.js', () => ({ APP_VERSION: '1.3.1' }));

const { createApiClient } = await import('../../src/main/api/api-client.js');
const statuses = ['supported', 'deprecated', 'unsupported'] as const;

it('正式版调用器拒绝缺失 downloadUrl 的响应', async () => {
  const body = { status: 'supported', minimumVersion: '1.0.0', recommendedVersion: '1.2.0' };
  const fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  const client = createApiClient({ fetch, timeoutSignal: AbortSignal.timeout });

  expect(await client.getClientPolicy()).toMatchObject({ ok: false, action: 'report_defect' });
});

it.each([
  { scenario: '无扩展字段', extended: false },
  { scenario: '含未知扩展字段', extended: true },
])('正式版调用器解析三态且忽略未知字段（$scenario）', async ({ extended }) => {
  for (const status of statuses) {
    const policy = {
      status,
      minimumVersion: '1.0.0',
      recommendedVersion: '1.2.0',
      downloadUrl: 'https://pressay.ai/en/download/',
    };
    const body = extended ? { ...policy, futureOptionalField: { enabled: true } } : policy;
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const client = createApiClient({ fetch, timeoutSignal: AbortSignal.timeout });
    expect(await client.getClientPolicy()).toEqual({ ok: true, data: policy });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://pressay.invalid/api/client-policy');
    expect(init.method).toBe('GET');
    const headers = new Headers(init.headers);
    expect(headers.get('x-df-client')).toBe(
      `${process.platform === 'win32' ? 'pressay-windows' : 'pressay-macos'}/1.3.1`,
    );
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('content-type')).toBe(false);
    expect(init.body).toBeUndefined();
  }
});
