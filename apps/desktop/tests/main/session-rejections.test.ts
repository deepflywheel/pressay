import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EMAIL_OTP_PURPOSE_HEADER } from '@pressay/contracts';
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
  authStore.invalidateSession(token);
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
  authStore.invalidateSession(token);
  restore();
  expect(await result).toMatchObject({ status: 401 });
  expect(authStore.isSignedIn).toBe(true);
  expect(existsSync(authFile())).toBe(true);
});

it.each(['login', 'delete_account'] as const)(
  '%s 仅在首次发码和重发时用请求头区分邮件用途，验证仍使用最新挑战',
  async (purpose) => {
    const email = 'dev@df.test';
    if (purpose === 'login') authStore.invalidateSession(token);
    else {
      const { accountStore } = await import('../../src/main/account/account-store.js');
      accountStore.seedIdentity({ id: userId, email, createdAt: new Date().toISOString() });
    }
    fetchMock.mockClear();
    for (const challengeToken of ['initial', 'resent']) {
      fetchMock.mockResolvedValueOnce(Response.json({ challengeToken, resendAfterSeconds: 60 }));
      const result =
        purpose === 'login'
          ? await authStore.requestLoginCode(email, 'zh-CN')
          : await authStore.requestDeletionCode('zh-CN');
      expect(result.ok).toBe(true);
      const [url, init] = fetchMock.mock.lastCall as [string, RequestInit];
      expect(url).toMatch(/\/v1\/auth\/email-otp\/challenges$/u);
      expect(new Headers(init.headers).get(EMAIL_OTP_PURPOSE_HEADER)).toBe(purpose);
      expect(new Headers(init.headers).has('authorization')).toBe(false);
      expect(JSON.parse(String(init.body))).toEqual({ email, locale: 'zh-CN' });
    }
    if (purpose === 'login') {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }));
      await authStore.verifyLoginCode('123456');
    } else {
      fetchMock.mockResolvedValueOnce(Response.json({ kind: 'verified', proof: 'p'.repeat(43) }));
      await expect(
        authStore.deletionAuth('email_otp', '123456', 'zh-CN', 'pressay', vi.fn()),
      ).resolves.toMatchObject({ kind: 'verified' });
      expect(authStore.isSignedIn).toBe(true);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [, verification] = fetchMock.mock.lastCall as [string, RequestInit];
    expect(new Headers(verification.headers).has(EMAIL_OTP_PURPOSE_HEADER)).toBe(false);
    expect(JSON.parse(String(verification.body))).toMatchObject({
      challengeToken: 'resent',
      emailOtpCode: '123456',
    });
  },
);

it('公开发码接口的 401 和预热的 503 均保留会话', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await apiClient.requestEmailCode('dev@df.test', 'zh-CN', 'login');
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await apiClient.prepareVoiceGrant(token);
  expect(authStore.isSignedIn).toBe(true);
});

function deletedResponse(status = 401, marker = '1') {
  return Response.json(
    { code: 'unauthorized', message: 'expired' },
    {
      status,
      headers: { 'X-Pressay-Account-Deleted': marker },
    },
  );
}

it.each(['刷新账户', '重试注销'])(
  '注销提交后回执丢失，%s 收到同一会话的注销确认才清理本地数据',
  async (action) => {
    const { accountStore } = await import('../../src/main/account/account-store.js');
    accountStore.seedIdentity({
      id: userId,
      email: 'dev@df.test',
      createdAt: new Date().toISOString(),
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({ challengeToken: 'challenge', resendAfterSeconds: 60 }),
    );
    expect(await authStore.requestDeletionCode('zh-CN')).toMatchObject({ ok: true });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await authStore.deleteAccount('123456')).toMatchObject({ ok: false });
    expect(existsSync(ownerDirectory())).toBe(true);
    expect(authStore.isSignedIn).toBe(true);
    fetchMock.mockResolvedValueOnce(deletedResponse());
    if (action === '刷新账户') await authStore.syncUser();
    else expect(await authStore.deleteAccount('123456')).toEqual({ ok: true });
    expect(authStore.signOutReason).toBe('deleted');
    expect(existsSync(authFile())).toBe(false);
    expect(existsSync(ownerDirectory())).toBe(false);
  },
);

it('旧请求的注销标记不得清除已重登账户或本地文件', async () => {
  fetchMock.mockResolvedValueOnce(deletedResponse());
  const pending = apiClient.me(token);
  authStore.invalidateSession(token);
  restore();
  expect(await pending).not.toHaveProperty('accountDeleted');
  expect(authStore.isSignedIn).toBe(true);
  expect(existsSync(ownerDirectory())).toBe(true);
});

it('公开接口、非 401 与非约定值的注销标记均不能删除账号目录', async () => {
  fetchMock.mockResolvedValueOnce(deletedResponse());
  await apiClient.requestEmailCode('dev@df.test', 'zh-CN', 'login');
  fetchMock.mockResolvedValueOnce(deletedResponse(503));
  await apiClient.prepareVoiceGrant(token);
  fetchMock.mockResolvedValueOnce(deletedResponse(401, '0'));
  await authStore.syncUser();
  expect(authStore.signOutReason).toBe('invalidated');
  expect(existsSync(ownerDirectory())).toBe(true);
});

it('账户刷新收到带注销响应头和 unauthorized 正文的 503 仍保留会话和账号数据', async () => {
  fetchMock.mockResolvedValueOnce(deletedResponse(503));
  await authStore.syncUser();
  expect(authStore.isSignedIn).toBe(true);
  expect(existsSync(authFile())).toBe(true);
  expect(existsSync(ownerDirectory())).toBe(true);
});

it('账户刷新收到与正文不符的 401 仍要求重新登录，不删除数据', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ code: 'upstream_unavailable' }, { status: 401 }));
  expect(await apiClient.me(token)).toMatchObject({ code: 'unauthorized', action: 'reauth' });
  expect(authStore.signOutReason).toBe('invalidated');
  expect(existsSync(ownerDirectory())).toBe(true);
});

it('预热收到注销确认但文件占用时先记录待清理标记，重启后补删', async () => {
  const { localData } = await import('../../src/main/storage/local-data.js');
  const blocked = vi.spyOn(localData, 'deleteOwner').mockImplementationOnce(() => {
    throw new Error('busy');
  });
  fetchMock.mockResolvedValueOnce(deletedResponse());
  await apiClient.prepareVoiceGrant(token);
  blocked.mockRestore();
  expect(authStore.signOutReason).toBe('deleted');
  expect(authStore.localCleanupStatus).toBe('pending');
  const journal = path.join(directory, 'account-deletions', userId);
  expect(existsSync(journal)).toBe(true);
  authStore.restore();
  expect(existsSync(ownerDirectory())).toBe(false);
  expect(existsSync(journal)).toBe(false);
});
