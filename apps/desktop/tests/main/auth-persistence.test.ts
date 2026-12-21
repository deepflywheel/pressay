import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MY_PREFERENCES,
  LEGAL_VERSION,
  PRIVACY_VERSION,
  type MyPreferences,
} from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { publicKey } from '../support/context-keys.js';
import { executableSource, sourceFiles } from '../support/source-files.js';

/**
 * Method of saving login credentials (auth for desktop version).
 *
 * Here, the decision is based on user experience: **macOS does not use Keychain**.
 * On macOS, the access permissions for Keychain entries are tied to code signing. A pop-up appears whenever the signature changes.
 * Login password field that users cannot understand—the signature will change (development build, certificate change, team change).
 * Once someone adds safeStorage back to the macOS path for "safety," these test cases will immediately fail.
 *
 * Also, the login state is the only factual source of "who owns the local data" - the recovery and login are bound to the account directory.
 * Log out and unbind without deletion. The directory will be deleted after confirmation on the server.
 * `auth.json` There are only `{session, userId}`; identity and preferences reside at `accounts/<id>/account.json`.
 */

let userDataDir: string;

vi.mock('electron', () => ({
  app: {
    getPath: () => userDataDir,
    getLocale: () => 'en-US',
    getPreferredSystemLanguages: () => ['en-US'],
  },
  // Intentionally not exporting safeStorage: Any changes made to the path on macOS that touch it will cause a direct crash here.
}));

vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: {
    signOut: vi.fn(),
    redeemHandoffTicket: vi.fn(),
    deletionAuth: vi.fn(),
    deleteAccount: vi.fn(),
    requestEmailCode: vi.fn(),
    signInWithEmail: vi.fn(),
    me: vi.fn(),
    updatePreferences: vi.fn(),
    speechProviders: vi.fn(),
  },
}));

const SESSION = {
  accessToken: 'a'.repeat(48),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const USER = {
  id: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
  email: 'someone@pressay.ai',
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
};
const PREFERENCES: MyPreferences = {
  ...DEFAULT_MY_PREFERENCES,
  locale: 'zh-CN',
  speechProvider: 'soniox',
};
const REMOTE_STATS = {
  totalRuns: 42,
  totalWords: 8400,
  secondsSaved: 10_080,
  averageWordsPerMinute: 200,
};
const SIGNED_OUT = {
  user: null,
  preferences: null,
  signedIn: false,
  quota: null,
  stats: null,
  entitlement: null,
  feedbackCapabilities: null,
  quotaBackupEnabled: false,
};
const SIGNED_IN = {
  user: USER,
  preferences: PREFERENCES,
  signedIn: true,
  quota: null,
  stats: null,
  entitlement: null,
  feedbackCapabilities: null,
  quotaBackupEnabled: false,
};

async function loadStores() {
  vi.resetModules();
  const { authStore } = await import('../../src/main/account/auth-store.js');
  const { accountStore } = await import('../../src/main/account/account-store.js');
  const { localData } = await import('../../src/main/storage/local-data.js');
  const { apiClient } = await import('../../src/main/api/api-client.js');
  return { authStore, accountStore, localData, apiClient: vi.mocked(apiClient) };
}

/** Generate a logged-in credential file and account cache, simulating the "state left after the last login". */
function writeCredentials(): void {
  writeFileSync(
    path.join(userDataDir, 'auth.json'),
    JSON.stringify({ session: SESSION, userId: USER.id }),
    { mode: 0o600 },
  );
  mkdirSync(accountDirectory(), { recursive: true });
  writeFileSync(
    path.join(accountDirectory(), 'account.json'),
    JSON.stringify({ user: USER, preferences: PREFERENCES }),
  );
}

function accountDirectory(): string {
  return path.join(userDataDir, 'accounts', USER.id);
}

function readAccountFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(accountDirectory(), 'account.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

/** Place a file in the account directory: The directory is created only when a file is written to it, here simulating "already used before". */
function seedAccountFile(name: string): string {
  mkdirSync(accountDirectory(), { recursive: true });
  const file = path.join(accountDirectory(), name);
  writeFileSync(file, '');
  return file;
}

beforeEach(() => {
  vi.clearAllMocks();
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-auth-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('凭据落盘', () => {
  it('升级时恢复未存法律版本的既有会话，绑定原目录且不重新发码或登录', async () => {
    writeCredentials();
    const { authStore, localData, apiClient } = await loadStores();
    authStore.restore();

    expect(apiClient.requestEmailCode).not.toHaveBeenCalled();
    expect(apiClient.signInWithEmail).not.toHaveBeenCalled();
    expect(authStore.snapshot()).toEqual(SIGNED_IN);
    expect(localData.directory).toBe(accountDirectory());
  });

  it('App 内验证码使用发码时的法律证明，成功后绑定并保存账户', async () => {
    const { authStore, apiClient, localData } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({
      ok: true,
      data: { challengeToken: 'challenge', resendAfterSeconds: 60 },
    } as never);
    apiClient.signInWithEmail.mockResolvedValue({
      ok: true,
      data: { session: SESSION, user: USER },
    } as never);
    apiClient.me.mockResolvedValue({
      ok: true,
      data: { user: USER, preferences: PREFERENCES },
    } as never);

    await expect(authStore.requestLoginCode(USER.email, 'zh-CN')).resolves.toEqual({ ok: true });
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
    await expect(authStore.verifyLoginCode('123456')).resolves.toEqual({ ok: true });
    await expect(authStore.verifyLoginCode('123456')).resolves.toMatchObject({ ok: false });
    expect(apiClient.signInWithEmail).toHaveBeenCalledOnce();
    expect(apiClient.signInWithEmail).toHaveBeenCalledWith(
      'challenge',
      '123456',
      expect.objectContaining({
        locale: 'zh-CN',
        termsVersion: LEGAL_VERSION,
        privacyVersion: PRIVACY_VERSION,
      }),
    );
    expect(localData.directory).toBe(accountDirectory());
    expect(JSON.parse(readFileSync(path.join(userDataDir, 'auth.json'), 'utf8'))).toEqual({
      session: SESSION,
      userId: USER.id,
    });
  });

  it('App 内验证码登录后首次刷新返回 401，清除凭据并回到发码步骤', async () => {
    const { authStore, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValueOnce({
      ok: true,
      data: { challengeToken: 'challenge', resendAfterSeconds: 60 },
    } as never);
    apiClient.signInWithEmail.mockResolvedValueOnce({
      ok: true,
      data: { session: SESSION, user: USER },
    } as never);
    apiClient.me.mockResolvedValueOnce({ ok: false, status: 401, action: 'reauth' } as never);
    await authStore.requestLoginCode(USER.email, 'zh-CN');

    await expect(authStore.verifyLoginCode('123456')).resolves.toMatchObject({
      ok: false,
      action: 'restart_flow',
    });
    expect(apiClient.me).toHaveBeenCalledWith(SESSION.accessToken);
    expect(authStore.isSignedIn).toBe(false);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
  });

  it('App 内验证码签发期间登录窗关闭，迟到的会话吊销且不落盘', async () => {
    const { authStore, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({
      ok: true,
      data: { challengeToken: 'challenge', resendAfterSeconds: 60 },
    } as never);
    apiClient.signInWithEmail.mockResolvedValue({
      ok: true,
      data: { session: SESSION, user: USER },
    } as never);
    apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);
    await authStore.requestLoginCode(USER.email, 'en-US');
    let open = true;
    const verify = authStore.verifyLoginCode('123456', () => open);
    open = false;

    await expect(verify).resolves.toMatchObject({ ok: false });
    expect(apiClient.signOut).toHaveBeenCalledWith(SESSION.accessToken);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
  });

  it('登录成功即落盘，macOS 上是 0600 的明文 JSON，只含会话与 userId，且绑定账户目录', async () => {
    const { authStore, localData, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({
      ok: true,
      data: { challengeToken: 'challenge', resendAfterSeconds: 60 },
    } as never);
    apiClient.redeemHandoffTicket.mockResolvedValue({
      ok: true,
      data: { session: SESSION, user: USER },
    } as never);
    apiClient.me.mockResolvedValue({
      ok: true,
      data: {
        user: USER,
        preferences: PREFERENCES,
        quota: null,
        stats: REMOTE_STATS,
        entitlement: null,
      },
    } as never);

    await expect(authStore.receiveHandoff('t'.repeat(43))).resolves.toEqual({ kind: 'signed-in' });

    const file = path.join(userDataDir, 'auth.json');
    const persisted = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

    expect(persisted).toEqual({ session: SESSION, userId: USER.id });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);

    expect(existsSync(path.join(userDataDir, '.auth.json.tmp'))).toBe(false);
    expect(localData.directory).toBe(accountDirectory());
    // Only identity and preferences are stored in the account directory; statistics are transmitted to the renderer with the authentication snapshot and not written to the cache.
    expect(readAccountFile()).toEqual({ user: USER, preferences: PREFERENCES, pendingPatch: {} });
    expect(authStore.snapshot()).toEqual({ ...SIGNED_IN, stats: REMOTE_STATS });
  });

  it('凭据文件里多出来的身份与偏好字段不算数：它们只住 account.json', async () => {
    writeFileSync(
      path.join(userDataDir, 'auth.json'),
      JSON.stringify({ session: SESSION, userId: USER.id, user: USER, preferences: PREFERENCES }),
    );
    const { authStore } = await loadStores();
    authStore.restore();

    expect(authStore.snapshot()).toEqual({
      ...SIGNED_IN,
      user: null,
      preferences: DEFAULT_MY_PREFERENCES,
    });
  });

  it('结构对不上时丢弃，回到未登录，而不是带着半懂的对象继续跑', async () => {
    writeFileSync(path.join(userDataDir, 'auth.json'), JSON.stringify({ session: 'nonsense' }));
    const { authStore, localData } = await loadStores();
    authStore.restore();

    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
    expect(localData.directory).toBeNull();
  });

  it('凭据文件不是有效 JSON 时，恢复会话保持未登录且不抛异常', async () => {
    writeFileSync(path.join(userDataDir, 'auth.json'), '{ 这不是 JSON');
    const { authStore } = await loadStores();

    expect(() => authStore.restore()).not.toThrow();
    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
  });

  it('没有凭据文件时安静地保持未登录', async () => {
    const { authStore } = await loadStores();

    expect(() => authStore.restore()).not.toThrow();
    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
  });

  it('服务端拒绝会话时立即清掉本地凭据并解绑目录，但不删目录', async () => {
    writeCredentials();
    const { authStore, localData } = await loadStores();
    authStore.restore();
    seedAccountFile('history.jsonl');

    authStore.invalidateSession(SESSION.accessToken);

    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
    expect(authStore.signOutReason).toBe('invalidated');
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
    expect(localData.directory).toBeNull();
    expect(existsSync(path.join(accountDirectory(), 'history.jsonl'))).toBe(true);
  });

  it('签发时 expiresAt 已过仍直接使用 token，只有服务端能裁定滑窗会话失效', async () => {
    const session = { accessToken: 'a'.repeat(48), expiresAt: '2020-01-01T00:00:00.000Z' };
    writeFileSync(
      path.join(userDataDir, 'auth.json'),
      JSON.stringify({ session, userId: USER.id }),
      { mode: 0o600 },
    );
    const { authStore } = await loadStores();
    authStore.restore();

    await expect(authStore.accessToken()).resolves.toBe(session.accessToken);
    await expect(authStore.accessTokenSnapshot()).resolves.toEqual({
      token: session.accessToken,
      userId: USER.id,
    });

    const persisted = JSON.parse(readFileSync(path.join(userDataDir, 'auth.json'), 'utf8')) as {
      session: { accessToken: string; expiresAt: string };
    };

    expect(persisted.session).toEqual(session);
    expect(authStore.snapshot().signedIn).toBe(true);
  });

  it('封印不可用时删掉盘上的旧凭据文件，而不是留着上一账户的封印', async () => {
    // The files of the previous account are stored on the disk: If the encryption fails and only "no write" is performed, the next startup will bind the old directory back to the old userId.
    writeFileSync(
      path.join(userDataDir, 'auth.json'),
      JSON.stringify({ sealed: 'previous-account-dpapi-blob' }),
    );
    vi.doMock('../../src/main/account/auth-sealing.js', () => ({
      sealAuthPayload: () => null,
      openAuthPayload: (contents: string) => JSON.parse(contents) as unknown,
    }));
    try {
      const { authStore, apiClient } = await loadStores();
      apiClient.requestEmailCode.mockResolvedValue({
        ok: true,
        data: { challengeToken: 'challenge', resendAfterSeconds: 60 },
      } as never);
      apiClient.redeemHandoffTicket.mockResolvedValue({
        ok: true,
        data: { session: SESSION, user: USER },
      } as never);
      apiClient.me.mockResolvedValue({
        ok: true,
        data: {
          user: USER,
          preferences: PREFERENCES,
          quota: null,
          stats: REMOTE_STATS,
          entitlement: null,
        },
      } as never);

      await expect(authStore.receiveHandoff('t'.repeat(43))).resolves.toEqual({
        kind: 'signed-in',
      });

      // Memory state is available (login does not fail this time), but no old content is allowed to remain on the disk.
      expect(authStore.snapshot()).toEqual({ ...SIGNED_IN, stats: REMOTE_STATS });
      expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
    } finally {
      vi.doUnmock('../../src/main/account/auth-sealing.js');
    }
  });

  it('登出解绑目录、不删数据：同一账户再登录，历史与词典还在', async () => {
    writeCredentials();
    const { authStore, localData, apiClient } = await loadStores();
    apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);
    authStore.restore();
    seedAccountFile('dictionary.json');

    await authStore.signOut();

    expect(authStore.signOutReason).toBe('sign-out');
    expect(localData.directory).toBeNull();
    expect(existsSync(path.join(accountDirectory(), 'dictionary.json'))).toBe(true);
  });
});

const DELETION_CHALLENGE = { challengeToken: 'deletion-challenge-token', resendAfterSeconds: 60 };

describe('账户删除', () => {
  it('桌面浏览器复验拒绝旧回跳，不换号，主进程仅在收到对应确认句柄后提交删除凭证', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    const proof = 'p'.repeat(43);
    apiClient.deletionAuth
      .mockResolvedValueOnce({
        ok: true,
        data: {
          kind: 'start',
          authorizationUrl: 'https://appleid.apple.com/auth/authorize?state=test',
        },
      } as never)
      .mockResolvedValueOnce({ ok: true, data: { kind: 'verified', proof } } as never);
    apiClient.deleteAccount.mockResolvedValue({ ok: true, data: null } as never);
    const open = vi.fn(async () => {});
    const result = authStore.deletionAuth('apple', '', 'zh-CN', 'pressay', open);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    const request = apiClient.deletionAuth.mock.calls[0]![1];
    if (request.action !== 'start') throw new Error('Expected start');
    const callback = (flow: string) =>
      'pressay://auth/browser#flow=' + flow + '&ticket=' + 't'.repeat(43);
    expect(await authStore.receiveBrowserLogin(callback('f'.repeat(43)))).toBe('ignored');
    expect(apiClient.deletionAuth).toHaveBeenCalledTimes(1);
    await authStore.receiveBrowserLogin(callback(request.flowId));
    const verified = await result;
    if (verified?.kind !== 'verified') throw new Error('Expected proof handle');
    expect(verified.proof).not.toBe(proof);
    expect(apiClient.deleteAccount).not.toHaveBeenCalled();
    expect((await authStore.deleteAccount(proof)).ok).toBe(false);
    expect((await authStore.deleteAccount(verified.proof)).ok).toBe(true);
    expect(apiClient.deleteAccount).toHaveBeenCalledWith(SESSION.accessToken, proof, undefined);
  });

  it('只有服务端确认删除后才清掉本地会话，并整目录删除该账户的数据', async () => {
    writeCredentials();
    const { authStore, localData, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({ ok: true, data: DELETION_CHALLENGE } as never);
    apiClient.deleteAccount.mockResolvedValue({ ok: true, data: null } as never);
    authStore.restore();
    seedAccountFile('history.jsonl');

    await expect(authStore.requestDeletionCode('zh-CN')).resolves.toEqual({
      ok: true,
      resendAfterSeconds: 60,
    });
    await expect(authStore.deleteAccount('123456')).resolves.toEqual({ ok: true });
    // Deleted and reused login verification code, recipient email address is taken from the account itself; challenge token is only transferred in the main process, and the renderer only provides the verification code.
    expect(apiClient.requestEmailCode).toHaveBeenCalledWith(USER.email, 'zh-CN');
    expect(apiClient.deleteAccount).toHaveBeenCalledWith(
      SESSION.accessToken,
      DELETION_CHALLENGE.challengeToken,
      '123456',
    );
    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
    expect(localData.directory).toBeNull();
    expect(existsSync(accountDirectory())).toBe(false);
  });

  it.each(['success', 'reauth', 'restart_flow'] as const)(
    '注销回执 %s 迟到时只影响发起账户',
    async (outcome) => {
      writeCredentials();
      seedAccountFile('history.jsonl');
      const { authStore, localData, apiClient } = await loadStores();
      authStore.restore();
      apiClient.requestEmailCode.mockResolvedValue({ ok: true, data: DELETION_CHALLENGE } as never);
      apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);

      let markSent!: () => void;
      let finish!: (value: Awaited<ReturnType<typeof apiClient.deleteAccount>>) => void;
      const sent = new Promise<void>((resolve) => {
        markSent = resolve;
      });
      apiClient.deleteAccount.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
            markSent();
          }),
      );
      await authStore.requestDeletionCode('en-US');
      const deleting = authStore.deleteAccount('123456');
      await sent;

      expect(apiClient.deleteAccount).toHaveBeenCalledWith(
        SESSION.accessToken,
        DELETION_CHALLENGE.challengeToken,
        '123456',
      );

      await authStore.signOut();
      const nextUser = {
        ...USER,
        id: 'a1d8dd96-e1b6-479d-b135-301acdfec944',
        email: 'next@pressay.ai',
      };
      const nextSession = { ...SESSION, accessToken: 'b'.repeat(48) };
      apiClient.redeemHandoffTicket.mockResolvedValue({
        ok: true,
        data: { session: nextSession, user: nextUser },
      } as never);
      apiClient.me.mockResolvedValue({
        ok: true,
        data: { user: nextUser, preferences: PREFERENCES },
      } as never);

      await expect(authStore.receiveHandoff('t'.repeat(43))).resolves.toEqual({
        kind: 'signed-in',
      });
      const nextDirectory = path.join(userDataDir, 'accounts', nextUser.id);
      const recording = path.join(nextDirectory, 'recordings', 'sample');
      mkdirSync(recording, { recursive: true });
      writeFileSync(path.join(recording, 'audio.ogg'), 'audio B');
      writeFileSync(path.join(nextDirectory, 'history.jsonl'), 'history B');
      await authStore.requestDeletionCode('en-US');

      if (outcome === 'success') finish({ ok: true, data: null } as never);
      else
        finish({
          ok: false,
          action: outcome,
          status: outcome === 'reauth' ? 401 : 400,
          code: outcome === 'reauth' ? 'unauthorized' : 'otp_expired',
          message: '迟到的回执',
        } as never);

      await expect(deleting).resolves.toMatchObject({ ok: outcome === 'success' });

      expect(existsSync(accountDirectory())).toBe(outcome !== 'success');
      expect(authStore.snapshot()).toMatchObject({ user: nextUser, signedIn: true });
      expect(localData.directory).toBe(nextDirectory);
      expect(JSON.parse(readFileSync(path.join(userDataDir, 'auth.json'), 'utf8'))).toEqual({
        session: nextSession,
        userId: nextUser.id,
      });
      expect(readFileSync(path.join(nextDirectory, 'history.jsonl'), 'utf8')).toBe('history B');
      expect(readFileSync(path.join(recording, 'audio.ogg'), 'utf8')).toBe('audio B');

      apiClient.deleteAccount.mockResolvedValueOnce({
        ok: false,
        status: 400,
        code: 'otp_invalid',
        action: 'fix_input',
      } as never);

      await expect(authStore.deleteAccount('000000')).resolves.toMatchObject({
        ok: false,
        message: { key: 'error.otp_invalid' },
      });
      expect(apiClient.deleteAccount).toHaveBeenLastCalledWith(
        nextSession.accessToken,
        DELETION_CHALLENGE.challengeToken,
        '000000',
      );
    },
  );

  it('本机清理失败会通知界面，重启后可补删且保留新账号', async () => {
    writeCredentials();
    const { authStore, localData, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({ ok: true, data: DELETION_CHALLENGE } as never);
    apiClient.deleteAccount.mockResolvedValue({ ok: true, data: null } as never);
    authStore.restore();
    const onCleanupChanged = vi.fn();
    authStore.on('local-cleanup-changed', onCleanupChanged);
    vi.spyOn(localData, 'deleteOwner').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    });

    // If an exception passes through the IPC, the interface will permanently display "Deleting..."; it is necessary to return to the normal state and complete the local logout.
    await authStore.requestDeletionCode('zh-CN');

    await expect(authStore.deleteAccount('123456')).resolves.toEqual({ ok: true });
    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
    expect(authStore.signOutReason).toBe('deleted');
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
    expect(localData.directory).toBeNull();
    expect(onCleanupChanged).toHaveBeenLastCalledWith('pending');
    expect(authStore.localCleanupStatus).toBe('pending');
    const marker = path.join(userDataDir, 'account-deletions', USER.id);

    expect(existsSync(marker)).toBe(true);
    expect(existsSync(accountDirectory())).toBe(true);

    const nextId = 'd30fd1a6-ae88-48c5-886f-2613791d2643';
    writeFileSync(
      path.join(userDataDir, 'auth.json'),
      JSON.stringify({ session: SESSION, userId: nextId }),
    );
    const nextDir = path.join(userDataDir, 'accounts', nextId);
    mkdirSync(nextDir, { recursive: true });
    const restarted = await loadStores();
    restarted.authStore.restore();

    expect(restarted.localData.currentOwnerId).toBe(nextId);
    expect(existsSync(nextDir)).toBe(true);
    expect(existsSync(accountDirectory())).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(restarted.authStore.localCleanupStatus).toBe('clear');
    expect(apiClient.deleteAccount).toHaveBeenCalledTimes(1);
  });

  it('删除失败时保留本地会话与数据以便重试', async () => {
    writeCredentials();
    const { authStore, localData, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({ ok: true, data: DELETION_CHALLENGE } as never);
    apiClient.deleteAccount.mockResolvedValue({
      ok: false,
      status: 503,
      message: '服务暂时不可用',
      action: 'retry_later',
    } as never);
    authStore.restore();
    seedAccountFile('history.jsonl');

    await authStore.requestDeletionCode('zh-CN');

    await expect(authStore.deleteAccount('123456')).resolves.toEqual({
      ok: false,
      message: { key: 'error.request' },
    });
    expect(authStore.snapshot()).toEqual(SIGNED_IN);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(true);
    expect(localData.directory).toBe(accountDirectory());
    expect(existsSync(path.join(accountDirectory(), 'history.jsonl'))).toBe(true);
  });

  it('没发过验证码就来确认：不打服务端，让用户从发码重新开始', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();

    await expect(authStore.deleteAccount('123456')).resolves.toEqual({
      ok: false,
      message: { key: 'error.otp_expired' },
    });
    expect(apiClient.deleteAccount).not.toHaveBeenCalled();
    expect(authStore.snapshot()).toEqual(SIGNED_IN);
  });

  it('错码保留挑战可直接重输；挑战失效则作废，必须重新发码', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    apiClient.requestEmailCode.mockResolvedValue({ ok: true, data: DELETION_CHALLENGE } as never);
    authStore.restore();
    await authStore.requestDeletionCode('en-US');

    apiClient.deleteAccount.mockResolvedValueOnce({
      ok: false,
      status: 400,
      code: 'otp_invalid',
      message: '验证码不正确',
      action: 'fix_input',
    } as never);

    await expect(authStore.deleteAccount('000000')).resolves.toEqual({
      ok: false,
      message: { key: 'error.otp_invalid' },
    });
    apiClient.deleteAccount.mockResolvedValueOnce({
      ok: false,
      status: 400,
      code: 'otp_expired',
      message: '验证码已过期',
      action: 'restart_flow',
    } as never);

    await expect(authStore.deleteAccount('111111')).resolves.toEqual({
      ok: false,
      message: { key: 'error.otp_expired' },
    });
    expect(apiClient.deleteAccount).toHaveBeenCalledTimes(2);

    await expect(authStore.deleteAccount('222222')).resolves.toEqual({
      ok: false,
      message: { key: 'error.otp_expired' },
    });
    expect(apiClient.deleteAccount).toHaveBeenCalledTimes(2);
    expect(authStore.snapshot()).toEqual(SIGNED_IN);
  });
});

describe('账户偏好（storage account.json）', () => {
  it('本地修改先写缓存并立即生效，再 PATCH；回执覆盖缓存并清掉已确认的补丁', async () => {
    writeCredentials();
    const { authStore, accountStore, apiClient } = await loadStores();
    authStore.restore();
    let resolvePatch: (value: unknown) => void = () => undefined;
    apiClient.updatePreferences.mockReturnValue(
      new Promise((resolve) => {
        resolvePatch = resolve;
      }) as never,
    );

    const pending = authStore.updatePreferences({ historyRetention: '7d' });

    expect(accountStore.preferences().historyRetention).toBe('7d');
    expect(readAccountFile()).toMatchObject({
      preferences: { historyRetention: '7d' },
      pendingPatch: { historyRetention: '7d' },
    });

    resolvePatch({ ok: true, data: { ...PREFERENCES, historyRetention: '7d' } });

    await expect(pending).resolves.toEqual({ ok: true });
    expect(apiClient.updatePreferences).toHaveBeenCalledWith(SESSION.accessToken, {
      historyRetention: '7d',
    });
    expect(readAccountFile()).toEqual({
      user: USER,
      preferences: { ...PREFERENCES, historyRetention: '7d' },
      pendingPatch: {},
    });
  });

  it('同时切换偏好和语音服务商时，服务商选择等待自己的回执并保留失败的补丁', async () => {
    writeCredentials();
    const { authStore, accountStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.updatePreferences
      .mockResolvedValueOnce({
        ok: true,
        data: { ...PREFERENCES, historyRetention: '7d' },
      } as never)
      .mockResolvedValueOnce({
        ok: false,
        status: 0,
        message: 'offline',
        action: 'network',
      } as never);

    const retention = authStore.updatePreferences({ historyRetention: '7d' });
    const provider = authStore.updatePreferences({ speechProvider: 'bailian' });

    await expect(retention).resolves.toEqual({ ok: true });
    await expect(provider).resolves.toMatchObject({ ok: false, action: 'network' });
    expect(apiClient.updatePreferences).toHaveBeenCalledTimes(2);
    expect(apiClient.updatePreferences).toHaveBeenLastCalledWith(SESSION.accessToken, {
      speechProvider: 'bailian',
    });
    expect(accountStore.pendingPatch()).toEqual({ speechProvider: 'bailian' });
  });

  it('PATCH 失败时补丁留在缓存里，下次启动同步完成后重发', async () => {
    writeCredentials();
    let stores = await loadStores();
    stores.authStore.restore();
    stores.apiClient.updatePreferences.mockResolvedValue({
      ok: false,
      status: 0,
      message: 'offline',
      action: 'network',
    } as never);
    await stores.authStore.updatePreferences({ outputLanguage: 'en-US' });

    expect(readAccountFile()).toMatchObject({ pendingPatch: { outputLanguage: 'en-US' } });

    // Next launch: GET /v1/me. The reply receipt has arrived first, with unconfirmed local modifications stacked on top, followed by a resend.
    stores = await loadStores();
    stores.authStore.restore();

    expect(stores.accountStore.preferences().outputLanguage).toBe('en-US');
    stores.apiClient.me.mockResolvedValue({
      ok: true,
      data: {
        user: USER,
        preferences: { ...PREFERENCES, outputLanguage: 'auto' },
        quota: null,
        stats: REMOTE_STATS,
        entitlement: null,
      },
    } as never);
    stores.apiClient.updatePreferences.mockResolvedValue({
      ok: true,
      data: { ...PREFERENCES, outputLanguage: 'en-US' },
    } as never);
    await stores.authStore.syncUser();
    await stores.authStore.flushPendingPreferences();

    expect(stores.apiClient.updatePreferences).toHaveBeenCalledWith(SESSION.accessToken, {
      outputLanguage: 'en-US',
    });
    expect(readAccountFile()).toEqual({
      user: USER,
      preferences: { ...PREFERENCES, outputLanguage: 'en-US' },
      pendingPatch: {},
    });
  });

  it('启动重发不以 GET /v1/me 成功为前提：拉取挂了（网络）补丁照样发出，两个请求各自独立', async () => {
    writeCredentials();
    // The last patch that didn't reach the destination is still in the cache, waiting to be resent after synchronization.
    writeFileSync(
      path.join(accountDirectory(), 'account.json'),
      JSON.stringify({
        user: USER,
        preferences: PREFERENCES,
        pendingPatch: { outputLanguage: 'en-US' },
      }),
    );
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.me.mockResolvedValue({
      ok: false,
      status: 0,
      message: 'offline',
      action: 'network',
    } as never);
    apiClient.updatePreferences.mockResolvedValue({
      ok: true,
      data: { ...PREFERENCES, outputLanguage: 'en-US' },
    } as never);

    await authStore.syncUser();

    await vi.waitFor(() =>
      expect(apiClient.updatePreferences).toHaveBeenCalledWith(SESSION.accessToken, {
        outputLanguage: 'en-US',
      }),
    );

    expect(readAccountFile()).toEqual({
      user: USER,
      preferences: { ...PREFERENCES, outputLanguage: 'en-US' },
      pendingPatch: {},
    });
  });

  it('会话被服务端拒绝时不重发补丁：本地已登出，补丁没有会话可发', async () => {
    writeCredentials();
    writeFileSync(
      path.join(accountDirectory(), 'account.json'),
      JSON.stringify({
        user: USER,
        preferences: PREFERENCES,
        pendingPatch: { outputLanguage: 'en-US' },
      }),
    );
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.me.mockResolvedValue({
      ok: false,
      status: 401,
      message: 'unauthorized',
      action: 'reauth',
    } as never);

    await authStore.syncUser();

    expect(apiClient.updatePreferences).not.toHaveBeenCalled();
    expect(authStore.snapshot().signedIn).toBe(false);
  });

  it('服务端拒绝补丁（不是网络或会话问题）时丢弃它并重拉 /v1/me，本地回到服务端视图', async () => {
    writeCredentials();
    const { authStore, accountStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.updatePreferences.mockResolvedValue({
      ok: false,
      status: 409,
      message: 'conflict',
      action: 'reread_then_retry',
    } as never);
    apiClient.me.mockResolvedValue({
      ok: true,
      data: {
        user: USER,
        preferences: PREFERENCES,
        quota: null,
        stats: REMOTE_STATS,
        entitlement: null,
      },
    } as never);

    await expect(authStore.updatePreferences({ speechProvider: 'bailian' })).resolves.toMatchObject(
      { ok: false, action: 'reread_then_retry' },
    );
    expect(accountStore.pendingPatch()).toBeNull();
    expect(accountStore.preferences().speechProvider).toBe('soniox');
    expect(readAccountFile()).toEqual({ user: USER, preferences: PREFERENCES, pendingPatch: {} });
  });

  it('未登录没有偏好可改', async () => {
    const { authStore, apiClient } = await loadStores();

    await expect(authStore.updatePreferences({ outputLanguage: 'en-US' })).resolves.toMatchObject({
      ok: false,
      action: 'reauth',
    });
    expect(apiClient.updatePreferences).not.toHaveBeenCalled();
  });

  it('登出后偏好视图回到默认，再登录同一账户读回缓存', async () => {
    writeCredentials();
    const { authStore, accountStore, apiClient } = await loadStores();
    apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);
    authStore.restore();
    await authStore.signOut();

    expect(accountStore.preferences()).toEqual(DEFAULT_MY_PREFERENCES);
    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
    // Same account login again: The directory remains, preferences are cached and read directly, no need to wait for the network.
    writeFileSync(
      path.join(userDataDir, 'auth.json'),
      JSON.stringify({ session: SESSION, userId: USER.id }),
    );
    authStore.restore();

    expect(authStore.snapshot()).toEqual(SIGNED_IN);
  });
});

describe('账户统计快照', () => {
  it('没有本机历史也能读取账户累计；断网保留本次会话的成功值，退出即清空且不落盘', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();

    expect(authStore.snapshot().stats).toBeNull();
    expect(existsSync(path.join(accountDirectory(), 'history.json'))).toBe(false);
    const credentialBytes = readFileSync(path.join(userDataDir, 'auth.json'), 'utf8');
    const changed = vi.fn();
    authStore.on('changed', changed);
    apiClient.me.mockResolvedValue({
      ok: true,
      data: {
        user: USER,
        encryptionPublicKey: publicKey,
        preferences: PREFERENCES,
        quota: null,
        stats: REMOTE_STATS,
        entitlement: null,
      },
    } as never);

    await authStore.syncUser();

    expect(apiClient.me).toHaveBeenCalledWith(SESSION.accessToken);
    expect(authStore.snapshot().stats).toEqual(REMOTE_STATS);
    expect(changed).toHaveBeenCalledWith({ ...SIGNED_IN, stats: REMOTE_STATS });
    expect(readAccountFile()).toEqual({
      user: USER,
      encryptionPublicKey: publicKey,
      preferences: PREFERENCES,
      pendingPatch: {},
    });
    expect(readFileSync(path.join(userDataDir, 'auth.json'), 'utf8')).toBe(credentialBytes);

    apiClient.me.mockResolvedValue({
      ok: false,
      status: 0,
      message: 'offline',
      action: 'network',
    } as never);
    await authStore.syncUser();

    expect(authStore.snapshot()).toEqual({ ...SIGNED_IN, stats: REMOTE_STATS });

    apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);
    await authStore.signOut();

    expect(authStore.snapshot()).toEqual(SIGNED_OUT);
  });
});

describe('源码约束', () => {
  it('全主进程只有 auth-sealing 一处 Keychain / DPAPI 触点', () => {
    const mainRoot = fileURLToPath(new URL('../../src/main/', import.meta.url));
    const allowed = path.join(mainRoot, 'account/auth-sealing.ts');
    const offenders = sourceFiles(mainRoot)
      .filter((file) => file !== allowed && /\bsafeStorage\b/u.test(executableSource(file)))
      .map((file) => path.relative(mainRoot, file));

    expect(offenders, 'safeStorage 只能由 auth-sealing 的 Windows 分支持有').toEqual([]);
    expect(executableSource(allowed)).toMatch(/\bsafeStorage\.(?:encryptString|decryptString)\b/u);
  });
});

async function startBrowser(authStore: Awaited<ReturnType<typeof loadStores>>['authStore']) {
  let url = '';
  await authStore.startBrowserLogin(
    'en-US',
    'http://127.0.0.1:10041',
    'pressay-dev',
    async (value) => {
      url = value;
    },
  );
  const flow = new URLSearchParams(new URL(url).hash.slice(1)).get('flow');
  return `pressay-dev://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`;
}
it('浏览器交接兑换在途取消，不落盘迟到账户', async () => {
  const { authStore, apiClient } = await loadStores();
  let finish!: (value: never) => void;
  apiClient.redeemHandoffTicket.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);
  const callback = await startBrowser(authStore);
  const receiving = authStore.receiveBrowserLogin(callback);
  authStore.cancelLogin();
  finish({ ok: true, data: { user: USER, session: SESSION } } as never);

  expect(await receiving).toBe('ignored');
  expect(authStore.isSignedIn).toBe(false);
  expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
  expect(apiClient.signOut).toHaveBeenCalledWith(SESSION.accessToken);
});
it('浏览器交接后首次刷新返回 401，不能报告登录成功或重复兑换', async () => {
  const { authStore, apiClient } = await loadStores();
  apiClient.redeemHandoffTicket.mockResolvedValueOnce({
    ok: true,
    data: { user: USER, session: SESSION },
  } as never);
  apiClient.me.mockResolvedValueOnce({ ok: false, status: 401, action: 'reauth' } as never);
  const callback = await startBrowser(authStore);

  await expect(authStore.receiveBrowserLogin(callback)).resolves.toBe(false);
  expect(apiClient.me).toHaveBeenCalledWith(SESSION.accessToken);
  expect(authStore.isSignedIn).toBe(false);
  expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
  await expect(authStore.receiveBrowserLogin(callback)).resolves.toBe('ignored');
  expect(apiClient.redeemHandoffTicket).toHaveBeenCalledOnce();
});

it('浏览器交接绑定目录并落盘会话，快照不含 token，重复回跳不兑换', async () => {
  const { authStore, apiClient, localData } = await loadStores();
  apiClient.redeemHandoffTicket.mockResolvedValue({
    ok: true,
    data: { user: USER, session: SESSION },
  } as never);
  apiClient.me.mockResolvedValue({
    ok: true,
    data: { user: USER, preferences: PREFERENCES, quota: null, stats: null, entitlement: null },
  } as never);
  const callback = await startBrowser(authStore);

  expect(await authStore.receiveBrowserLogin(callback)).toBe(true);
  expect(localData.directory).toBe(accountDirectory());
  expect(JSON.parse(readFileSync(path.join(userDataDir, 'auth.json'), 'utf8'))).toEqual({
    session: SESSION,
    userId: USER.id,
  });
  expect(authStore.snapshot()).toEqual(SIGNED_IN);
  expect(JSON.stringify(authStore.snapshot())).not.toContain(SESSION.accessToken);
  expect(await authStore.receiveBrowserLogin(callback)).toBe('ignored');
  expect(apiClient.redeemHandoffTicket).toHaveBeenCalledOnce();
});

it('[pressay-rf-2026-11-03-5] 翻译选择先写账户待发补丁，离线重启和旧云端回执不丢失，恢复后复用偏好接口补发', async () => {
  writeCredentials();
  let stores = await loadStores();
  stores.authStore.restore();
  stores.apiClient.updatePreferences.mockResolvedValue({
    ok: false,
    status: 0,
    message: 'offline',
    action: 'network',
  } as never);
  const { saveTranslationPreferences } =
    await import('../../src/main/voice/translation-preferences.js');
  stores.accountStore.applyMe(USER, {
    ...PREFERENCES,
    translationLanguages: ['en-US', 'ja', 'zh-CN'],
  });
  saveTranslationPreferences('ja');

  expect(stores.accountStore.preferences()).toMatchObject({
    translationLanguages: ['en-US', 'ja', 'zh-CN'],
    lastTranslationLanguage: 'ja',
  });
  saveTranslationPreferences('ja');

  expect(stores.accountStore.preferences()).toMatchObject({
    translationLanguages: ['en-US', 'ja', 'zh-CN'],
    lastTranslationLanguage: 'ja',
  });
  expect(() => saveTranslationPreferences('de')).toThrow('翻译目标已移除');
  saveTranslationPreferences('zh-CN');
  const selection = { lastTranslationLanguage: 'zh-CN' };

  expect(readAccountFile()).toMatchObject({ preferences: selection, pendingPatch: selection });
  await stores.authStore.flushPendingPreferences();
  stores = await loadStores();
  stores.authStore.restore();

  expect(stores.accountStore.preferences()).toMatchObject(selection);
  expect(stores.accountStore.preferences().translationLanguages).toEqual(['en-US', 'ja', 'zh-CN']);
  const remote = {
    ...PREFERENCES,
    translationLanguages: ['ja', 'zh-CN', 'en-US'],
    lastTranslationLanguage: 'ja',
  };
  stores.apiClient.me.mockResolvedValue({
    ok: true,
    data: { user: USER, preferences: remote, quota: null, stats: REMOTE_STATS, entitlement: null },
  } as never);
  let finish!: (value: { ok: true; data: MyPreferences }) => void;
  stores.apiClient.updatePreferences.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await stores.authStore.syncUser();

  expect(stores.accountStore.preferences()).toMatchObject(selection);
  expect(readAccountFile()).toMatchObject({ pendingPatch: selection });
  await vi.waitFor(() => expect(typeof finish).toBe('function'));
  finish({ ok: true, data: { ...remote, ...selection } });
  await stores.authStore.flushPendingPreferences();

  expect(stores.apiClient.updatePreferences).toHaveBeenCalledWith(SESSION.accessToken, selection);
  expect(readAccountFile()).toMatchObject({ preferences: selection, pendingPatch: {} });
  expect(stores.accountStore.preferences().translationLanguages).toEqual(
    remote.translationLanguages,
  );
});

describe('受保护接口 401 只作废发出请求的当前会话', () => {
  const UNAUTHORIZED = {
    ok: false,
    status: 401,
    code: 'unauthorized',
    action: 'reauth',
    message: 'x',
  } as const;

  it('当前会话的供应商目录请求得到 401：清除凭据并标记登录失效', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.speechProviders.mockResolvedValueOnce(UNAUTHORIZED as never);

    await expect(authStore.speechProviders()).resolves.toBeNull();

    expect(authStore.isSignedIn).toBe(false);
    expect(authStore.signOutReason).toBe('invalidated');
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(false);
  });

  it.each([
    [
      '换到另一账户',
      { ...USER, id: 'a1d8dd96-e1b6-479d-b135-301acdfec944', email: 'next@pressay.ai' },
    ],
    ['同账户重新登录', USER],
  ])('先发出目录请求，随后%s，旧请求迟到的 401 不影响新会话', async (_label, nextUser) => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.signOut.mockResolvedValue({ ok: true, data: null } as never);
    let finish!: (value: unknown) => void;
    apiClient.speechProviders.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }) as never,
    );
    const stale = authStore.speechProviders();
    await Promise.resolve();

    await authStore.signOut();
    const nextSession = { ...SESSION, accessToken: 'n'.repeat(48) };
    apiClient.redeemHandoffTicket.mockResolvedValue({
      ok: true,
      data: { session: nextSession, user: nextUser },
    } as never);
    apiClient.me.mockResolvedValue({
      ok: true,
      data: { user: nextUser, preferences: PREFERENCES },
    } as never);
    await expect(authStore.receiveHandoff('t'.repeat(43))).resolves.toEqual({ kind: 'signed-in' });

    finish(UNAUTHORIZED);
    await expect(stale).resolves.toBeNull();

    expect(authStore.isSignedIn).toBe(true);
    expect(authStore.signOutReason).toBeNull();
    expect(JSON.parse(readFileSync(path.join(userDataDir, 'auth.json'), 'utf8'))).toEqual({
      session: nextSession,
      userId: nextUser.id,
    });
  });

  it.each([
    [
      '403 权限不足',
      { ok: false, status: 403, code: 'forbidden', action: 'give_up', message: 'x' },
    ],
    ['断网', { ok: false, status: 0, action: 'network', message: 'x' }],
    [
      '服务异常',
      { ok: false, status: 503, code: 'service_unavailable', action: 'retry_later', message: 'x' },
    ],
  ])('供应商目录请求遇到%s：保留当前会话', async (_label, failure) => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.speechProviders.mockResolvedValueOnce(failure as never);

    await expect(authStore.speechProviders()).resolves.toBeNull();

    expect(authStore.isSignedIn).toBe(true);
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(true);
  });
});

describe('公开发码接口的 401 与当前会话无关', () => {
  it('注销流程申请验证码得到 401：留在发码步骤报错，保留当前会话', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.requestEmailCode.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'unauthorized',
      action: 'reauth',
      message: 'proxy',
    } as never);

    await expect(authStore.requestDeletionCode('zh-CN')).resolves.toMatchObject({ ok: false });

    expect(authStore.isSignedIn).toBe(true);
    expect(authStore.signOutReason).toBeNull();
    expect(existsSync(path.join(userDataDir, 'auth.json'))).toBe(true);
  });

  it('发码成功后，受保护的注销请求用当前凭据得到 401：仍按会话失效处理', async () => {
    writeCredentials();
    const { authStore, apiClient } = await loadStores();
    authStore.restore();
    apiClient.requestEmailCode.mockResolvedValueOnce({
      ok: true,
      data: DELETION_CHALLENGE,
    } as never);
    apiClient.deleteAccount.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'unauthorized',
      action: 'reauth',
      message: 'x',
    } as never);

    await authStore.requestDeletionCode('zh-CN');
    await expect(authStore.deleteAccount('123456')).resolves.toMatchObject({ ok: false });

    expect(authStore.isSignedIn).toBe(false);
    expect(authStore.signOutReason).toBe('invalidated');
  });
});
