import { mkdtempSync, rmSync } from 'node:fs';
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

/**
 * Feedback Capability Switch: Disclosure is not sent to the server or the sending is disabled when not yet launched.
 * The client does not display the entry. The ability is only updated successfully with `GET /v1/me`, arrives at the Hub with the account snapshot, and is cleared when the account is logged out.
 */
it('GET /v1/me 的 feedbackCapabilities 随账户快照到达 Hub：缺席为 null，下发后原样透传，登出清空', async () => {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-feedback-capabilities-'));
  vi.resetModules();
  const { authStore } = await import('../../src/main/account/auth-store.js');
  const user = {
    id: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
    email: 'feedback@example.com',
    createdAt: new Date().toISOString(),
  };
  const session = {
    accessToken: 'a'.repeat(48),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };
  let capabilities: { enabled: boolean; audio: boolean; maxAudioBytes: number } | undefined;
  // Using a real API client with contract parsing; proxying only at the HTTP boundary.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const endpoint = new URL(url).pathname;
      if (endpoint === '/api/v1/auth/sessions') return Response.json({ user, session });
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
          entitlement: { source: 'free' },
          ...(capabilities ? { feedbackCapabilities: capabilities } : {}),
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

  // The old server does not send this field: Unknown ability, no entrance displayed on the Hub.
  expect(authStore.snapshot().feedbackCapabilities).toBeNull();
  expect(authStore.feedbackCapabilities).toBeNull();

  capabilities = { enabled: true, audio: false, maxAudioBytes: 17_280_044 };
  const changed = vi.fn();
  authStore.on('changed', changed);
  await authStore.syncUser();

  expect(authStore.snapshot().feedbackCapabilities).toEqual(capabilities);
  expect(changed.mock.calls.at(-1)![0]).toMatchObject({ feedbackCapabilities: capabilities });

  // After the server reclaims it, the next synchronization will disappear, and the previous capability will not be retained.
  capabilities = undefined;
  await authStore.syncUser();

  expect(authStore.snapshot().feedbackCapabilities).toBeNull();

  capabilities = { enabled: true, audio: true, maxAudioBytes: 17_280_044 };
  await authStore.syncUser();

  expect(authStore.feedbackCapabilities).toEqual(capabilities);
  authStore.invalidateSession(session.accessToken);

  expect(authStore.isSignedIn).toBe(false);
  expect(authStore.snapshot().feedbackCapabilities).toBeNull();
  expect(authStore.feedbackCapabilities).toBeNull();
});
