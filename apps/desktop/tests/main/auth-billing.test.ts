import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { afterEach, expect, it, vi } from 'vitest';

let userDataDir: string;
vi.mock('electron', () => ({
  app: { getPath: () => userDataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
  },
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: vi.fn(), log: vi.fn() },
}));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ apiBaseUrl: 'https://pressay.invalid', allowsApiOverride: false }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(userDataDir, { recursive: true, force: true });
});

it('[pressay-rf-2026-11-02-3] 浏览器登录后通过 me 刷新权益并保留会话，真实 401 才退出', async () => {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-auth-billing-'));
  vi.resetModules();
  const { authStore } = await import('../../src/main/account/auth-store.js');
  const user = {
    id: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
    email: 'billing@example.com',
    createdAt: new Date().toISOString(),
  };
  const session = {
    accessToken: 'a'.repeat(48),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };
  let revoked = false;
  let pro = false;
  const endpoints: string[] = [];
  // Use a real API client and request builder; the proxy only authenticates with the credentials received at the HTTP boundary.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const endpoint = new URL(url).pathname;
      endpoints.push(endpoint);
      if (endpoint === '/api/v1/auth/sessions') return Response.json({ user, session });
      if (
        revoked ||
        new Headers(init.headers).get('authorization') !== `Bearer ${session.accessToken}`
      ) {
        return Response.json({ code: 'unauthorized', message: 'Unauthorized' }, { status: 401 });
      }
      if (endpoint === '/api/v1/me')
        return Response.json({
          user,
          preferences: { ...DEFAULT_MY_PREFERENCES, onboardingCompleted: true },
          quota: {
            wordsUsedThisPeriod: 0,
            wordsLimitPerPeriod: 1000,
            periodEndsAt: session.expiresAt,
            noticeLevel: 'none',
          },
          stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
          entitlement: { source: pro ? 'pro' : 'free' },
        });
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    }),
  );
  let browserUrl = '';
  await authStore.startBrowserLogin(
    'en-US',
    'https://pressay.invalid',
    'pressay-dev',
    async (url) => {
      browserUrl = url;
    },
  );
  const flow = new URLSearchParams(new URL(browserUrl).hash.slice(1)).get('flow');

  expect(
    await authStore.receiveBrowserLogin(
      `pressay-dev://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`,
    ),
  ).toBe(true);
  expect(authStore.snapshot().preferences?.onboardingCompleted).toBe(true);

  expect(authStore.snapshot().entitlement?.source).toBe('free');
  pro = true;
  await authStore.syncUser();

  expect(endpoints).not.toContain('/api/v1/billing/account');
  expect(authStore.snapshot()).toMatchObject({
    signedIn: true,
    user,
    entitlement: { source: 'pro' },
  });
  expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(true);

  revoked = true;
  await authStore.syncUser();

  expect(authStore.isSignedIn).toBe(false);
  expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
});
