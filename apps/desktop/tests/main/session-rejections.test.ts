import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let directory: string;
vi.mock('electron', () => ({ app: { getPath: () => directory } }));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: vi.fn(), log: vi.fn() },
}));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ apiBaseUrl: 'https://pressay.invalid', allowsApiOverride: false }),
}));

const { authStore } = await import('../../src/main/account/auth-store.js');
const { apiClient, observeSessionRejections } = await import('../../src/main/api/api-client.js');
observeSessionRejections((token) => authStore.bindSessionRejection(token));
const fetchMock = vi.fn();
const userId = '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f';
const token = 'a'.repeat(48);
const authFile = () => path.join(directory, 'auth.json');
const ownerDirectory = () => path.join(directory, 'accounts', userId);
function restore() {
  const session = { accessToken: token, expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  writeFileSync(authFile(), JSON.stringify({ userId, session }));
  authStore.restore();
}
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'pressay-rejection-'));
  vi.stubGlobal('fetch', fetchMock);
  mkdirSync(ownerDirectory(), { recursive: true });
  restore();
});
afterEach(() => {
  authStore.invalidateSession();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

it.each([
  ['词典拉取', () => apiClient.listDictionaryEntries(token, 0)],
  ['注销验证', () => apiClient.deletionAuth(token, { action: 'options' })],
  ['语音预热', () => apiClient.prepareVoiceGrant(token)],
  [
    '事件上报',
    () =>
      apiClient.recordClientEvent(token, {
        eventId: userId,
        platform: 'macos',
        clientVersion: '1.7.0',
        name: 'app_active',
      }),
  ],
] as const)('%s 收到裸 401 时结束当前会话但保留账号数据', async (_, request) => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await request()).toMatchObject({ status: 401 });
  expect(authStore.isSignedIn).toBe(false);
  expect(existsSync(authFile())).toBe(false);
  expect(existsSync(ownerDirectory())).toBe(true);
});

it('旧词典拉取返回 401 前已重登，同账号也不清除新会话', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  const result = apiClient.listDictionaryEntries(token, 0);
  authStore.invalidateSession();
  restore();
  expect(await result).toMatchObject({ status: 401 });
  expect(authStore.isSignedIn).toBe(true);
  expect(existsSync(authFile())).toBe(true);
});

it('公开发码接口的 401 和预热的 503 均保留会话', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await apiClient.requestEmailCode('dev@df.test', 'zh-CN');
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await apiClient.prepareVoiceGrant(token);
  expect(authStore.isSignedIn).toBe(true);
});
