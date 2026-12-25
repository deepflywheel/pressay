import { persistedAuth } from '../support/auth-storage.js';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_MY_PREFERENCES, type MyPreferences } from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The website can be used to trigger the issuance of tickets, which will be utilized during login in the store.
 *
 * Three paths each need to demonstrate the following: the ticket is logged in and saved even without login; the same account only revokes new sessions without saving the data.
 * Another account does not switch silently—the session exists in memory first, and the decision to revoke or save who is made by the user.
 */

let userDataDir = '';

vi.mock('electron', async () => ({
  ...(await import('../support/auth-storage.js')).mockStorage,
  app: {
    getPath: () => userDataDir,
    getLocale: () => 'en-US',
    getPreferredSystemLanguages: () => ['en-US'],
  },
}));

vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: {
    signOut: vi.fn(),
    requestEmailCode: vi.fn(),
    signInWithEmail: vi.fn(),
    redeemHandoffTicket: vi.fn(),
    me: vi.fn(),
    updatePreferences: vi.fn(),
  },
}));

const TICKET = 'T'.repeat(43);
const OLD_SESSION = {
  accessToken: 'o'.repeat(48),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const NEW_SESSION = {
  accessToken: 'n'.repeat(48),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const OLD_USER = {
  id: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
  email: 'old@pressay.ai',
  createdAt: new Date(0).toISOString(),
};
const NEW_USER = {
  id: '0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d',
  email: 'new@pressay.ai',
  createdAt: new Date(0).toISOString(),
};
const PREFERENCES: MyPreferences = { ...DEFAULT_MY_PREFERENCES };

function authFile(): { session: unknown; userId: string } | null {
  const file = path.join(userDataDir, 'auth.json');
  return existsSync(file)
    ? (persistedAuth(readFileSync(file, 'utf8')) as { session: unknown; userId: string })
    : null;
}

async function loadStores() {
  vi.resetModules();
  const { authStore } = await import('../../src/main/account/auth-store.js');
  const { localData } = await import('../../src/main/storage/local-data.js');
  const { apiClient } = await import('../../src/main/api/api-client.js');
  const mocked = vi.mocked(apiClient);
  mocked.signOut.mockResolvedValue({ ok: true, data: null } as never);
  mocked.me.mockImplementation(
    async (token: string) =>
      ({
        ok: true,
        data: {
          user: token === NEW_SESSION.accessToken ? NEW_USER : OLD_USER,
          preferences: PREFERENCES,
          quota: {
            wordsUsedThisPeriod: 0,
            wordsLimitPerPeriod: null,
            periodEndsAt: new Date().toISOString(),
            noticeLevel: 'none',
          },
          stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
          entitlement: { source: 'pro' },
        },
      }) as never,
  );
  return { authStore, localData, apiClient: mocked };
}

/** First, use the old account to complete a login attempt, obtaining the starting point of "Another account is logged in". */
async function signedInAsOld() {
  const stores = await loadStores();
  stores.apiClient.redeemHandoffTicket.mockResolvedValueOnce({
    ok: true,
    data: { session: OLD_SESSION, user: OLD_USER },
  } as never);
  await expect(stores.authStore.receiveHandoff(TICKET)).resolves.toEqual({ kind: 'signed-in' });
  stores.apiClient.signOut.mockClear();
  return stores;
}

beforeEach(() => {
  vi.clearAllMocks();
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-handoff-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('官网唤起票据', () => {
  it('未登录：兑换即登录、落盘、绑定账户目录并刷新 /v1/me，快照不含 token', async () => {
    const { authStore, localData, apiClient } = await loadStores();
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: NEW_SESSION, user: NEW_USER },
    } as never);

    await expect(authStore.receiveHandoff(TICKET)).resolves.toEqual({ kind: 'signed-in' });

    expect(apiClient.redeemHandoffTicket).toHaveBeenCalledWith(TICKET);
    expect(authFile()).toEqual({ session: NEW_SESSION, userId: NEW_USER.id });
    expect(localData.directory).toBe(path.join(userDataDir, 'accounts', NEW_USER.id));
    expect(apiClient.me).toHaveBeenCalledWith(NEW_SESSION.accessToken);
    expect(authStore.snapshot().entitlement).toEqual({ source: 'pro' });
    expect(JSON.stringify(authStore.snapshot())).not.toContain(NEW_SESSION.accessToken);
    expect(apiClient.signOut).not.toHaveBeenCalled();
  });

  it('票据失效：登录态与落盘都不变', async () => {
    const { authStore, apiClient } = await signedInAsOld();
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: false,
      status: 400,
      code: 'invalid_request',
      action: 'report_defect',
      message: 'x',
    } as never);

    await expect(authStore.receiveHandoff(TICKET)).resolves.toEqual({ kind: 'invalid' });

    expect(authStore.isSignedIn).toBe(true);
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
    expect(apiClient.signOut).not.toHaveBeenCalled();
  });

  it('官网交接后首次读取账号返回 401 时，不能报告登录成功或恢复业务窗口', async () => {
    const { authStore, apiClient } = await loadStores();
    const data = { session: NEW_SESSION, user: NEW_USER };
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({ ok: true, data } as never);
    apiClient.me.mockResolvedValueOnce({ ok: false, status: 401, action: 'reauth' } as never);

    await expect(authStore.receiveHandoff(TICKET)).resolves.toEqual({ kind: 'invalid' });
    expect(authStore.isSignedIn).toBe(false);
    expect(authFile()).toBeNull();
  });

  it('切号清场后首次读取新账号返回 401 时拒绝进入新账号并清除失效凭据', async () => {
    const { authStore, apiClient } = await loadStores();
    apiClient.me.mockResolvedValueOnce({ ok: false, status: 401, action: 'reauth' } as never);
    await expect(authStore.adoptHandoff({ session: NEW_SESSION, user: NEW_USER })).resolves.toBe(
      false,
    );
    expect(authStore.isSignedIn).toBe(false);
    expect(authFile()).toBeNull();
  });

  it('同一账户：立即吊销新会话，只刷新 /v1/me，落盘不动', async () => {
    const { authStore, apiClient } = await signedInAsOld();
    const sameAccountSession = { ...NEW_SESSION, accessToken: 's'.repeat(48) };
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: sameAccountSession, user: OLD_USER },
    } as never);
    apiClient.me.mockClear();

    await expect(authStore.receiveHandoff(TICKET)).resolves.toEqual({ kind: 'same-account' });

    expect(apiClient.signOut).toHaveBeenCalledWith(sameAccountSession.accessToken);
    expect(apiClient.me).toHaveBeenCalledWith(OLD_SESSION.accessToken);
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
  });

  it('另一账户：先报告冲突、什么都不落盘；选继续用只吊销唤起会话', async () => {
    const { authStore, apiClient } = await signedInAsOld();
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: NEW_SESSION, user: NEW_USER },
    } as never);

    const outcome = await authStore.receiveHandoff(TICKET);
    expect(outcome).toEqual({
      kind: 'conflict',
      current: OLD_USER.email,
      incoming: NEW_USER.email,
      handoffId: expect.any(Number),
    });
    const { handoffId } = outcome as { handoffId: number };
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
    expect(apiClient.signOut).not.toHaveBeenCalled();

    await expect(authStore.resolveHandoff('keep', handoffId)).resolves.toBeNull();
    expect(apiClient.signOut).toHaveBeenCalledWith(NEW_SESSION.accessToken);
    expect(apiClient.signOut).not.toHaveBeenCalledWith(OLD_SESSION.accessToken);
    expect(authStore.isSignedIn).toBe(true);
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
    // The ruling can only be made once.
    await expect(authStore.resolveHandoff('switch', handoffId)).resolves.toBeNull();
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
  });

  it('另一账户选切换：旧会话走既有登出并解绑，清场后以唤起会话登录并绑定新目录', async () => {
    const { authStore, localData, apiClient } = await signedInAsOld();
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: NEW_SESSION, user: NEW_USER },
    } as never);
    const { handoffId } = (await authStore.receiveHandoff(TICKET)) as { handoffId: number };
    const changes: boolean[] = [];
    authStore.on('changed', (snapshot: { signedIn: boolean }) => changes.push(snapshot.signedIn));

    const pending = await authStore.resolveHandoff('switch', handoffId);

    expect(pending).toEqual({ session: NEW_SESSION, user: NEW_USER });
    expect(apiClient.signOut).toHaveBeenCalledWith(OLD_SESSION.accessToken);
    expect(authStore.isSignedIn).toBe(false);
    expect(authFile()).toBeNull();
    expect(changes).toEqual([false]);

    await expect(authStore.adoptHandoff(pending!)).resolves.toBe(true);
    expect(authStore.isSignedIn).toBe(true);
    expect(authFile()).toEqual({ session: NEW_SESSION, userId: NEW_USER.id });
    expect(localData.directory).toBe(path.join(userDataDir, 'accounts', NEW_USER.id));
    expect(authStore.snapshot().user).toEqual(NEW_USER);
    // Log out once without logging in, then save the session and broadcast the receipt to /v1/me once again after logging in; there is no second log-out in between.
    expect(changes[0]).toBe(false);
    expect(changes.slice(1)).toEqual([true, true]);
    expect(apiClient.signOut).not.toHaveBeenCalledWith(NEW_SESSION.accessToken);
  });

  it('清场期间有人先登录了：唤起会话作废而不是覆盖', async () => {
    const { authStore, apiClient } = await signedInAsOld();

    await expect(authStore.adoptHandoff({ session: NEW_SESSION, user: NEW_USER })).resolves.toBe(
      false,
    );
    expect(apiClient.signOut).toHaveBeenCalledWith(NEW_SESSION.accessToken);
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
  });

  it('确认框还开着时又来一枚票据：先吊销上一枚待裁决的会话', async () => {
    const { authStore, apiClient } = await signedInAsOld();
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: NEW_SESSION, user: NEW_USER },
    } as never);
    await authStore.receiveHandoff(TICKET);
    const second = { ...NEW_SESSION, accessToken: 'z'.repeat(48) };
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: second, user: NEW_USER },
    } as never);

    const latest = (await authStore.receiveHandoff(TICKET)) as { kind: string; handoffId: number };
    expect(latest.kind).toBe('conflict');
    expect(apiClient.signOut).toHaveBeenCalledWith(NEW_SESSION.accessToken);

    await authStore.resolveHandoff('keep', latest.handoffId);

    expect(apiClient.signOut).toHaveBeenCalledWith(second.accessToken);
  });
});

describe('三个账户的两次交接：裁决只作用于确认框所示的交接', () => {
  const B_SESSION = { ...NEW_SESSION, accessToken: 'b'.repeat(48) };
  const C_SESSION = { ...NEW_SESSION, accessToken: 'c'.repeat(48) };
  const B_USER = { ...NEW_USER, id: '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b', email: 'b@pressay.ai' };
  const C_USER = { ...NEW_USER, id: '2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c', email: 'c@pressay.ai' };

  /** The transfer pop-up confirmation box for A and B has been logged in. Before the user answers, the transfer for C also arrives. */
  async function bThenCArrive() {
    const stores = await signedInAsOld();
    stores.apiClient.redeemHandoffTicket
      .mockResolvedValueOnce({ ok: true, data: { session: B_SESSION, user: B_USER } } as never)
      .mockResolvedValueOnce({ ok: true, data: { session: C_SESSION, user: C_USER } } as never);
    const b = (await stores.authStore.receiveHandoff(TICKET)) as {
      kind: string;
      incoming: string;
      handoffId: number;
    };
    const c = (await stores.authStore.receiveHandoff(TICKET)) as {
      kind: string;
      incoming: string;
      handoffId: number;
    };
    expect(b).toMatchObject({ kind: 'conflict', incoming: B_USER.email });
    expect(c).toMatchObject({ kind: 'conflict', incoming: C_USER.email });
    expect(b.handoffId).not.toBe(c.handoffId);
    return { ...stores, b, c };
  }

  it('已登录 A，B 到达后 C 到达：在 B 的确认框选切换不会登录成 C，A 原样保留', async () => {
    const { authStore, apiClient, b } = await bThenCArrive();

    await expect(authStore.resolveHandoff('switch', b.handoffId)).resolves.toBeNull();

    expect(authStore.isSignedIn).toBe(true);
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
    expect(apiClient.signOut).not.toHaveBeenCalledWith(OLD_SESSION.accessToken);
    expect(apiClient.signOut).not.toHaveBeenCalledWith(C_SESSION.accessToken);
  });

  it('A 等待切换到 B 时收到 401，重新登录 C 后旧确认不能登出 C 或接入 B', async () => {
    const { authStore, apiClient } = await signedInAsOld();
    apiClient.redeemHandoffTicket.mockResolvedValueOnce({
      ok: true,
      data: { session: B_SESSION, user: B_USER },
    } as never);
    const outcome = await authStore.receiveHandoff(TICKET);
    if (outcome.kind !== 'conflict') throw new Error('Expected a pending handoff');

    apiClient.me.mockResolvedValueOnce({ ok: false, status: 401, action: 'reauth' } as never);
    await authStore.syncUser();
    expect(authStore.isSignedIn).toBe(false);
    apiClient.requestEmailCode.mockResolvedValueOnce({
      ok: true,
      data: { challengeToken: 'challenge' },
    } as never);
    apiClient.signInWithEmail.mockResolvedValueOnce({
      ok: true,
      data: { session: C_SESSION, user: C_USER },
    } as never);
    apiClient.me.mockResolvedValueOnce({ ok: false, action: 'network' } as never);
    await authStore.requestLoginCode(C_USER.email, 'en-US');
    await expect(authStore.verifyLoginCode('000000')).resolves.toEqual({ ok: true });

    await expect(authStore.resolveHandoff('switch', outcome.handoffId)).resolves.toBeNull();
    expect(apiClient.signOut).toHaveBeenCalledExactlyOnceWith(B_SESSION.accessToken);
    expect(authFile()).toEqual({ session: C_SESSION, userId: C_USER.id });
  });

  it('已登录 A，B 到达后 C 到达：在 B 的确认框选继续用不会吊销 C，C 的确认框仍可切换到 C', async () => {
    const { authStore, apiClient, b, c } = await bThenCArrive();

    await expect(authStore.resolveHandoff('keep', b.handoffId)).resolves.toBeNull();
    expect(apiClient.signOut).not.toHaveBeenCalledWith(C_SESSION.accessToken);

    const pending = await authStore.resolveHandoff('switch', c.handoffId);
    expect(pending).toEqual({ session: C_SESSION, user: C_USER });
    await expect(authStore.adoptHandoff(pending!)).resolves.toBe(true);
    expect(authFile()).toEqual({ session: C_SESSION, userId: C_USER.id });
  });

  it('已登录 A，B 到达后 C 到达：在 C 的确认框选继续用只吊销 C，B 已在 C 到达时吊销，A 原样保留', async () => {
    const { authStore, apiClient, c } = await bThenCArrive();
    expect(apiClient.signOut).toHaveBeenCalledWith(B_SESSION.accessToken);

    await expect(authStore.resolveHandoff('keep', c.handoffId)).resolves.toBeNull();

    expect(apiClient.signOut).toHaveBeenCalledWith(C_SESSION.accessToken);
    expect(apiClient.signOut).not.toHaveBeenCalledWith(OLD_SESSION.accessToken);
    expect(authFile()).toEqual({ session: OLD_SESSION, userId: OLD_USER.id });
  });
});
