import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import type { HistoryEntry } from '@pressay/local-storage';

/**
 * Account-level data is isolated by account.
 *
 * History, dictionary, and drafts only exist in `accounts/<userId>/`: Switching to another account will hide any content from the previous account.
 * Log in to delete, delete numbers and complete the directory. If not logged in, it will be rejected—data without an owner does not exist and will not be stored in the device root.
 * The latter part includes the owner-level guard for asynchronous execution and network disconnection, as well as the window list for logging out and clearing the session.
 *.
 */
let userDataDir: string;

vi.mock('electron', () => ({
  app: {
    getPath: (): string => userDataDir,
    getVersion: (): string => '0.0.0-test',
    getLocale: (): string => 'en-US',
    getPreferredSystemLanguages: (): string[] => ['en-US'],
  },
  screen: { getAllDisplays: () => [] },
}));

/** auth-store and voice-run-controller are implemented; only the network and host boundaries have been replaced with proxies. */
vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: {
    signOut: vi.fn(),
    deleteAccount: vi.fn(),
    requestEmailCode: vi.fn(),
    verifyEmailCode: vi.fn(),
    me: vi.fn(),
    updatePreferences: vi.fn(),
    dictionaryCandidates: vi.fn(async () => ({ ok: true as const, data: { candidates: [] } })),
    recordClientEvent: vi.fn(async () => ({ ok: true as const })),
    speechProviders: vi.fn(),
  },
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: {
    log: vi.fn(),
    event: vi.fn(),
    rootTrace: vi.fn(() => ({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 })),
  },
}));
vi.mock('../../src/main/system/native-helper.js', () => ({
  nativeHelper: {
    focusContext: vi.fn(async () => ({})),
    insertText: vi.fn(async () => ({ inserted: true, reason: null })),
    activateApp: vi.fn(async () => true),
    resetKeys: vi.fn(async () => undefined),
  },
}));
vi.mock('../../src/main/windows/surface-anchor.js', () => ({
  surfaceAnchor: { bindTarget: vi.fn(), clearTarget: vi.fn(), start: vi.fn(), stop: vi.fn() },
}));
vi.mock('../../src/main/voice/speech-stream-host.js', () => ({
  speechStreamHost: { abortAll: vi.fn() },
}));
vi.mock('../../src/main/voice/voice-channel-warm-slot.js', () => ({
  voiceChannelWarmSlot: { claim: vi.fn(), resumeAfterRun: vi.fn(), start: vi.fn(), stop: vi.fn() },
}));
vi.mock('../../src/main/dictionary/dictionary-sync.js', () => ({
  dictionarySync: { request: vi.fn(async () => undefined), wire: vi.fn(), onFocus: vi.fn() },
}));
vi.mock('../../src/main/notifications/desktop-notifications.js', () => ({
  desktopNotifications: new Proxy({}, { get: () => vi.fn() }),
}));

const { localData } = await import('../../src/main/storage/local-data.js');
const { historyStore } = await import('../../src/main/storage/history-store.js');
const { dictionaryStore } = await import('../../src/main/dictionary/dictionary-store.js');
const { accountStore } = await import('../../src/main/account/account-store.js');
const { authStore } = await import('../../src/main/account/auth-store.js');
const { ACCOUNT_CONTENT_WINDOW_KEYS, WINDOW_KEYS, windowManager } =
  await import('../../src/main/windows/window-manager.js');
const { apiClient } = vi.mocked(await import('../../src/main/api/api-client.js'), true);

/** The account directory name is userId; the identity view requires uuid, so the directory name is set as uuid. The alias is just for easier reading. */
const IDS = {
  alice: '11111111-1111-4111-8111-111111111111',
  bob: '22222222-2222-4222-8222-222222222222',
} as const;
const USER = (name: keyof typeof IDS) => ({
  id: IDS[name],
  email: `${name}@pressay.ai`,
  createdAt: '2026-08-01T00:00:00.000Z',
});

function entry(id: string): HistoryEntry {
  return {
    id,
    status: 'inserted',
    destination: 'composer',
    text: id,
    appName: null,
    detectedLanguage: null,
    durationMs: 1,
    wordCount: 1,
    createdAt: new Date().toISOString(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-isolation-'));
  localData.unbind();
});

afterEach(() => {
  // authStore is a singleton: if the session is not cleared, the login state from the previous case will be leaked to the next case.
  authStore.invalidateSession(SESSION.accessToken);
  localData.unbind();
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('未登录', () => {
  it('历史、词典都读为空、写被拒，设备根不出现任何账户级文件', () => {
    expect(historyStore.append(entry('h'))).toBe(false);
    expect(historyStore.list()).toEqual([]);
    expect(dictionaryStore.add('Pressay').entries).toEqual([]);
    expect(readdirSync(userDataDir)).toEqual([]);
  });
});

describe('两个账户', () => {
  it('各自只看见自己的；登出不删，再登录还在', () => {
    localData.bind('alice');
    historyStore.append(entry('alice-1'));
    dictionaryStore.add('AliceWord');

    localData.bind('bob');

    expect(historyStore.list()).toEqual([]);
    expect(dictionaryStore.list()).toEqual([]);
    historyStore.append(entry('bob-1'));

    localData.unbind();

    expect(historyStore.list()).toEqual([]);

    localData.bind('alice');

    expect(historyStore.list().map((item) => item.id)).toEqual(['alice-1']);
    expect(dictionaryStore.list().map((item) => item.word)).toEqual(['AliceWord']);

    for (const owner of ['alice', 'bob']) {
      expect(existsSync(path.join(userDataDir, 'accounts', owner, 'account.sqlite'))).toBe(true);
    }

    expect(existsSync(path.join(userDataDir, 'history.jsonl'))).toBe(false);
    expect(existsSync(path.join(userDataDir, 'dictionary.json'))).toBe(false);
  });

  it('账户偏好缓存同样按目录隔离，内存携带 ownerId 不串账', () => {
    localData.bind(IDS.alice);
    accountStore.seedIdentity(USER('alice'));
    accountStore.applyLocalPatch({ outputLanguage: 'en-US' });

    expect(accountStore.preferences().outputLanguage).toBe('en-US');

    localData.bind(IDS.bob);

    expect(accountStore.get()).toBeNull();
    expect(accountStore.preferences().outputLanguage).toBe('auto');
    accountStore.seedIdentity(USER('bob'));

    expect(accountStore.user()?.id).toBe(IDS.bob);

    localData.bind(IDS.alice);

    expect(accountStore.user()?.id).toBe(IDS.alice);
    expect(accountStore.preferences().outputLanguage).toBe('en-US');
    expect(accountStore.pendingPatch()).toEqual({ outputLanguage: 'en-US' });
    expect(existsSync(path.join(userDataDir, 'accounts', IDS.bob, 'account.json'))).toBe(true);
    expect(existsSync(path.join(userDataDir, 'account.json'))).toBe(false);
  });

  it('换账户时 store 广播 changed，界面据此重拉', () => {
    const historyChanged = vi.fn();
    const dictionaryChanged = vi.fn();
    historyStore.on('changed', historyChanged);
    dictionaryStore.on('changed', dictionaryChanged);
    localData.bind('alice');
    localData.bind('bob');

    expect(historyChanged).toHaveBeenCalledTimes(2);
    expect(dictionaryChanged).toHaveBeenCalledTimes(2);
    historyStore.off('changed', historyChanged);
    dictionaryStore.off('changed', dictionaryChanged);
  });

  it('保留期缓存不跨账户沿用：owner 变化重置为未知，不拒写也不过滤', () => {
    localData.bind(IDS.alice);
    historyStore.applyRetention('none');

    expect(historyStore.append(entry('alice-1'))).toBe(false);

    // If `none` remains in the previous account, every oral statement made by bob will be silently rejected.
    localData.bind(IDS.bob);

    expect(historyStore.append(entry('bob-1'))).toBe(true);
    expect(historyStore.list().map((item) => item.id)).toEqual(['bob-1']);

    // After account preferences are loaded, they are reloaded via the changed method of accountStore.
    historyStore.applyRetention('forever');

    expect(historyStore.list().map((item) => item.id)).toEqual(['bob-1']);
  });

  it('删号整目录删除，另一个账户不受影响', () => {
    localData.bind('alice');
    historyStore.append(entry('alice-1'));
    localData.bind('bob');
    historyStore.append(entry('bob-1'));

    localData.deleteOwner('alice');

    expect(existsSync(path.join(userDataDir, 'accounts', 'alice'))).toBe(false);
    expect(historyStore.list().map((item) => item.id)).toEqual(['bob-1']);
  });
});

/**
 * Two edges of asynchronous landing: Storing in a temporary location only if there is an await between the storage and the actual landing.
 * The owner may have changed. Dictionary operations capture the level at the moment of initiation, recheck before saving to disk and returning to memory.
 */
describe('owner 代次与在途事务', () => {
  const dictionaryFile = (owner: string): string =>
    path.join(userDataDir, 'accounts', owner, 'dictionary.json');

  it('事务途中换账户：整批作废，旧账户不多写、新账户不被写', async () => {
    localData.bind(IDS.alice);
    dictionaryStore.add('AliceWord');
    const before = readFileSync(dictionaryFile(IDS.alice), 'utf8');

    await dictionaryStore.transaction(() => {
      dictionaryStore.add('MidWord');
      localData.bind(IDS.bob);
      // Old tail still attempting to land after switching accounts: Before the fix, it would be directly written into bob's file.
      dictionaryStore.add('LeakWord');
    });

    expect(existsSync(dictionaryFile(IDS.bob))).toBe(false);
    expect(readFileSync(dictionaryFile(IDS.alice), 'utf8')).toBe(before);
  });

  it('同账户登出再重登：旧事务同样作废——只比 ownerId 挡不住，须靠代次', async () => {
    localData.bind(IDS.alice);
    dictionaryStore.add('AliceWord');
    const before = readFileSync(dictionaryFile(IDS.alice), 'utf8');

    await dictionaryStore.transaction(() => {
      localData.unbind();
      localData.bind(IDS.alice);
      dictionaryStore.add('StaleWord');
    });

    expect(readFileSync(dictionaryFile(IDS.alice), 'utf8')).toBe(before);
    expect(dictionaryStore.list().map((item) => item.word)).toEqual(['AliceWord']);
  });

  it('owner 不变的事务照常合并落盘：guard 不误伤正常路径', async () => {
    localData.bind(IDS.alice);
    await dictionaryStore.transaction(() => {
      dictionaryStore.add('AliceWord');
      dictionaryStore.add('SecondWord');
    });

    expect(
      dictionaryStore
        .list()
        .map((item) => item.word)
        .sort(),
    ).toEqual(['AliceWord', 'SecondWord']);
    const saved = JSON.parse(readFileSync(dictionaryFile(IDS.alice), 'utf8')) as {
      entries: unknown[];
    };

    expect(saved.entries).toHaveLength(2);
  });
});

/* ------------------------- Below is the cross-await reply and the guard against going online ------------------------- */

const SESSION = {
  accessToken: 'a'.repeat(48),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};

/** Simulating existing login credentials on the disk; in macOS, it is 0600 plaintext JSON. */
function writeAuth(userId: string): void {
  writeFileSync(path.join(userDataDir, 'auth.json'), JSON.stringify({ session: SESSION, userId }), {
    mode: 0o600,
  });
}

/** Re-login with the same account: Log out (increment by 1), then log back in with the same credentials (increment by another 1). */
function reloginSameAccount(userId: string): void {
  authStore.invalidateSession(SESSION.accessToken);
  writeAuth(userId);
  authStore.restore();
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Reply Acknowledgment Guardian: Capture the owner level at the moment the request is initiated.
 * Recheck before the receipt lands. It can only prevent the same account from logging out and logging in again with the bare ownerId—the owner in the old receipt happens to be equal to
 * The new owner will overwrite the outdated cloud view with the newly loaded account.json.
 */
describe('auth 回执的 owner 代次守卫', () => {
  it('同账户重登后，旧 /v1/me 回执被拒：不覆盖账户偏好、额度或累计统计', async () => {
    writeAuth(IDS.alice);
    authStore.restore();
    accountStore.seedIdentity(USER('alice'));

    const me = deferred<unknown>();
    apiClient.me.mockReturnValue(me.promise as never);
    const syncing = authStore.syncUser();
    await vi.waitFor(() => expect(apiClient.me).toHaveBeenCalledOnce());

    reloginSameAccount(IDS.alice);

    me.resolve({
      ok: true,
      data: {
        user: USER('alice'),
        preferences: { ...DEFAULT_MY_PREFERENCES, outputLanguage: 'en-US' },
        quota: {
          wordsUsedThisPeriod: 1,
          wordsLimitPerPeriod: 2,
          periodEndsAt: SESSION.expiresAt,
          noticeLevel: 'ok',
        },
        stats: {
          totalRuns: 42,
          totalWords: 8400,
          secondsSaved: 10_080,
          averageWordsPerMinute: 200,
        },
        entitlement: null,
      },
    });
    await syncing;

    // Old receipt is completely invalid: Re-registering and creating a file only requires entering the identity, with no server-side receipt being saved in preferences.
    // The limit and cumulative statistics were not filled in with the old receipt.
    expect(accountStore.storedPreferences()).toBeNull();
    expect(authStore.snapshot().quota).toBeNull();
    expect(authStore.snapshot().stats).toBeNull();
  });

  it('同账户重登后，旧偏好 PATCH 回执被拒：补丁不被陈旧回执确认清除', async () => {
    writeAuth(IDS.alice);
    authStore.restore();
    accountStore.seedIdentity(USER('alice'));

    const patch = deferred<unknown>();
    apiClient.updatePreferences.mockReturnValue(patch.promise as never);
    const pushing = authStore.updatePreferences({ outputLanguage: 'en-US' });

    reloginSameAccount(IDS.alice);

    patch.resolve({ ok: true, data: { ...DEFAULT_MY_PREFERENCES, outputLanguage: 'en-US' } });
    await pushing;

    // If the receipt is successful, applyPatchReceipt will clear the pendingPatch; if it fails, the patch will be retained for re-sending in a new session.
    expect(accountStore.pendingPatch()).toEqual({ outputLanguage: 'en-US' });
  });

  it('owner 不变时 /v1/me 回执照常落地：守卫不误伤正常同步', async () => {
    writeAuth(IDS.alice);
    authStore.restore();
    accountStore.seedIdentity(USER('alice'));
    apiClient.me.mockResolvedValue({
      ok: true,
      data: {
        user: USER('alice'),
        preferences: { ...DEFAULT_MY_PREFERENCES, outputLanguage: 'en-US' },
        quota: null,
        stats: {
          totalRuns: 42,
          totalWords: 8400,
          secondsSaved: 10_080,
          averageWordsPerMinute: 200,
        },
        entitlement: null,
      },
    } as never);

    await authStore.syncUser();

    expect(accountStore.storedPreferences()?.outputLanguage).toBe('en-US');
    expect(authStore.snapshot().stats).toEqual({
      totalRuns: 42,
      totalWords: 8400,
      secondsSaved: 10_080,
      averageWordsPerMinute: 200,
    });
  });
});

/**
 * List of windows for exit cleanup:
 * The list is derived from the entire WindowKey set, and there are explicit exemptions for certain cases. The state cache that is reserved for the main process is reset upon termination.
 */
describe('登出清场的窗口面清单', () => {
  it('清场清单覆盖 WindowKey 全集中除登录窗外的每一扇窗：新增窗口默认进清单', () => {
    for (const key of WINDOW_KEYS) {
      const covered = ACCOUNT_CONTENT_WINDOW_KEYS.includes(key) || key === 'login';
      expect(covered, `WindowKey「${key}」既不在清场清单也不在豁免里`).toBe(true);
    }

    expect(ACCOUNT_CONTENT_WINDOW_KEYS).not.toContain('login');
    // Both the sound rendering engine and the capsule carry the run of the previous account: they must be listed in the inventory.
    expect(ACCOUNT_CONTENT_WINDOW_KEYS).toContain('audio');
    expect(ACCOUNT_CONTENT_WINDOW_KEYS).toContain('capsule');
  });

  it('登出清场重置窗口面呈现缓存：胶囊形态与当前提示不跨账户沿用', () => {
    windowManager.reportCapsulePresentation('recording');

    windowManager.resetAccountScopedWindowState();

    const state = windowManager as unknown as {
      capsulePresentation: string;
      alertPresentation: unknown;
    };

    expect(state.capsulePresentation).toBe('idle');
    expect(state.alertPresentation).toBeNull();
  });
});

it('me 权益刷新期间重登，旧会话的 401 不能使新会话退出', async () => {
  writeAuth(IDS.alice);
  authStore.restore();
  accountStore.seedIdentity(USER('alice'));
  const pending = deferred<unknown>();
  apiClient.me.mockReturnValue(pending.promise as never);
  const refreshing = authStore.syncUser();
  await vi.waitFor(() => expect(apiClient.me).toHaveBeenCalledOnce());
  reloginSameAccount(IDS.alice);
  pending.resolve({ ok: false, action: 'reauth', code: 'unauthorized', status: 401 });
  await refreshing;

  expect(authStore.snapshot().signedIn).toBe(true);
  expect(authStore.snapshot().entitlement).toBeNull();
});

it.each(['先收到设置回执', '先收到旧账户快照'])(
  '断网改为永久保存后同时重送设置和刷新账户，%s，重登后历史依旧完整',
  async (order) => {
    writeAuth(IDS.alice);
    authStore.restore();
    const previous = { ...DEFAULT_MY_PREFERENCES, historyRetention: 'none' } as const;
    const current = { ...previous, historyRetention: 'forever' } as const;
    const syncRetention = () => historyStore.applyRetention(accountStore.historyRetention());
    accountStore.on('changed', syncRetention);
    try {
      accountStore.applyMe(USER('alice'), previous);
      accountStore.applyLocalPatch({ historyRetention: 'forever' });
      expect(historyStore.append(entry('preserved'))).toBe(true);
      const me = deferred<unknown>();
      const patch = deferred<unknown>();
      apiClient.me.mockReturnValueOnce(me.promise as never);
      apiClient.updatePreferences.mockReturnValueOnce(patch.promise as never);
      const refreshing = authStore.syncUser();
      const pushing = authStore.flushPendingPreferences();
      await vi.waitFor(() => expect(apiClient.me).toHaveBeenCalledOnce());
      if (order === '先收到设置回执') {
        patch.resolve({ ok: true, data: current });
        await pushing;
      }
      me.resolve({ ok: true, data: { user: USER('alice'), preferences: previous } });
      await refreshing;
      expect(historyStore.find('preserved')).toBeDefined();
      patch.resolve({ ok: true, data: current });
      await pushing;
      expect(accountStore.pendingPatch()).toBeNull();
      reloginSameAccount(IDS.alice);
      expect(accountStore.storedPreferences()?.historyRetention).toBe('forever');
      expect(historyStore.find('preserved')).toBeDefined();
    } finally {
      accountStore.off('changed', syncRetention);
    }
  },
);

it('先发的关闭历史快照迟于后发的永久保存快照返回时，不得覆盖新设置', async () => {
  writeAuth(IDS.alice);
  authStore.restore();
  const earlier = deferred<unknown>();
  const snapshot = (historyRetention: string) => ({
    ok: true,
    data: { user: USER('alice'), preferences: { ...DEFAULT_MY_PREFERENCES, historyRetention } },
  });
  apiClient.me
    .mockReturnValueOnce(earlier.promise as never)
    .mockResolvedValueOnce(snapshot('forever') as never);
  const refresh = authStore.syncUser();
  await vi.waitFor(() => expect(apiClient.me).toHaveBeenCalledOnce());
  await authStore.syncUser();
  earlier.resolve(snapshot('none'));
  await refresh;
  expect(accountStore.storedPreferences()?.historyRetention).toBe('forever');
});

it.each(['已同步', '尚未收到首个账户快照'])(
  '从不保存设置%s，同账号离线重登时第一条历史也不能写入',
  (state) => {
    localData.bind(IDS.alice);
    const user = USER('alice');
    accountStore.seedIdentity(user);
    if (state === '已同步')
      accountStore.applyMe(user, { ...DEFAULT_MY_PREFERENCES, historyRetention: 'none' });
    else accountStore.applyLocalPatch({ historyRetention: 'none' });
    localData.unbind();
    const syncRetention = () => historyStore.applyRetention(accountStore.historyRetention());
    accountStore.on('changed', syncRetention);
    try {
      localData.bind(IDS.alice);
      accountStore.seedIdentity(user);
      expect(historyStore.appendEntry(entry('hidden'))).toBe('not-kept');
      historyStore.applyRetention('forever');
      expect(historyStore.list()).toEqual([]);
    } finally {
      accountStore.off('changed', syncRetention);
    }
  },
);

it.each(['alice', 'bob'] as const)(
  '登出请求期间凭据先失效且已重新登录 %s，旧登出回执不清除新会话及本机凭据',
  async (next) => {
    writeAuth(IDS.alice);
    authStore.restore();
    const reply = deferred<unknown>();
    apiClient.signOut.mockReturnValueOnce(reply.promise as never);
    const signingOut = authStore.signOut();
    reloginSameAccount(IDS[next]);
    reply.resolve({ ok: true });
    await signingOut;
    expect(authStore.isSignedIn).toBe(true);
    expect(localData.currentOwnerId).toBe(IDS[next]);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(true);
  },
);
