import React from 'react';
import type { VoiceRunSnapshot } from '../services/voice-flow';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';

interface FakeVoiceRun {
  emitSnapshot(snapshot: VoiceRunSnapshot): void;
  cancel: ReturnType<typeof vi.fn>;
  prepare: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  confirm: ReturnType<typeof vi.fn>;
  asrDiagnostics: unknown;
  result: Promise<unknown>;
  resolveResult(result: unknown): void;
  rejectResult(error: unknown): void;
}

const probes = vi.hoisted(() => {
  const appStateListeners: Array<(next: string) => void> = [];
  return {
    appStateListeners,
    purchases: {
      setOwner: vi.fn(),
      refresh: vi.fn(async () => undefined),
      getSnapshot: vi.fn(() => ({ error: null, status: 'idle' })),
      subscribe: vi.fn((_listener: () => void) => () => undefined),
    },
    voiceRuns: [] as FakeVoiceRun[],
    refineFileTranscript: vi.fn(),
    runtime: {
      readStore: vi.fn(),
      writeDevice: vi.fn(async () => undefined),
      writeAuth: vi.fn(async (_json: string | null) => undefined),
      writeAccount: vi.fn(async () => undefined),
      writeDictionary: vi.fn(async () => undefined),
      appendHistory: vi.fn(async () => undefined),
      pruneHistory: vi.fn(async () => undefined),
      replaceHistoryEntry: vi.fn(async () => undefined),
      countWords: vi.fn(async () => 7),
      quarantineFile: vi.fn(async () => true),
      createOAuthSecrets: vi.fn(async () => ({
        verifier: 'v'.repeat(43),
        flowId: 'f'.repeat(43),
        challenge: 'c'.repeat(43),
      })),
      openBrowserSignIn: vi.fn(
        async () => 'pressay://auth/browser#flow=' + 'f'.repeat(43) + '&ticket=' + 't'.repeat(43),
      ),
      deleteAccountData: vi.fn(async (_ownerId: string) => undefined),
      markAccountPendingDeletion: vi.fn(async (_ownerId: string) => undefined),
      listPendingAccountDeletions: vi.fn(async () => [] as string[]),
      clearTransient: vi.fn(async () => undefined),
      getPlatformInfo: vi.fn(async () => ({ offlineQaFixture: false })),
      onKeyboardPrepare: vi.fn((_listener: () => void) => () => undefined),
      onVoiceTicketsInvalidated: vi.fn((_listener: () => void) => () => undefined),
      onKeyboardVoiceRequest: vi.fn(() => () => undefined),
      onKeyboardHandoff: vi.fn(() => () => undefined),
      onKeyboardQuotaNoticeAck: vi.fn(() => () => undefined),
      onKeyboardHistoryChanged: vi.fn((_listener: () => void) => () => undefined),
      onKeyboardRunInserted: vi.fn(
        (_listener: (mode: 'dictation' | 'command') => void) => () => undefined,
      ),
      updateKeyboardVoiceRequest: vi.fn(async () => undefined),
      updateKeyboardVoiceTiming: vi.fn(async () => undefined),
      updateKeyboardVoiceLive: vi.fn(async () => undefined),
      completeKeyboardVoiceRequest: vi.fn(async () => undefined),
      completeKeyboardQuotaNoticeAck: vi.fn(async () => undefined),
      presentKeyboardQuotaNotice: vi.fn(async () => undefined),
    },
    api: {
      requestEmailOtp: vi.fn(
        async (_email: string, _locale: string, _purpose: EmailOtpPurpose) => ({
          challengeToken: 'deletion-challenge-1',
          resendAfterSeconds: 60,
        }),
      ),
      deletionAuth: vi.fn(),
      deleteAccount: vi.fn(
        async (_token: string, _challengeToken: string, _code: string) => undefined,
      ),
      deleteSession: vi.fn(async () => undefined),
      prepareVoiceGrant: vi.fn(async () => undefined),
      createVoiceRun: vi.fn(),
      checkPolicy: vi.fn(async () => null),
      getMe: vi.fn(async () => {
        throw new Error('offline');
      }),
      resetPendingVoiceRunRequestId: vi.fn(),
      updatePreferences: vi.fn(async () => {
        throw new Error('offline');
      }),
      listDictionaryEntries: vi.fn(async () => {
        throw new Error('offline');
      }),
      mergeDictionaryEntries: vi.fn(async () => {
        throw new Error('offline');
      }),
      executeCommand: vi.fn(async (_token: string, _body: unknown, _signal?: AbortSignal) => ({
        text: 'Meeting at 3 pm',
        wordCount: 4,
      })),
    },
  };
});

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props['children'] as React.ReactNode);
  return {
    AppState: {
      currentState: 'active',
      addEventListener: (_name: string, listener: (next: string) => void) => {
        probes.appStateListeners.push(listener);
        return {
          remove: () => {
            const index = probes.appStateListeners.indexOf(listener);
            if (index >= 0) probes.appStateListeners.splice(index, 1);
          },
        };
      },
    },
    Platform: { OS: 'ios', Version: '17' },
    Text: host('Text'),
    View: host('View'),
  };
});
vi.mock('../native/mobile-runtime', () => ({
  mobileRuntime: probes.runtime,
  mobileRecordings: {},
}));
vi.mock('./features/purchases/store-purchases-runtime', () => ({
  storePurchases: probes.purchases,
}));
vi.mock('../services/api-client', () => ({
  deletionAuth: probes.api.deletionAuth,
  mobilePolicy: { check: probes.api.checkPolicy },
  requestEmailOtp: probes.api.requestEmailOtp,
  deleteAccount: (...args: unknown[]) =>
    probes.api.deleteAccount(...(args as [string, string, string])),
  deleteSession: (...args: unknown[]) => probes.api.deleteSession(...(args as [])),
  prepareVoiceGrant: probes.api.prepareVoiceGrant,
  createVoiceRun: (...args: unknown[]) => probes.api.createVoiceRun(...(args as [])),
  getMe: (...args: unknown[]) => probes.api.getMe(...(args as [])),
  resetPendingVoiceRunRequestId: () => probes.api.resetPendingVoiceRunRequestId(),
  updatePreferences: (...args: unknown[]) => probes.api.updatePreferences(...(args as [])),
  listDictionaryEntries: (...args: unknown[]) => probes.api.listDictionaryEntries(...(args as [])),
  mergeDictionaryEntries: (...args: unknown[]) =>
    probes.api.mergeDictionaryEntries(...(args as [])),
  executeCommand: (...args: Parameters<typeof probes.api.executeCommand>) =>
    probes.api.executeCommand(...args),
}));
vi.mock('../services/voice-flow', () => {
  /** Controllable final state run dummy: constructed and registered to probesvoiceRuns, with the result manually settled by the tester. */
  class VoiceRun {
    resolveResult!: (result: unknown) => void;
    rejectResult!: (error: unknown) => void;
    result = new Promise<unknown>((resolve, reject) => {
      this.resolveResult = resolve;
      this.rejectResult = reject;
    });
    cancel = vi.fn(async () => undefined);
    prepare = vi.fn(async () => undefined);
    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    confirm = vi.fn(async () => undefined);
    asrDiagnostics: unknown = null;
    emitSnapshot: (snapshot: VoiceRunSnapshot) => void;
    constructor(options: { onSnapshot: (snapshot: VoiceRunSnapshot) => void }) {
      this.emitSnapshot = options.onSnapshot;
      void this.result.catch(() => undefined);
      probes.voiceRuns.push(this);
    }
  }
  return { VoiceRun };
});
vi.mock('../services/refine-file-transcript', () => ({
  refineFileTranscript: probes.refineFileTranscript,
}));
vi.mock('../services/voice-ticket-warm-slot', () => ({
  voiceTicketWarmSlot: { clear: vi.fn(), configure: vi.fn(async () => undefined), pause: vi.fn() },
}));

import { DEFAULT_MY_PREFERENCES, type EmailOtpPurpose } from '@pressay/contracts';

import {
  AccountDeletedError,
  ApiError,
  NoResponseError,
  reportSessionRejection,
} from '../services/api-error';
import { recentDevlog, resetDevlogForTests } from '../services/devlog';
import { AppProvider, useApp } from './AppProvider';

type AppContext = ReturnType<typeof useApp>;

function authFileJson(expiresAt: string): string {
  return JSON.stringify({
    session: { accessToken: 'a'.repeat(40), expiresAt },
    userId: OWNER_ID,
  });
}

function accountFileJson(
  historyRetention: '30d' | 'forever' = '30d',
  preferences: Partial<typeof DEFAULT_MY_PREFERENCES> = {},
): string {
  return JSON.stringify({
    user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
    preferences: { ...DEFAULT_MY_PREFERENCES, historyRetention, ...preferences },
  });
}

function emptyStore(auth: string | null) {
  return {
    device: auth ? JSON.stringify({ consentOwnerIds: [OWNER_ID] }) : null,
    auth,
    keyboard: null,
    account: null,
    dictionary: null,
    historyApp: null,
    historyKeyboard: null,
  };
}

/** logged in and have account information: To delete the account, you need to apply for a verification code using your account email. This information is required after logging in with a real device. */
function signedInStore() {
  return { ...emptyStore(authFileJson(FAR_FUTURE)), account: accountFileJson() };
}

const contextRef: { current: AppContext | null } = { current: null };
function Probe(): null {
  contextRef.current = useApp();
  return null;
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve();
  });
}

/** Pre-preset the readStore before mounting (set by each tester); after mounting, clear it and start reading the disk and all effects after the ready state. */
async function mount(): Promise<ReactTestRenderer> {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <AppProvider>
        <Probe />
      </AppProvider>,
    );
  });
  await flush();
  return renderer;
}

const FAR_FUTURE = new Date(Date.now() + 3_600_000).toISOString();
const PAST_EXPIRY = '2020-01-01T00:00:00.000Z';

/** Re-login with the same account: After being signed-out, re-link to the same owner—the ownerId is the same but the level has changed. */
async function signInSameOwner(): Promise<void> {
  await act(async () => {
    contextRef.current!.dispatch({
      type: 'signed-in',
      session: { accessToken: 'b'.repeat(40), expiresAt: FAR_FUTURE },
      user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
    });
  });
  await flush();
}

/** Step 1: Apply for a login verification code using the account email for the interface (challenge stored in the Provider memory). */
async function requestDeletionCodeViaContext(): Promise<{ resendAfterSeconds: number }> {
  let result!: { resendAfterSeconds: number };
  await act(async () => {
    result = await contextRef.current!.requestAccountDeletionCode();
  });
  return result;
}

async function signOutViaContext(): Promise<void> {
  await act(async () => {
    await contextRef.current!.signOut();
  });
  await flush();
}

/** Triggered a keyboard voice request and returned its run dummy; the handler stopped at `await run.result`. */
async function startKeyboardRun(
  requestId: string,
  extra: {
    runMode?: 'dictation' | 'command';
    selection?: string;
    writingContext?: { before: string; after: string };
  } = {},
): Promise<FakeVoiceRun> {
  await sendKeyboardEvent({ action: 'start', requestId, ...extra });
  return probes.voiceRuns.at(-1)!;
}

/** A keyboard run event originated from the native system. */
async function sendKeyboardEvent(event: {
  action: string;
  requestId: string;
  [key: string]: unknown;
}): Promise<void> {
  const registrations = probes.runtime.onKeyboardVoiceRequest.mock.calls as unknown as Array<
    [(event: { action: string; requestId: string; ownerId?: string }) => void]
  >;
  const listener = registrations.at(-1)![0];
  await act(async () => {
    listener({ ownerId: OWNER_ID, ...event });
  });
  await flush();
}

beforeEach(() => {
  resetDevlogForTests();
  contextRef.current = null;
  probes.appStateListeners.length = 0;
  probes.voiceRuns.length = 0;
  for (const mock of Object.values(probes.runtime)) mock.mockClear();
  for (const mock of Object.values(probes.api)) mock.mockClear();
  for (const mock of Object.values(probes.purchases)) mock.mockClear();
  probes.purchases.getSnapshot.mockReturnValue({ error: null, status: 'idle' });
  probes.runtime.readStore.mockResolvedValue(emptyStore(null));
  probes.runtime.listPendingAccountDeletions.mockResolvedValue([]);
  probes.runtime.deleteAccountData.mockResolvedValue(undefined);
  probes.runtime.markAccountPendingDeletion.mockResolvedValue(undefined);
  probes.runtime.clearTransient.mockResolvedValue(undefined);
  probes.runtime.getPlatformInfo.mockResolvedValue({ offlineQaFixture: false });
  probes.api.getMe.mockRejectedValue(new Error('offline'));
  probes.api.updatePreferences.mockRejectedValue(new Error('offline'));
  probes.api.deleteSession.mockResolvedValue(undefined);
  probes.api.requestEmailOtp.mockResolvedValue({
    challengeToken: 'deletion-challenge-1',
    resendAfterSeconds: 60,
  });
  probes.api.deleteAccount.mockResolvedValue(undefined);
  probes.api.listDictionaryEntries.mockRejectedValue(new Error('offline'));
});

describe('服务端自动滑窗，本地 expiresAt 仅为签发时快照', () => {
  it('第一轮收费前台 reconciliation 重置全局账号统计，无新购买完成', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    let reconciled!: () => void;
    probes.purchases.refresh.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          reconciled = () => resolve(undefined);
        }),
    );
    await act(async () => {
      for (const listener of [...probes.appStateListeners]) listener('active');
    });
    probes.api.getMe.mockClear();
    await act(async () => {
      reconciled();
    });

    expect(probes.api.getMe).toHaveBeenCalledWith('a'.repeat(40));
    act(() => renderer.unmount());
  });
  it('购买页已离开时仍刷新完成权益，重复完成通知及旧账户回调不重复请求', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    const listener = probes.purchases.subscribe.mock.calls.at(-1)![0];
    probes.api.getMe.mockClear();
    probes.purchases.getSnapshot.mockReturnValue({ error: null, status: 'complete' });
    await act(async () => {
      listener();
      listener();
    });

    expect(probes.api.getMe).toHaveBeenCalledTimes(1);
    expect(probes.api.getMe).toHaveBeenCalledWith('a'.repeat(40));
    await signOutViaContext();
    probes.api.getMe.mockClear();
    probes.purchases.getSnapshot.mockReturnValue({ error: null, status: 'ready' });
    listener();
    probes.purchases.getSnapshot.mockReturnValue({ error: null, status: 'complete' });
    listener();

    expect(probes.api.getMe).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
  it('离线 QA 的已登录种子从不绑定购买身份或刷新商店', async () => {
    probes.runtime.getPlatformInfo.mockResolvedValue({ offlineQaFixture: true });
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();

    expect(contextRef.current?.state.auth).not.toBeNull();
    expect(probes.purchases.setOwner).toHaveBeenCalled();
    expect(probes.purchases.setOwner.mock.calls.every(([owner]) => owner === null)).toBe(true);

    await act(async () => {
      for (const listener of [...probes.appStateListeners]) listener('active');
    });

    expect(probes.purchases.refresh).not.toHaveBeenCalled();
    expect(probes.api.getMe).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('购买身份在登录、登出及回前台按当前会话同步', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(PAST_EXPIRY)));
    const renderer = await mount();

    expect(probes.purchases.setOwner).toHaveBeenCalledWith('a'.repeat(40));
    expect(probes.purchases.refresh).toHaveBeenCalled();
    probes.purchases.refresh.mockClear();
    await act(async () => {
      for (const listener of [...probes.appStateListeners]) listener('active');
    });

    expect(probes.purchases.refresh).toHaveBeenCalled();

    await signOutViaContext();

    expect(probes.purchases.setOwner).toHaveBeenLastCalledWith(null);
    act(() => renderer.unmount());
  });
  it('旧 expiresAt 已过：启动与回前台仍带原 token 请求，网络失败保持登录', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(PAST_EXPIRY)));
    const renderer = await mount();

    expect(contextRef.current?.state.auth).not.toBeNull();
    expect(probes.api.getMe).toHaveBeenCalledWith('a'.repeat(40));
    probes.api.getMe.mockClear();
    await act(async () => {
      for (const listener of [...probes.appStateListeners]) listener('active');
    });
    await flush();

    expect(probes.api.getMe).toHaveBeenCalledWith('a'.repeat(40));
    expect(contextRef.current?.state.auth).not.toBeNull();
    expect(contextRef.current?.state.auth?.session.expiresAt).toBe(PAST_EXPIRY);
    act(() => renderer.unmount());
  });
});

describe('401 裁决的同一出口', () => {
  it('邮箱验证或官网交接取得会话后，首轮 /me 返回 401 时清除凭据并回到未登录态，不保留账户或引导结果', async () => {
    const renderer = await mount();
    const step = contextRef.current!.state.device.onboardingStep;
    probes.api.getMe.mockRejectedValueOnce(new ApiError('expired', 401, 'unauthorized'));
    await signInSameOwner();

    expect(probes.api.getMe).toHaveBeenCalledWith('b'.repeat(40));
    expect(contextRef.current!.state).toMatchObject({
      auth: null,
      account: null,
      ownerId: null,
      preferencesKnown: false,
      device: { onboardingStep: step },
    });
    expect(contextRef.current!.stats).toBeNull();
    expect(probes.runtime.writeAuth).toHaveBeenLastCalledWith(null);
    expect(probes.purchases.setOwner).toHaveBeenLastCalledWith(null);
    act(() => renderer.unmount());
  });

  it('旧会话迟到的 /me 401 不得清除同一账户重新登录后的会话', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    let rejectOld!: (error: unknown) => void;
    probes.api.getMe.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject;
        }),
    );
    const pending = contextRef.current!.refreshStats();
    await signOutViaContext();
    await signInSameOwner();
    await act(async () => {
      rejectOld(new ApiError('expired', 401, 'unauthorized'));
      await pending;
    });

    expect(contextRef.current!.state.auth?.session.accessToken).toBe('b'.repeat(40));
    act(() => renderer.unmount());
  });

  it('当前会话收到明确 reauth 即清除本地登录态', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    await act(async () => {
      expect(
        contextRef.current!.adjudicateSessionError(new ApiError('expired', 401, 'unauthorized')),
      ).toBe(true);
    });
    await flush();

    expect(contextRef.current?.state.auth).toBeNull();
    act(() => renderer.unmount());
  });

  it('非会话错误返回 false 且不动登录态', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();

    expect(contextRef.current!.adjudicateSessionError(new Error('offline'))).toBe(false);
    expect(
      contextRef.current!.adjudicateSessionError(new ApiError('boom', 500, 'internal_error')),
    ).toBe(false);

    await flush();

    expect(contextRef.current?.state.auth).not.toBeNull();
    act(() => renderer.unmount());
  });
});

describe('登出与注销的本地清理不再静默吞错', () => {
  it('登出：会话撤销失败记 Devlog（token 仍在服务端有效），本地清场照常完成', async () => {
    probes.api.deleteSession.mockRejectedValue(new Error('revoke failed'));
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    resetDevlogForTests();
    await act(async () => {
      await contextRef.current!.signOut();
    });

    expect(contextRef.current?.state.auth).toBeNull();
    expect(probes.runtime.clearTransient).toHaveBeenCalled();
    const events = recentDevlog().map((entry) => entry.event);

    expect(events).toContain('auth.sign_out.revoke_failed');
    // Log out without deleting the account directory, without leaving pending deletion marks (log out to unbind).
    expect(probes.runtime.markAccountPendingDeletion).not.toHaveBeenCalled();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('移动端 Google 复验返回后不自动删号，只有最终确认才提交凭证并清理', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const proof = 'p'.repeat(43);
    probes.api.deletionAuth
      .mockResolvedValueOnce({
        kind: 'start',
        authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=test',
      })
      .mockResolvedValueOnce({ kind: 'verified', proof });
    expect(await contextRef.current!.verifyDeletion('google')).toEqual({ kind: 'verified', proof });
    expect(probes.api.deletionAuth).toHaveBeenLastCalledWith('a'.repeat(40), {
      action: 'exchange',
      ticket: 't'.repeat(43),
      verifier: 'v'.repeat(43),
    });
    expect(probes.api.deleteAccount).not.toHaveBeenCalled();
    await act(async () => {
      await contextRef.current!.removeAccount(proof);
    });
    expect(probes.api.deleteAccount).toHaveBeenCalledWith('a'.repeat(40), proof, undefined);
    expect(probes.runtime.deleteAccountData).toHaveBeenCalledWith(OWNER_ID);
    act(() => renderer.unmount());
  });
  it('注销：先持久登记，再清凭据和目录；失败留待本机重试', async () => {
    probes.runtime.deleteAccountData.mockRejectedValue(new Error('dir busy'));
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    resetDevlogForTests();
    await requestDeletionCodeViaContext();
    probes.runtime.writeAuth.mockClear();
    probes.runtime.clearTransient.mockClear();
    await act(async () => {
      await contextRef.current!.removeAccount('123456');
    });

    expect(probes.api.deleteAccount).toHaveBeenCalledWith(
      'a'.repeat(40),
      'deletion-challenge-1',
      '123456',
    );
    expect(contextRef.current?.state.auth).toBeNull();
    expect(probes.runtime.markAccountPendingDeletion).toHaveBeenCalledWith(OWNER_ID);
    expect(probes.runtime.deleteAccountData).toHaveBeenCalledWith(OWNER_ID);
    const confirmOrder = probes.api.deleteAccount.mock.invocationCallOrder[0]!;
    const clearAuthCall = probes.runtime.writeAuth.mock.calls.findIndex(
      ([value]) => value === null,
    );

    expect(clearAuthCall).toBeGreaterThanOrEqual(0);
    const clearAuthOrder = probes.runtime.writeAuth.mock.invocationCallOrder[clearAuthCall]!;
    const markOrder = probes.runtime.markAccountPendingDeletion.mock.invocationCallOrder[0]!;
    const transientOrder = probes.runtime.clearTransient.mock.invocationCallOrder[0]!;
    const deleteOrder = probes.runtime.deleteAccountData.mock.invocationCallOrder[0]!;

    expect(confirmOrder).toBeLessThan(markOrder);
    expect(markOrder).toBeLessThan(clearAuthOrder);
    expect(clearAuthOrder).toBeLessThan(transientOrder);
    expect(transientOrder).toBeLessThan(deleteOrder);
    expect(contextRef.current?.localCleanupStatus).toBe('pending');
    probes.runtime.deleteAccountData.mockResolvedValue(undefined);
    await act(async () => {
      await contextRef.current!.retryLocalCleanup();
    });

    expect(contextRef.current?.localCleanupStatus).toBe('clear');
    expect(probes.runtime.deleteAccountData.mock.calls).toEqual([[OWNER_ID], [OWNER_ID]]);
    expect(probes.api.deleteAccount).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it('待删记录和目录同时写失败时，保留本次进程的本机重试任务', async () => {
    probes.runtime.markAccountPendingDeletion.mockRejectedValueOnce(new Error('disk busy'));
    probes.runtime.deleteAccountData.mockRejectedValueOnce(new Error('dir busy'));
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();
    await act(async () => {
      await contextRef.current!.removeAccount('123456');
    });

    expect(contextRef.current?.localCleanupStatus).toBe('pending');

    await act(async () => {
      await contextRef.current!.retryLocalCleanup();
    });

    expect(contextRef.current?.localCleanupStatus).toBe('clear');
    expect(probes.runtime.markAccountPendingDeletion.mock.calls).toEqual([[OWNER_ID], [OWNER_ID]]);
    expect(probes.runtime.deleteAccountData.mock.calls).toEqual([[OWNER_ID], [OWNER_ID]]);
    expect(probes.api.deleteAccount).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  async function signInOtherAccount() {
    const user = {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'other@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const session = { accessToken: 'b'.repeat(40), expiresAt: FAR_FUTURE };
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(null),
      account: JSON.stringify({ user, preferences: DEFAULT_MY_PREFERENCES }),
    });
    await act(async () => {
      contextRef.current!.dispatch({ type: 'signed-in', user, session });
    });
    await flush();
    return { userId: user.id, session };
  }

  it.each(['换号', '同账号重登'])(
    '登出请求在途时旧凭据先失效并%s，迟到回执不得清理新会话',
    async (mode) => {
      probes.runtime.readStore.mockResolvedValue(signedInStore());
      const renderer = await mount();
      let complete!: () => void;
      probes.api.deleteSession.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            complete = () => resolve(undefined);
          }),
      );
      const pending = contextRef.current!.signOut();
      await act(async () => {
        contextRef.current!.adjudicateSessionError(
          new ApiError('expired', 401, 'unauthorized'),
          'a'.repeat(40),
        );
      });
      if (mode === '换号') await signInOtherAccount();
      else await signInSameOwner();
      probes.runtime.writeAuth.mockClear();
      probes.runtime.clearTransient.mockClear();
      await act(async () => {
        complete();
        await pending;
      });
      await flush();
      expect(contextRef.current!.state.auth?.session.accessToken).toBe('b'.repeat(40));
      expect(probes.runtime.writeAuth).not.toHaveBeenCalled();
      expect(probes.runtime.clearTransient).not.toHaveBeenCalled();
      act(() => renderer.unmount());
    },
  );

  it('A 的注销回执在 B 登录后到达，只删除 A 的本机目录', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();
    let confirmDeletion!: () => void;
    probes.api.deleteAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirmDeletion = () => resolve(undefined);
        }),
    );
    const deletion = contextRef.current!.removeAccount('123456');
    await signOutViaContext();
    const nextAuth = await signInOtherAccount();
    const nextRunCurrent = contextRef.current!.captureRunOwnerStage();
    probes.api.requestEmailOtp.mockResolvedValueOnce({
      challengeToken: 'other-challenge',
      resendAfterSeconds: 60,
    });
    await requestDeletionCodeViaContext();

    expect(JSON.parse(probes.runtime.writeAuth.mock.calls.at(-1)?.[0] ?? 'null')).toEqual(nextAuth);
    probes.runtime.writeAuth.mockClear();
    probes.runtime.clearTransient.mockClear();

    await act(async () => {
      confirmDeletion();
      await deletion;
    });

    expect(contextRef.current!.state.auth).toEqual(nextAuth);
    expect(nextRunCurrent()).toBe(true);
    expect(probes.runtime.writeAuth).not.toHaveBeenCalled();
    expect(probes.runtime.clearTransient).not.toHaveBeenCalled();
    expect(probes.runtime.markAccountPendingDeletion.mock.calls).toEqual([[OWNER_ID]]);
    expect(probes.runtime.deleteAccountData.mock.calls).toEqual([[OWNER_ID]]);

    probes.api.deleteAccount.mockRejectedValueOnce(new ApiError('bad code', 400, 'otp_invalid'));
    await act(async () => {
      await expect(contextRef.current!.removeAccount('000000')).rejects.toMatchObject({
        action: 'fix_input',
      });
    });

    expect(probes.api.deleteAccount).toHaveBeenLastCalledWith(
      nextAuth.session.accessToken,
      'other-challenge',
      '000000',
    );
    act(() => renderer.unmount());
  });

  it('在注销标记落盘期间登录另一账户，跳过迟到的全局临时清理', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();
    let finishMark!: () => void;
    let startMark!: () => void;
    const markStarted = new Promise<void>((resolve) => {
      startMark = resolve;
    });
    probes.runtime.markAccountPendingDeletion.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishMark = () => resolve(undefined);
          startMark();
        }),
    );
    let deletion!: Promise<void>;
    await act(async () => {
      deletion = contextRef.current!.removeAccount('123456');
      await markStarted;
    });
    const nextAuth = await signInOtherAccount();

    await act(async () => {
      finishMark();
      await deletion;
    });

    expect(contextRef.current!.state.auth).toEqual(nextAuth);
    expect(JSON.parse(probes.runtime.writeAuth.mock.calls.at(-1)?.[0] ?? 'null')).toEqual(nextAuth);
    expect(probes.runtime.clearTransient).not.toHaveBeenCalled();
    expect(probes.runtime.deleteAccountData.mock.calls).toEqual([[OWNER_ID]]);
    act(() => renderer.unmount());
  });

  it('注销成功回执丢失后重启，首次查询账号收到已删除回执即登记补删', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    probes.api.getMe.mockRejectedValueOnce(new AccountDeletedError());
    const renderer = await mount();
    await flush();
    expect(contextRef.current!.state.auth).toBeNull();
    expect(probes.runtime.markAccountPendingDeletion).toHaveBeenCalledWith(OWNER_ID);
    expect(probes.runtime.deleteAccountData).toHaveBeenCalledWith(OWNER_ID);
    act(() => renderer.unmount());
  });

  it('原会话已删除回执迟到时不能让新会话退出或登记新账号待删', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const nextAuth = await signInOtherAccount();
    await act(async () => {
      reportSessionRejection(new AccountDeletedError(), 'a'.repeat(40));
    });
    expect(contextRef.current!.state.auth).toEqual(nextAuth);
    expect(probes.runtime.markAccountPendingDeletion).not.toHaveBeenCalled();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('注销被服务端 401 拒绝：按会话失效清登录态，但不落标记、不删本地数据', async () => {
    probes.api.deleteAccount.mockRejectedValue(new ApiError('expired', 401, 'unauthorized'));
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();

    await expect(
      act(async () => {
        await contextRef.current!.removeAccount('123456');
      }),
    ).rejects.toBeInstanceOf(ApiError);

    await flush();

    expect(contextRef.current?.state.auth).toBeNull();
    expect(probes.runtime.markAccountPendingDeletion).not.toHaveBeenCalled();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('注销双重确认：验证码挑战只驻内存、绑定发码当刻的绑定', () => {
  async function expectRestartFlow(run: () => Promise<unknown>): Promise<void> {
    let caught: unknown = null;
    await act(async () => {
      await run().catch((error: unknown) => {
        caught = error;
      });
    });
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).action).toBe('restart_flow');
  }

  it('删号复验用账户邮箱与界面语言发删号邮件，界面只拿到重发倒计时，拿不到 challengeToken', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const result = await requestDeletionCodeViaContext();

    expect(result).toEqual({ resendAfterSeconds: 60 });
    expect(probes.api.requestEmailOtp).toHaveBeenCalledTimes(1);
    const [email, locale, purpose] = probes.api.requestEmailOtp.mock.calls[0]!;

    expect(email).toBe('user@example.com');
    expect(['en-US', 'zh-CN', 'zh-TW']).toContain(locale);
    expect(purpose).toBe('delete_account');
    act(() => renderer.unmount());
  });

  it('没有在途挑战就确认：不打删除 API，按 restart_flow 拒绝，本地数据不动', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    await expectRestartFlow(() => contextRef.current!.removeAccount('123456'));

    expect(probes.api.deleteAccount).not.toHaveBeenCalled();
    expect(contextRef.current?.state.auth).not.toBeNull();
    expect(probes.runtime.markAccountPendingDeletion).not.toHaveBeenCalled();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('otp_invalid 保留挑战：重输正确码用同一枚 token 完成删除，不重新发码', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();
    probes.api.deleteAccount.mockRejectedValueOnce(new ApiError('bad code', 400, 'otp_invalid'));
    let caught: unknown = null;
    await act(async () => {
      await contextRef.current!.removeAccount('111111').catch((error: unknown) => {
        caught = error;
      });
    });

    expect((caught as ApiError).action).toBe('fix_input');
    expect(contextRef.current?.state.auth).not.toBeNull();
    expect(probes.runtime.markAccountPendingDeletion).not.toHaveBeenCalled();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();

    await act(async () => {
      await contextRef.current!.removeAccount('123456');
    });

    expect(probes.api.requestEmailOtp).toHaveBeenCalledTimes(1);
    expect(
      probes.api.deleteAccount.mock.calls.map(([, challengeToken, code]) => [challengeToken, code]),
    ).toEqual([
      ['deletion-challenge-1', '111111'],
      ['deletion-challenge-1', '123456'],
    ]);
    expect(probes.runtime.deleteAccountData).toHaveBeenCalledWith(OWNER_ID);
    act(() => renderer.unmount());
  });

  it('otp_expired 作废挑战后再确认不打 API，重新发删号邮件后以新 token 删除', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();
    probes.api.deleteAccount.mockRejectedValueOnce(new ApiError('expired', 400, 'otp_expired'));
    await expectRestartFlow(() => contextRef.current!.removeAccount('123456'));
    await expectRestartFlow(() => contextRef.current!.removeAccount('123456'));

    expect(probes.api.deleteAccount).toHaveBeenCalledTimes(1);
    expect(contextRef.current?.state.auth).not.toBeNull();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();

    probes.api.requestEmailOtp.mockResolvedValueOnce({
      challengeToken: 'deletion-challenge-2',
      resendAfterSeconds: 60,
    });
    await requestDeletionCodeViaContext();
    expect(probes.api.requestEmailOtp.mock.calls.map(([, , purpose]) => purpose)).toEqual([
      'delete_account',
      'delete_account',
    ]);
    await act(async () => {
      await contextRef.current!.removeAccount('654321');
    });

    expect(probes.api.deleteAccount.mock.calls.at(-1)).toEqual([
      'a'.repeat(40),
      'deletion-challenge-2',
      '654321',
    ]);
    expect(probes.runtime.deleteAccountData).toHaveBeenCalledWith(OWNER_ID);
    act(() => renderer.unmount());
  });

  it('登出再同账户重登：上一绑定的挑战作废，不得拿去兑换', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await requestDeletionCodeViaContext();
    await signOutViaContext();
    await signInSameOwner();
    await expectRestartFlow(() => contextRef.current!.removeAccount('123456'));

    expect(probes.api.deleteAccount).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('发码在途跨越登出与重登：迟到的挑战整体丢弃，新绑定无从兑换', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    let resolveChallenge!: (value: { challengeToken: string; resendAfterSeconds: number }) => void;
    probes.api.requestEmailOtp.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveChallenge = resolve;
        }),
    );
    const pending = contextRef.current!.requestAccountDeletionCode();
    await flush();
    await signOutViaContext();
    await signInSameOwner();
    let caught: unknown = null;
    await act(async () => {
      resolveChallenge({ challengeToken: 'stale-challenge', resendAfterSeconds: 60 });
      await pending.catch((error: unknown) => {
        caught = error;
      });
    });

    expect((caught as ApiError).action).toBe('restart_flow');

    await expectRestartFlow(() => contextRef.current!.removeAccount('123456'));

    expect(probes.api.deleteAccount).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('公开发码接口返回 401（例如代理返回）：失败留在发码步骤，保留当前会话，不提示登录失效', async () => {
    probes.api.requestEmailOtp.mockRejectedValueOnce(new ApiError('proxy', 401, 'unauthorized'));
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    let caught: unknown = null;
    await act(async () => {
      await contextRef.current!.requestAccountDeletionCode().catch((error: unknown) => {
        caught = error;
      });
    });
    await flush();

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('email_undeliverable');
    expect((caught as ApiError).action).not.toBe('reauth');
    expect(contextRef.current?.state.auth?.session.accessToken).toBe('a'.repeat(40));
    act(() => renderer.unmount());
  });

  it('发码 401 后重新发码成功，受保护的注销请求以当前凭据得到 401：仍按会话失效清登录态', async () => {
    probes.api.requestEmailOtp.mockRejectedValueOnce(new ApiError('proxy', 401, 'unauthorized'));
    probes.api.deleteAccount.mockRejectedValue(new ApiError('expired', 401, 'unauthorized'));
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await act(async () => {
      await contextRef.current!.requestAccountDeletionCode().catch(() => undefined);
    });
    expect(contextRef.current?.state.auth).not.toBeNull();
    await requestDeletionCodeViaContext();

    await expect(
      act(async () => {
        await contextRef.current!.removeAccount('123456');
      }),
    ).rejects.toBeInstanceOf(ApiError);
    await flush();

    expect(contextRef.current?.state.auth).toBeNull();
    act(() => renderer.unmount());
  });

  it('challengeToken 从不落盘，也不进 Devlog', async () => {
    const secret = 'deletion-challenge-secret-token';
    probes.api.requestEmailOtp.mockResolvedValue({
      challengeToken: secret,
      resendAfterSeconds: 60,
    });
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    resetDevlogForTests();
    await requestDeletionCodeViaContext();
    probes.api.deleteAccount.mockRejectedValueOnce(new ApiError('bad code', 400, 'otp_invalid'));
    await act(async () => {
      await contextRef.current!.removeAccount('111111').catch(() => undefined);
    });
    await act(async () => {
      await contextRef.current!.removeAccount('123456');
    });
    await flush();

    expect(probes.api.deleteAccount.mock.calls.map(([, challengeToken]) => challengeToken)).toEqual(
      [secret, secret],
    );
    const persisted = [
      probes.runtime.writeAuth,
      probes.runtime.writeAccount,
      probes.runtime.writeDevice,
      probes.runtime.writeDictionary,
      probes.runtime.appendHistory,
      probes.runtime.pruneHistory,
      probes.runtime.markAccountPendingDeletion,
    ].flatMap((mock) => (mock.mock.calls as unknown as unknown[][]).flat());

    expect(JSON.stringify(persisted)).not.toContain(secret);
    expect(JSON.stringify(recentDevlog())).not.toContain(secret);
    act(() => renderer.unmount());
  });
});

it('键盘语音仅处理当前设备已同意账户的请求，缺失归属的旧请求也不重放', async () => {
  const signedIn = signedInStore();
  probes.runtime.readStore.mockResolvedValue({
    ...signedIn,
    device: JSON.stringify({ consentOwnerIds: ['another-owner'] }),
  });
  const renderer = await mount();

  await sendKeyboardEvent({ action: 'start', requestId: 'kb-before-consent' });
  await sendKeyboardEvent({ action: 'commit', requestId: 'kb-before-consent' });

  expect(probes.voiceRuns).toHaveLength(0);
  expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
    'kb-before-consent',
    '',
    null,
  );

  act(() =>
    contextRef.current!.dispatch({ type: 'patch-device', patch: { consentOwnerIds: [OWNER_ID] } }),
  );
  await sendKeyboardEvent({ action: 'start', requestId: 'kb-old-owner', ownerId: 'another-owner' });
  await sendKeyboardEvent({ action: 'start', requestId: 'kb-legacy', ownerId: undefined });

  expect(probes.voiceRuns).toHaveLength(0);

  const admitted = await startKeyboardRun('kb-current-owner');

  expect(admitted.prepare).toHaveBeenCalledOnce();

  await sendKeyboardEvent({
    action: 'commit',
    requestId: 'kb-current-owner',
    ownerId: 'another-owner',
  });

  expect(admitted.confirm).not.toHaveBeenCalled();

  await sendKeyboardEvent({ action: 'commit', requestId: 'kb-current-owner' });

  expect(admitted.confirm).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});

it('iOS 主 App 每次录音离开 idle 只检查一次版本', async () => {
  probes.runtime.readStore.mockResolvedValue(signedInStore());
  const renderer = await mount();
  contextRef.current!.createVoiceRun(() => undefined);
  const run = probes.voiceRuns.at(-1)!;
  probes.api.checkPolicy.mockClear();
  for (const [phase, count] of [
    ['idle', 0],
    ['preparing', 1],
    ['sustained', 1],
    ['idle', 1],
    ['preparing', 2],
  ] as const) {
    await act(async () =>
      run.emitSnapshot({
        phase,
        serverRunId: null,
        outcome: null,
        committedText: '',
        liveText: '',
        partialText: '',
        sentences: [],
        error: null,
      }),
    );
    expect(probes.api.checkPolicy).toHaveBeenCalledTimes(count);
  }

  expect(probes.api.checkPolicy).toHaveBeenCalledWith('auto');
  act(() => renderer.unmount());
});

describe('键盘服务端身份交接', () => {
  it.each([
    ['quota_exhausted', true],
    ['client_unsupported', true],
    ['otp_expired', true],
    ['upstream_unavailable', false],
  ] as const)('键盘失败 %s 保留真实文案并按契约行动声明打开入口', async (code, opensApp) => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const run = await startKeyboardRun(`kb-failure-${code}`);
    await act(async () => run.rejectResult(new ApiError('服务端诊断不应上屏', 403, code)));
    await flush();
    const call = (
      probes.runtime.completeKeyboardVoiceRequest.mock.calls as unknown as unknown[][]
    ).find(([id]) => id === `kb-failure-${code}`);

    expect(call).toBeDefined();
    expect(call?.[1]).toBe('');
    expect(call?.[2]).not.toContain('服务端诊断');
    const failureReason =
      code === 'quota_exhausted'
        ? 'quota_exhausted'
        : code === 'upstream_unavailable'
          ? 'service_unavailable'
          : 'unknown';
    expect(call?.[3]).toHaveProperty('failureReason', failureReason);
    if (opensApp)
      expect(call?.[3]).toEqual({
        failureReason,
        recoveryAction: code === 'quota_exhausted' ? 'upgrade_pro' : 'open_app',
      });
    else expect(call?.[3]).not.toHaveProperty('recoveryAction');
    act(() => renderer.unmount());
  });

  it('终态前将票据 ID 交给原生信箱，换票覆盖且失败仍携带', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const run = await startKeyboardRun('kb-identity');
    for (const [phase, serverRunId] of [
      ['preparing', null],
      ['sustained', 'server-1'],
      ['failed', 'server-2'],
    ] as const) {
      await act(async () =>
        run.emitSnapshot({
          phase,
          serverRunId,
          outcome: null,
          committedText: '',
          liveText: '',
          partialText: '',
          sentences: [],
          error: null,
        }),
      );
      expect(probes.runtime.updateKeyboardVoiceRequest).toHaveBeenLastCalledWith(
        'kb-identity',
        phase,
        serverRunId,
      );
    }
    act(() => renderer.unmount());
  });
});

describe('指令 run 的历史详情', () => {
  it.each([
    [new NoResponseError('private', true), 'timeout'],
    [new ApiError('private', 400, 'command_instruction_unclear'), 'command_failed'],
    [new ApiError('private', 429, 'quota_exhausted'), 'quota_exhausted'],
  ] as const)(
    'passes a structured rewrite failure to the keyboard for %s',
    async (error, reason) => {
      probes.runtime.readStore.mockResolvedValue(signedInStore());
      const renderer = await mount();
      probes.api.executeCommand.mockRejectedValueOnce(error);
      const run = await startKeyboardRun('kb-rewrite-failure', { runMode: 'command' });
      await act(async () => {
        run.resolveResult({
          outcome: 'succeeded',
          runId: 'run-command-1',
          refinedText: 'Rewrite',
          sentences: [{ rawText: 'Rewrite' }],
          durationMs: 1500,
          detectedLanguage: null,
          wordCount: 1,
        });
      });
      await flush();
      expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
        'kb-rewrite-failure',
        '',
        expect.not.stringContaining('private'),
        expect.objectContaining({ failureReason: reason }),
      );
      act(() => renderer.unmount());
    },
  );

  it('口述指令随结果元数据交给键盘写进指令详情，不进替换正文', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    probes.api.executeCommand.mockResolvedValueOnce({
      text: 'Meeting at 3 pm',
      wordCount: 4,
      delivery: 'replace',
    } as never);
    const run = await startKeyboardRun('kb-command-1', {
      runMode: 'command',
      selection: '明天三点开会',
    });
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-command-1',
        refinedText: '翻译成英文。',
        // The client's stable transcript wins over a differing server final text (same rule on every client).
        transcript: ' 翻译成英文 ',
        sentences: [{ rawText: '翻译成英文。' }],
        durationMs: 1500,
        detectedLanguage: null,
        wordCount: 5,
      });
    });
    await flush();
    await flush();

    expect(probes.api.executeCommand).toHaveBeenCalledWith(
      'a'.repeat(40),
      expect.objectContaining({
        text: '明天三点开会',
        instruction: '翻译成英文',
      }),
      expect.any(AbortSignal),
    );
    expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
      'kb-command-1',
      'Meeting at 3 pm',
      null,
      expect.objectContaining({ wordCount: 4, instruction: '翻译成英文' }),
    );
    act(() => renderer.unmount());
  });

  it('指令 run 在写作请求返回前保持整理中，不提前进入成功', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const run = await startKeyboardRun('kb-command-phase', { runMode: 'command' });
    await act(async () =>
      run.emitSnapshot({
        phase: 'succeeded',
        serverRunId: 'server-1',
        outcome: null,
        committedText: '',
        liveText: '',
        partialText: '',
        sentences: [],
        error: null,
      }),
    );
    expect(probes.runtime.updateKeyboardVoiceRequest).toHaveBeenLastCalledWith(
      'kb-command-phase',
      'refining',
      'server-1',
    );
    act(() => renderer.unmount());
  });

  it.each(['before-transcript', 'late-success', 'late-error'] as const)(
    '取消指令后只交付空终态（%s）',
    async (timing) => {
      probes.runtime.readStore.mockResolvedValue(signedInStore());
      const renderer = await mount();
      let resolveCommand!: (result: { text: string; wordCount: number }) => void;
      let rejectCommand!: (error: Error) => void;
      if (timing !== 'before-transcript') {
        probes.api.executeCommand.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              resolveCommand = resolve;
              rejectCommand = reject;
            }),
        );
      }
      const requestId = 'kb-command-cancel';
      const run = await startKeyboardRun(requestId, { runMode: 'command' });
      const finishTranscript = () =>
        act(async () => {
          run.resolveResult({
            outcome: 'succeeded',
            runId: 'run-command-cancel',
            refinedText: '写一句问候',
            sentences: [{ rawText: '写一句问候' }],
            durationMs: 800,
            detectedLanguage: null,
            wordCount: 5,
          });
        });

      if (timing !== 'before-transcript') await finishTranscript();
      const signal = probes.api.executeCommand.mock.calls[0]?.[2];
      if (timing !== 'before-transcript') expect(signal?.aborted).toBe(false);
      await sendKeyboardEvent({ action: 'cancel', requestId });
      if (timing === 'before-transcript') {
        await finishTranscript();
        expect(probes.api.executeCommand).not.toHaveBeenCalled();
      } else {
        expect(signal?.aborted).toBe(true);
        await act(async () => {
          if (timing === 'late-success') resolveCommand({ text: '迟到正文', wordCount: 4 });
          else rejectCommand(new Error('HTTP aborted'));
        });
      }

      expect(probes.runtime.completeKeyboardVoiceRequest.mock.calls).toEqual([
        [requestId, '', null],
      ]);
      expect(probes.runtime.updateKeyboardVoiceRequest).not.toHaveBeenCalledWith(
        requestId,
        'failed',
      );
      act(() => renderer.unmount());
    },
  );

  it('口述 run 的元数据不带指令', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const run = await startKeyboardRun('kb-dictation-1');
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-dictation-1',
        refinedText: '明天三点开会。',
        sentences: [{ rawText: '明天三点开会' }],
        durationMs: 1500,
        detectedLanguage: 'zh',
        wordCount: 6,
      });
    });
    await flush();
    await flush();
    const call = (
      probes.runtime.completeKeyboardVoiceRequest.mock.calls as unknown as unknown[][]
    ).find(([id]) => id === 'kb-dictation-1');

    expect(call?.[1]).toBe('明天三点开会。');
    expect(call?.[3]).not.toHaveProperty('instruction');
    act(() => renderer.unmount());
  });
});

describe('口述原文随结果元数据交给键盘', () => {
  const metadataOf = (requestId: string) =>
    (probes.runtime.completeKeyboardVoiceRequest.mock.calls as unknown as unknown[][]).find(
      ([id]) => id === requestId,
    )?.[3];

  it('口述 run 取得原文时元数据带 transcript，正文仍是成稿；取不到时不带该字段', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const withTranscript = await startKeyboardRun('kb-transcript-1');
    await act(async () => {
      withTranscript.resolveResult({
        outcome: 'succeeded',
        runId: 'run-transcript-1',
        refinedText: '明天三点开会。',
        transcript: '嗯明天三点开会',
        sentences: [{ rawText: '明天三点开会' }],
        durationMs: 1500,
        detectedLanguage: 'zh',
        wordCount: 6,
      });
    });
    await flush();
    await flush();

    expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
      'kb-transcript-1',
      '明天三点开会。',
      null,
      expect.objectContaining({ transcript: '嗯明天三点开会', wordCount: 6 }),
    );

    const without = await startKeyboardRun('kb-transcript-2');
    await act(async () => {
      without.resolveResult({
        outcome: 'succeeded',
        runId: 'run-transcript-2',
        refinedText: '没有原文。',
        sentences: [{ rawText: '没有原文' }],
        durationMs: 900,
        detectedLanguage: 'zh',
        wordCount: 4,
      });
    });
    await flush();
    await flush();

    expect(metadataOf('kb-transcript-2')).toBeDefined();
    expect(metadataOf('kb-transcript-2')).not.toHaveProperty('transcript');
    act(() => renderer.unmount());
  });

  it('ASR 诊断随成功、无语音与失败的结果一并交给键盘，供其 run 终态事件上报', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const asrDiagnostics = {
      realtimeAsrResult: 'timeout',
      realtimeAsrFailureStep: 'grant',
      fileAsrWaitMs: 1200,
      fileAsrResult: 'succeeded',
      fileAsrFailureStep: null,
    };
    const succeeded = await startKeyboardRun('kb-asr-1');
    succeeded.asrDiagnostics = asrDiagnostics;
    await act(async () => {
      succeeded.resolveResult({
        outcome: 'succeeded',
        runId: 'run-asr-1',
        refinedText: '文件全文。',
        sentences: [{ rawText: '文件全文' }],
        durationMs: 900,
        detectedLanguage: 'zh',
        wordCount: 4,
      });
    });
    await flush();
    await flush();

    expect(metadataOf('kb-asr-1')).toMatchObject({ asrDiagnostics });

    const empty = await startKeyboardRun('kb-asr-2');
    empty.asrDiagnostics = { realtimeAsrResult: 'empty', realtimeAsrFailureStep: null };
    await act(async () => {
      empty.resolveResult({ outcome: 'no-speech', runId: 'run-asr-2', durationMs: 900 });
    });
    await flush();

    expect(metadataOf('kb-asr-2')).toEqual({
      asrDiagnostics: { realtimeAsrResult: 'empty', realtimeAsrFailureStep: null },
    });

    const failed = await startKeyboardRun('kb-asr-3');
    failed.asrDiagnostics = { realtimeAsrResult: 'error', realtimeAsrFailureStep: 'connect' };
    await act(async () => {
      failed.rejectResult(new Error('offline'));
    });
    await flush();

    expect(metadataOf('kb-asr-3')).toMatchObject({
      asrDiagnostics: { realtimeAsrResult: 'error', realtimeAsrFailureStep: 'connect' },
    });
    act(() => renderer.unmount());
  });

  it('指令 run 的 transcript 是口述指令的原始识别，不是模型结果', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    probes.api.executeCommand.mockResolvedValueOnce({
      text: 'Meeting at 3 pm',
      wordCount: 4,
      delivery: 'replace',
    } as never);
    const run = await startKeyboardRun('kb-transcript-command', {
      runMode: 'command',
      selection: '明天三点开会',
    });
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-transcript-command',
        refinedText: '翻译成英文。',
        transcript: ' 翻译成英文 ',
        sentences: [{ rawText: ' 翻译成英文 ' }],
        durationMs: 1500,
        detectedLanguage: null,
        wordCount: 5,
      });
    });
    await flush();
    await flush();

    expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
      'kb-transcript-command',
      'Meeting at 3 pm',
      null,
      expect.objectContaining({ instruction: '翻译成英文', transcript: ' 翻译成英文 ' }),
    );
    act(() => renderer.unmount());
  });
});

describe('写作指令与翻译 run', () => {
  it('「帮我写」无选区：以 writing 语义发空素材，回执的交付意图随元数据交给键盘', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    probes.api.executeCommand.mockResolvedValueOnce({
      text: '周五见，谢谢！',
      wordCount: 6,
      delivery: 'insert',
    } as never);
    const renderer = await mount();
    const writingContext = { before: '会议结束。', after: '阿桃' };
    const run = await startKeyboardRun('kb-write-1', { runMode: 'command', writingContext });
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-write-1',
        refinedText: '写一句周五见的回复',
        sentences: [{ rawText: '写一句周五见的回复' }],
        durationMs: 1500,
        detectedLanguage: null,
        wordCount: 9,
      });
    });
    await flush();
    await flush();

    expect(probes.api.executeCommand).toHaveBeenCalledWith(
      'a'.repeat(40),
      expect.objectContaining({
        text: '',
        semantics: 'writing',
        context: writingContext,
        instruction: '写一句周五见的回复',
      }),
      expect.any(AbortSignal),
    );
    expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
      'kb-write-1',
      '周五见，谢谢！',
      null,
      expect.objectContaining({ delivery: 'insert', instruction: '写一句周五见的回复' }),
    );
    act(() => renderer.unmount());
  });

  it.each([
    ['en-US', 'Service temporarily unavailable. Try again later.'],
    ['zh-CN', '服务暂时不可用，请稍后重试'],
  ] as const)('回执没带交付意图时向键盘报告失败（%s）', async (locale, message) => {
    probes.runtime.readStore.mockResolvedValue({
      ...signedInStore(),
      device: JSON.stringify({ consentOwnerIds: [OWNER_ID], localeOverride: locale }),
    });
    const renderer = await mount();
    const run = await startKeyboardRun('kb-write-2', {
      runMode: 'command',
      selection: '明天三点开会',
    });
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-write-2',
        refinedText: '翻译成英文',
        sentences: [{ rawText: '翻译成英文' }],
        durationMs: 900,
        detectedLanguage: null,
        wordCount: 5,
      });
    });
    await flush();
    await flush();
    const call = (
      probes.runtime.completeKeyboardVoiceRequest.mock.calls as unknown as unknown[][]
    ).find(([id]) => id === 'kb-write-2');

    expect(call?.slice(1, 3)).toEqual(['', message]);
    act(() => renderer.unmount());
  });

  it('翻译：commit 带的目标语言交给语音任务、记为账户上次选择，并随结果元数据带回；原话恢复标成 raw_recovery', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...signedInStore(),
      account: accountFileJson('30d', {
        translationLanguages: ['en-US', 'ja'],
        lastTranslationLanguage: 'en-US',
      }),
    });
    const renderer = await mount();
    const run = await startKeyboardRun('kb-translate-1');
    await sendKeyboardEvent({
      action: 'commit',
      requestId: 'kb-translate-1',
      confirmedAtTicks: '42',
      outputLanguage: 'ja',
    });

    expect(run.confirm).toHaveBeenCalledWith('42', 'ja');
    expect(probes.api.updatePreferences).toHaveBeenCalledWith('a'.repeat(40), {
      lastTranslationLanguage: 'ja',
    });
    expect(contextRef.current!.state.account?.preferences?.lastTranslationLanguage).toBe('ja');
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-translate-1',
        refinedText: '明天三点开会',
        rawRecovery: true,
        sentences: [{ rawText: '明天三点开会' }],
        durationMs: 1200,
        detectedLanguage: 'zh',
        wordCount: 6,
      });
    });
    await flush();
    await flush();

    expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
      'kb-translate-1',
      '明天三点开会',
      null,
      expect.objectContaining({ outputLanguage: 'ja', quality: 'raw_recovery' }),
    );
    act(() => renderer.unmount());
  });

  it('普通口述的 commit 不带目标语言：不写上次选择，元数据不带翻译字段；已是上次选择时也不重复写', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...signedInStore(),
      account: accountFileJson('30d', {
        translationLanguages: ['en-US'],
        lastTranslationLanguage: 'en-US',
      }),
    });
    const renderer = await mount();
    const run = await startKeyboardRun('kb-plain-1');
    await sendKeyboardEvent({ action: 'commit', requestId: 'kb-plain-1', confirmedAtTicks: '7' });

    expect(run.confirm).toHaveBeenCalledWith('7', null);
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-plain-1',
        refinedText: '好的。',
        sentences: [{ rawText: '好的' }],
        durationMs: 500,
        detectedLanguage: 'zh',
        wordCount: 2,
      });
    });
    await flush();
    await flush();
    const call = (
      probes.runtime.completeKeyboardVoiceRequest.mock.calls as unknown as unknown[][]
    ).find(([id]) => id === 'kb-plain-1');

    expect(call?.[3]).not.toHaveProperty('outputLanguage');
    const same = await startKeyboardRun('kb-translate-2');
    await sendKeyboardEvent({
      action: 'commit',
      requestId: 'kb-translate-2',
      confirmedAtTicks: '9',
      outputLanguage: 'en-US',
    });

    expect(same.confirm).toHaveBeenCalledWith('9', 'en-US');
    expect(probes.api.updatePreferences).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

/** The guided exercise only recognizes the successful final state of the run on the keyboard: Both ends converge to the same subscription. */
describe('键盘 run 成功交付的放行信号', () => {
  const succeeded = (refinedText: string) => ({
    outcome: 'succeeded',
    runId: 'run-1',
    refinedText,
    sentences: [{ rawText: refinedText }],
    durationMs: 1500,
    detectedLanguage: 'zh',
    wordCount: 4,
  });

  it('iOS：主 App 把终稿交给键盘后按 run 模式通知；失败不通知', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const modes: string[] = [];
    const stop = contextRef.current!.onKeyboardRunSucceeded((mode) => modes.push(mode));

    const dictation = await startKeyboardRun('kb-practice-1');
    await act(async () => {
      dictation.resolveResult(succeeded('明天三点开会。'));
    });
    await flush();
    await flush();
    probes.api.executeCommand.mockResolvedValueOnce({
      text: 'Meeting at 3 pm',
      wordCount: 4,
      delivery: 'replace',
    } as never);
    const command = await startKeyboardRun('kb-practice-2', {
      runMode: 'command',
      selection: '明天三点开会',
    });
    await act(async () => {
      command.resolveResult(succeeded('翻译成英文'));
    });
    await flush();
    await flush();
    const failed = await startKeyboardRun('kb-practice-3');
    await act(async () => {
      failed.rejectResult(new Error('boom'));
    });
    await flush();

    expect(modes).toEqual(['dictation', 'command']);

    stop();
    const later = await startKeyboardRun('kb-practice-4');
    await act(async () => {
      later.resolveResult(succeeded('再说一句。'));
    });
    await flush();
    await flush();

    expect(modes).toEqual(['dictation', 'command']);
    act(() => renderer.unmount());
  });

  it('Android：ready 之后才订阅原生写入事件，并转给同一组订阅者', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const [voiceOrder] = probes.runtime.onKeyboardVoiceRequest.mock.invocationCallOrder;
    const [insertedOrder] = probes.runtime.onKeyboardRunInserted.mock.invocationCallOrder;

    expect(voiceOrder!).toBeLessThan(insertedOrder!);
    const modes: string[] = [];
    contextRef.current!.onKeyboardRunSucceeded((mode) => modes.push(mode));
    const native = probes.runtime.onKeyboardRunInserted.mock.calls.at(-1)![0];
    act(() => native('command'));

    expect(modes).toEqual(['command']);
    act(() => renderer.unmount());
  });
});

describe('键盘跳转：原生事件订阅时机与品牌页上限', () => {
  it('ready 之前不订阅任何原生事件，开录请求是第一个订阅者', async () => {
    // The persistent recording request is replayed as soon as the first subscription occurs and is recorded as sent; any subscription occurring earlier than it will cause the request to be lost without anyone receiving it.
    // "Any" subscriptions are listed on the list, not individually named: new subscriptions will be included in the list, and cannot be excluded.
    const subscriptions = Object.entries(probes.runtime).filter(([name]) => /^on[A-Z]/.test(name));
    let resolveStore!: (value: unknown) => void;
    probes.runtime.readStore.mockReturnValue(
      new Promise((resolve) => {
        resolveStore = resolve;
      }),
    );
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <AppProvider>
          <Probe />
        </AppProvider>,
      );
    });
    for (const [name, subscribe] of subscriptions) {
      expect(subscribe, `${name} 在 ready 之前订阅`).not.toHaveBeenCalled();
    }
    await act(async () => {
      resolveStore(signedInStore());
    });
    await flush();
    const [voiceOrder] = probes.runtime.onKeyboardVoiceRequest.mock.invocationCallOrder;

    expect(voiceOrder).toBeDefined();
    for (const [name, subscribe] of subscriptions) {
      if (name === 'onKeyboardVoiceRequest') continue;
      const [order] = subscribe.mock.invocationCallOrder;
      if (order !== undefined) expect(voiceOrder!, `${name} 先于开录请求订阅`).toBeLessThan(order);
    }
    act(() => renderer.unmount());
  });

  it('回程结果决定品牌页还是引导；结果迟迟不到时品牌页换成引导', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await startKeyboardRun('kb-handoff');

      expect(contextRef.current!.keyboardVoiceSession).toMatchObject({
        requestId: 'kb-handoff',
        handoff: 'pending',
      });
      const handoffListener = (
        probes.runtime.onKeyboardHandoff.mock.calls.at(-1) as unknown as [
          (event: { returned: boolean; requestId?: string }) => void,
        ]
      )[0];
      act(() => handoffListener({ returned: true, requestId: 'kb-handoff' }));

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('returned');

      await startKeyboardRun('kb-stuck');

      expect(contextRef.current!.keyboardVoiceSession).toMatchObject({
        requestId: 'kb-stuck',
        handoff: 'pending',
      });
      act(() => {
        vi.advanceTimersByTime(5_000);
      });

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('guide');
    } finally {
      vi.useRealTimers();
    }
    act(() => renderer.unmount());
  });

  it('键盘写完历史行即通知：主 App 在前台时当场重读，不必等回到前台；在后台时留给回前台那次', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const { AppState } = await import('react-native');
    const notify = (
      probes.runtime.onKeyboardHistoryChanged.mock.calls.at(-1) as unknown as [() => void]
    )[0];
    try {
      (AppState as { currentState: string }).currentState = 'active';
      const reads = probes.runtime.readStore.mock.calls.length;
      probes.api.getMe.mockClear();
      await act(async () => {
        notify();
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      });

      expect(probes.runtime.readStore.mock.calls.length).toBeGreaterThan(reads);
      // The keyboard run used words: the home stats are fetched again (HarmonyOS runs dictation in the keyboard).
      expect(probes.api.getMe).toHaveBeenCalledTimes(1);

      (AppState as { currentState: string }).currentState = 'background';
      const idle = probes.runtime.readStore.mock.calls.length;
      probes.api.getMe.mockClear();
      await act(async () => {
        notify();
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      });

      expect(probes.runtime.readStore.mock.calls.length).toBe(idle);
      expect(probes.api.getMe).not.toHaveBeenCalled();
    } finally {
      (AppState as { currentState: string }).currentState = 'active';
    }
    act(() => renderer.unmount());
  });

  it('宿主就是主 App 自己（在自家输入框里用 Pressay 键盘）：不出品牌页与滑回引导，迟到的回程失败也不弹', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const { AppState } = await import('react-native');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // Jump in with your own identity.
      await sendKeyboardEvent({ action: 'start', requestId: 'kb-self', hostKind: 'self' });

      expect(contextRef.current!.keyboardVoiceSession).toMatchObject({
        requestId: 'kb-self',
        handoff: 'returned',
        selfHosted: true,
      });
      const handoffListener = (
        probes.runtime.onKeyboardHandoff.mock.calls.at(-1) as unknown as [
          (event: { returned: boolean; requestId?: string }) => void,
        ]
      )[0];
      act(() => handoffListener({ returned: false, requestId: 'kb-self' }));
      act(() => {
        vi.advanceTimersByTime(5_000);
      });

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('returned');

      // The host app is running in the foreground without any redirects: The keyboard must be in the foreground app, which is also the same case.
      (AppState as { currentState: string }).currentState = 'active';
      await sendKeyboardEvent({ action: 'start', requestId: 'kb-foreground', hostKind: 'unknown' });

      expect(contextRef.current!.keyboardVoiceSession).toMatchObject({
        requestId: 'kb-foreground',
        handoff: 'returned',
        selfHosted: true,
      });

      // Other apps jump to the brand page as usual.
      await sendKeyboardEvent({ action: 'start', requestId: 'kb-other', hostKind: 'other' });

      expect(contextRef.current!.keyboardVoiceSession).toMatchObject({
        requestId: 'kb-other',
        handoff: 'pending',
        selfHosted: false,
      });
    } finally {
      vi.useRealTimers();
    }
    act(() => renderer.unmount());
  });

  it('主 App 退到后台即撤下引导，手动回来不再弹；后台才到的回程失败也不弹', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const { AppState } = await import('react-native');
    const emitAppState = (next: string) =>
      act(() => {
        for (const listener of [...probes.appStateListeners]) listener(next);
      });
    try {
      await startKeyboardRun('kb-guide');
      const handoffListener = (
        probes.runtime.onKeyboardHandoff.mock.calls.at(-1) as unknown as [
          (event: { returned: boolean; requestId?: string }) => void,
        ]
      )[0];
      act(() => handoffListener({ returned: false, requestId: 'kb-guide' }));

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('guide');
      // User guides themselves to slide back to the host, then manually return to the host app: only the homepage is visible.
      emitAppState('background');

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('returned');
      emitAppState('active');

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('returned');

      await startKeyboardRun('kb-late');
      const lateListener = (
        probes.runtime.onKeyboardHandoff.mock.calls.at(-1) as unknown as [
          (event: { returned: boolean; requestId?: string }) => void,
        ]
      )[0];
      (AppState as { currentState: string }).currentState = 'background';
      act(() => lateListener({ returned: false, requestId: 'kb-late' }));

      expect(contextRef.current!.keyboardVoiceSession?.handoff).toBe('returned');
    } finally {
      (AppState as { currentState: string }).currentState = 'active';
    }
    act(() => renderer.unmount());
  });
});

describe('绑定解除即作废在途语音 run', () => {
  it('登出 cancel 全部在途 run：键盘侧与屏幕侧一并中止', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    contextRef.current!.createVoiceRun(() => undefined);
    const screenRun = probes.voiceRuns.at(-1)!;
    const keyboardRun = await startKeyboardRun('kb-cancel-1');
    await signOutViaContext();

    expect(screenRun.cancel).toHaveBeenCalled();
    expect(keyboardRun.cancel).toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('同账户重登后旧键盘 run 的终态被丢弃：不驱动词典收尾与同步（run 创建即暂存起点）', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    const run = await startKeyboardRun('kb-stale-1');
    await signOutViaContext();
    await signInSameOwner();
    probes.api.listDictionaryEntries.mockClear();
    probes.runtime.writeDictionary.mockClear();
    // Simulated cancelation failed in a race condition, but the final state was still reached: ownerId exactly matches the new owner, and only a generation can block it.
    await act(async () => {
      run.resolveResult({
        outcome: 'succeeded',
        runId: 'run-stale-1',
        refinedText: '旧账户正文',
        durationMs: 1200,
        detectedLanguage: null,
        wordCount: 4,
      });
    });
    await flush();
    await flush();

    expect(probes.api.listDictionaryEntries).not.toHaveBeenCalled();
    expect(probes.runtime.writeDictionary).not.toHaveBeenCalled();
    expect(probes.runtime.appendHistory).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('已取消的键盘 run 不再开录', () => {
  it('取消落在开录处理的异步等待期间：不创建 run、不开麦，取消照常收尾', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    const registrations = probes.runtime.onKeyboardVoiceRequest.mock.calls as unknown as Array<
      [(event: { action: string; requestId: string; ownerId?: string }) => void]
    >;
    const listener = registrations.at(-1)![0];
    // The first wait in the recording processing is to reread the disk: suspend it, and let the keyboard's cancel key fall precisely during this interval.
    let releaseRead!: () => void;
    probes.runtime.readStore.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRead = () => resolve(emptyStore(authFileJson(FAR_FUTURE)));
        }),
    );
    const runsBefore = probes.voiceRuns.length;
    await act(async () => {
      listener({ action: 'start', requestId: 'kb-cancel-race-1', ownerId: OWNER_ID });
    });
    await act(async () => {
      listener({ action: 'cancel', requestId: 'kb-cancel-race-1' });
    });
    await flush();
    await act(async () => {
      releaseRead();
    });
    await flush();

    expect(probes.voiceRuns.length).toBe(runsBefore);
    expect(probes.runtime.completeKeyboardVoiceRequest).toHaveBeenCalledWith(
      'kb-cancel-race-1',
      '',
      null,
    );
    expect(probes.runtime.updateKeyboardVoiceRequest).not.toHaveBeenCalledWith(
      'kb-cancel-race-1',
      'preparing',
    );
    expect(contextRef.current?.keyboardVoiceSession).toBeNull();
    act(() => renderer.unmount());
  });
});

describe('账户级异步落地跨同账户重登整体作废', () => {
  it('历史压缩闭包跨重登作废：登出前捕获的保留期不驱动删除（J-02）', async () => {
    const oldLine = JSON.stringify({
      id: 'old-1',
      status: 'inserted',
      text: '旧正文',
      appName: null,
      detectedLanguage: null,
      durationMs: 1000,
      wordCount: 2,
      createdAt: '2020-01-01T00:00:00.000Z',
    });
    const store = {
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      historyApp: `${oldLine}\n`,
    };
    let resolveCompactionRead!: (value: unknown) => void;
    let readCalls = 0;
    probes.runtime.readStore.mockImplementation(async () => {
      readCalls += 1;
      // Second reading from compressed closure: Suspend, allow logout and relogin during the closure's read operation.
      if (readCalls === 2)
        return new Promise((resolve) => {
          resolveCompactionRead = resolve;
        });
      // The fourth round of compression after reinstallation: This round is a legitimate action, with the suspension used to isolate the assertion.
      if (readCalls >= 4) return new Promise(() => undefined);
      return store;
    });
    const renderer = await mount();

    expect(readCalls).toBe(2);
    await signOutViaContext();
    await signInSameOwner();
    await act(async () => {
      resolveCompactionRead(store);
    });
    await flush();
    await flush();
    // Compressed Irrevocably: The level has changed (relogin as the same account). This time, the compression is completely abandoned, and no log will be rewritten.
    expect(probes.runtime.pruneHistory).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('偏好 PATCH 回执跨重登不回内存：本地偏好不被旧回执覆盖（J-03）', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    let resolvePatch!: (value: unknown) => void;
    probes.api.updatePreferences.mockImplementationOnce(
      (() =>
        new Promise((resolve) => {
          resolvePatch = resolve;
        })) as never,
    );
    const patched = contextRef
      .current!.updatePreferences({ historyRetention: 'forever' })
      .catch(() => undefined);
    await flush();
    await signOutViaContext();
    await signInSameOwner();
    await act(async () => {
      resolvePatch({ ...DEFAULT_MY_PREFERENCES, historyRetention: 'forever' });
    });
    await flush();
    await patched;
    // The preference for loading from disk after re-login is authoritative: the receipts of in-transit PATCHs belong to the previous generation, and are discarded entirely.
    expect(contextRef.current!.state.account?.preferences?.historyRetention).toBe('30d');
    act(() => renderer.unmount());
  });

  it('/v1/me 回执跨重登不回内存：stats 与 account 缓存不被旧回执覆盖（J-04）', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    let resolveMe!: (value: unknown) => void;
    probes.api.getMe.mockImplementationOnce(
      (() =>
        new Promise((resolve) => {
          resolveMe = resolve;
        })) as never,
    );
    const statsPromise = contextRef.current!.refreshStats();
    await signOutViaContext();
    await signInSameOwner();
    probes.runtime.writeAccount.mockClear();
    await act(async () => {
      resolveMe({
        user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
        preferences: { ...DEFAULT_MY_PREFERENCES, historyRetention: 'forever' },
        quota: null,
      });
    });
    await flush();

    expect(await statsPromise).toBeNull();
    expect(contextRef.current!.stats).toBeNull();
    expect(contextRef.current!.state.account?.preferences?.historyRetention).toBe('30d');
    expect(probes.runtime.writeAccount).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('启动补删注销孤儿目录', () => {
  it('重启时凭已确认标记忽略残留会话，清理失败后提示本机重试', async () => {
    probes.runtime.listPendingAccountDeletions.mockResolvedValue([OWNER_ID]);
    probes.runtime.readStore.mockResolvedValue({ ...signedInStore(), confirmedDeletion: true });
    probes.runtime.deleteAccountData.mockRejectedValueOnce(new Error('dir busy'));
    const renderer = await mount();

    expect(contextRef.current?.state.auth).toBeNull();
    expect(contextRef.current?.localCleanupStatus).toBe('pending');
    probes.runtime.listPendingAccountDeletions.mockResolvedValue([]);
    await act(async () => {
      await contextRef.current!.retryLocalCleanup();
    });

    expect(contextRef.current?.localCleanupStatus).toBe('clear');
    expect(probes.runtime.deleteAccountData.mock.calls).toEqual([[OWNER_ID], [OWNER_ID]]);
    expect(probes.api.deleteAccount).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('见待删标记即补删，未标记与当前账户不碰', async () => {
    probes.runtime.listPendingAccountDeletions.mockResolvedValue(['user-orphan', OWNER_ID]);
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();

    expect(probes.runtime.deleteAccountData.mock.calls.map(([id]) => id)).toEqual(['user-orphan']);
    act(() => renderer.unmount());
  });
});

describe('登录建档只写身份（preferences 缺失 = 尚无服务端回执）', () => {
  it('回执前 account.json 只写身份与 pendingPatch，不落占位默认偏好', async () => {
    const renderer = await mount();
    await signInSameOwner();
    probes.runtime.writeAccount.mockClear();
    await act(async () => {
      await contextRef
        .current!.updatePreferences({ historyRetention: 'forever' })
        .catch(() => undefined);
    });
    await flush();

    expect(probes.runtime.writeAccount).toHaveBeenCalled();
    const [, json] = probes.runtime.writeAccount.mock.calls[0] as unknown as [string, string];
    const written = JSON.parse(json) as Record<string, unknown>;

    expect(written).not.toHaveProperty('preferences');
    expect(written.pendingPatch).toEqual({ historyRetention: 'forever' });
    // Display layer returns default value with local patch applied; destructive criteria remain "not read".
    expect(contextRef.current!.state.preferencesKnown).toBe(false);
    act(() => renderer.unmount());
  });

  it('account.json 存在但 preferences 缺失：正常装载、preferencesKnown 为 false、不触发压缩', async () => {
    const oldLine = JSON.stringify({
      id: 'old-1',
      status: 'inserted',
      text: '旧正文',
      appName: null,
      detectedLanguage: null,
      durationMs: 1000,
      wordCount: 2,
      createdAt: '2020-01-01T00:00:00.000Z',
    });
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: JSON.stringify({
        user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
      }),
      historyApp: `${oldLine}\n`,
    });
    const renderer = await mount();

    expect(contextRef.current!.state.account?.user.id).toBe(OWNER_ID);
    expect(contextRef.current!.state.account?.preferences).toBeUndefined();
    expect(contextRef.current!.state.preferencesKnown).toBe(false);
    // Show everything without a retention period, don't delete anything (prefer to show more than delete the wrong ones).
    expect(contextRef.current!.state.history.map((entry) => entry.id)).toEqual(['old-1']);
    expect(probes.runtime.pruneHistory).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('启动重发补丁不以 GET /v1/me 成功为前提', () => {
  function storeWithPendingPatch() {
    return {
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: JSON.stringify({
        user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
        preferences: DEFAULT_MY_PREFERENCES,
        pendingPatch: { historyRetention: '7d' },
      }),
    };
  }

  it.each(['先返回旧资料', '先确认补丁'])(
    '离线延长为永久后启动补发，%s 也不能用旧的七天偏好清理历史',
    async (order) => {
      probes.runtime.readStore.mockResolvedValue({
        ...storeWithPendingPatch(),
        account: JSON.stringify({
          ...JSON.parse(accountFileJson('forever')),
          pendingPatch: { historyRetention: 'forever' },
        }),
      });
      let resolveMe!: (value: unknown) => void;
      let resolvePatch!: (value: unknown) => void;
      probes.api.getMe.mockImplementationOnce(
        (() =>
          new Promise((resolve) => {
            resolveMe = resolve;
          })) as never,
      );
      probes.api.updatePreferences.mockImplementationOnce(
        (() =>
          new Promise((resolve) => {
            resolvePatch = resolve;
          })) as never,
      );
      const renderer = await mount();
      const get = () =>
        resolveMe({
          user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
          preferences: { ...DEFAULT_MY_PREFERENCES, historyRetention: '7d' },
          quota: null,
        });
      const patch = () => resolvePatch({ ...DEFAULT_MY_PREFERENCES, historyRetention: 'forever' });
      const steps = order === '先返回旧资料' ? [get, patch] : [patch, get];
      for (const step of steps) {
        await act(async () => {
          step();
        });
        await flush();
        expect(contextRef.current!.state.account?.preferences?.historyRetention).toBe('forever');
        expect(probes.runtime.pruneHistory).not.toHaveBeenCalled();
      }
      expect(probes.api.updatePreferences).toHaveBeenCalledTimes(1);
      act(() => renderer.unmount());
    },
  );

  it('/me 网络失败也照样重发 pendingPatch：两个请求各自独立', async () => {
    probes.runtime.readStore.mockResolvedValue(storeWithPendingPatch());
    probes.api.updatePreferences.mockResolvedValue({
      ...DEFAULT_MY_PREFERENCES,
      historyRetention: '7d',
    } as never);
    const renderer = await mount();

    expect(probes.api.getMe).toHaveBeenCalled();
    expect(probes.api.updatePreferences).toHaveBeenCalledWith('a'.repeat(40), {
      historyRetention: '7d',
    });
    expect(contextRef.current!.state.account?.preferences?.historyRetention).toBe('7d');
    act(() => renderer.unmount());
  });

  it('/me 撞上会话失效除外：清除登录态，不带着失效会话重发', async () => {
    probes.runtime.readStore.mockResolvedValue(storeWithPendingPatch());
    probes.api.getMe.mockRejectedValue(new ApiError('expired', 401, 'unauthorized'));
    const renderer = await mount();

    expect(probes.api.updatePreferences).not.toHaveBeenCalled();
    expect(contextRef.current!.state.auth).toBeNull();
    act(() => renderer.unmount());
  });
});

describe('界面语言账户同步与本机覆盖（acceptance L3）', () => {
  it('显式选择 PATCH 账户；切回跟随系统只清本机覆盖，账户语言保留且界面回落到它', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...signedInStore(),
      account: accountFileJson('30d', { locale: 'zh-TW' }),
    });
    const renderer = await mount();
    await act(async () => {
      await contextRef.current!.setDisplayLocale('en-US');
    });

    expect(contextRef.current!.state.device.localeOverride).toBe('en-US');
    expect(probes.api.updatePreferences).toHaveBeenLastCalledWith('a'.repeat(40), {
      locale: 'en-US',
    });
    probes.api.updatePreferences.mockClear();
    // Simulate another device changing the account to Traditional Chinese, then switch back to follow the system on this device.
    act(() =>
      contextRef.current!.dispatch({
        type: 'preferences-patch',
        ownerId: OWNER_ID,
        patch: { locale: 'zh-TW' },
      }),
    );

    await act(async () => {
      await contextRef.current!.setDisplayLocale(null);
    });

    expect(contextRef.current!.state.device.localeOverride).toBeNull();
    expect(probes.api.updatePreferences).not.toHaveBeenCalled();
    expect(contextRef.current!.state.account?.preferences?.locale).toBe('zh-TW');
    act(() => renderer.unmount());
  });
});

describe('键盘任务收尾的词典统计', () => {
  it('同一键盘请求重试收尾时使用次数只记一次，且收尾本身不直接发起同步', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    await act(async () => {
      contextRef.current!.dispatch({ type: 'dictionary-save', word: '飞轮' });
    });
    await flush();
    probes.api.listDictionaryEntries.mockClear();

    await act(async () => {
      await contextRef.current!.finishVoiceRun('今天又提到了飞轮。', 'request-1');
      await contextRef.current!.finishVoiceRun('今天又提到了飞轮。', 'request-1');
    });

    const word = contextRef.current!.state.dictionary.find((entry) => entry.word === '飞轮');

    expect(word?.frequencyUsed).toBe(1);
    expect(probes.api.listDictionaryEntries).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('终稿没有命中词条时词典不变，不产生写入', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    await act(async () => {
      contextRef.current!.dispatch({ type: 'dictionary-save', word: '飞轮' });
    });
    await flush();
    const before = contextRef.current!.state.dictionary;
    const writes = probes.runtime.writeDictionary.mock.calls.length;

    await act(async () => {
      await contextRef.current!.finishVoiceRun('这句话里没有词典词', 'request-2');
    });
    await flush();

    expect(contextRef.current!.state.dictionary).toBe(before);
    expect(probes.runtime.writeDictionary).toHaveBeenCalledTimes(writes);
    act(() => renderer.unmount());
  });
});

describe('非必达写失败回滚去重键（失败状态必须还能重试）', () => {
  it('dictionary 写失败后，同一份投影在下一次落盘机会真的重写', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    probes.runtime.writeDictionary.mockRejectedValueOnce(new Error('disk full'));
    await act(async () => {
      contextRef.current!.dispatch({ type: 'dictionary-save', word: 'DeepFlywheel' });
    });
    await flush();

    expect(probes.runtime.writeDictionary).toHaveBeenCalledTimes(1);
    // The final state save for finishVoiceRun is the same projection: it will not be rolled back and will be skipped by the deduplication key, never written again.
    await act(async () => {
      await contextRef.current!.finishVoiceRun('');
    });
    await flush();

    expect(probes.runtime.writeDictionary).toHaveBeenCalledTimes(2);
    const dictionaryPayloads = probes.runtime.writeDictionary.mock.calls as unknown as Array<
      [string, string, string]
    >;

    expect(dictionaryPayloads[1]![1]).toBe(dictionaryPayloads[0]![1]);
    act(() => renderer.unmount());
  });

  it.each(['登录', '登出'])(
    '凭据%s写盘失败后下一次回前台重试，成功后不重复写入',
    async (operation) => {
      probes.runtime.readStore.mockResolvedValue(signedInStore());
      const renderer = await mount();
      probes.runtime.writeAuth.mockClear();
      probes.runtime.writeAuth.mockRejectedValueOnce(new Error('disk full'));
      if (operation === '登录') await signInSameOwner();
      else await signOutViaContext();
      expect(probes.runtime.writeAuth).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          for (const listener of [...probes.appStateListeners]) listener('active');
        });
        await flush();
      }
      expect(probes.runtime.writeAuth).toHaveBeenCalledTimes(2);
      expect(probes.runtime.writeAuth.mock.calls[1]).toEqual(
        probes.runtime.writeAuth.mock.calls[0],
      );
      act(() => renderer.unmount());
    },
  );

  it('account 写失败后，同一份缓存在下一次落盘机会真的重写', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    probes.api.getMe.mockResolvedValue({
      user: { id: OWNER_ID, email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
      preferences: { ...DEFAULT_MY_PREFERENCES, historyRetention: 'forever' },
      encryptionPublicKey: 'cached-public-key',
      quota: null,
    } as never);
    // The /v1/me response during mounting is different from the disk cache → This triggers the first account write, causing it to fail.
    probes.runtime.writeAccount.mockRejectedValueOnce(new Error('disk full'));
    const renderer = await mount();

    expect(probes.runtime.writeAccount).toHaveBeenCalledTimes(1);
    // Same receipt again: The content is exactly the same as before. Only the rolled-back deduplication keys are allowed to be enqueued again.
    await act(async () => {
      await contextRef.current!.refreshStats();
    });
    await flush();

    expect(probes.runtime.writeAccount).toHaveBeenCalledTimes(2);
    const accountPayloads = probes.runtime.writeAccount.mock.calls as unknown as Array<
      [string, string]
    >;

    expect(JSON.parse(accountPayloads[1]![1])).toMatchObject({
      encryptionPublicKey: 'cached-public-key',
      user: { id: OWNER_ID },
    });
    expect(accountPayloads[1]![1]).toBe(accountPayloads[0]![1]);
    act(() => renderer.unmount());
  });
});

describe('dictionary.json 容器级损坏与整份重写', () => {
  it('entries 非数组：隔离、空态运行、不立即把空态写回磁盘', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      dictionary: JSON.stringify({ revision: 3, entries: 'nope' }),
    });
    const renderer = await mount();

    expect(probes.runtime.quarantineFile).toHaveBeenCalledWith('dictionary.json', OWNER_ID);
    expect(contextRef.current!.state.dictionary).toEqual([]);
    // The empty state is only saved when there is a real content change next time: the startup itself cannot be overwritten with an empty dictionary.
    expect(probes.runtime.writeDictionary).not.toHaveBeenCalled();
    await act(async () => {
      contextRef.current!.dispatch({ type: 'dictionary-save', word: 'DeepFlywheel' });
    });
    await flush();

    expect(probes.runtime.writeDictionary).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it('整份重写保留读到的未知顶层字段', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      dictionary: JSON.stringify({ revision: 2, entries: [], future: { nested: 1 } }),
    });
    const renderer = await mount();
    await act(async () => {
      contextRef.current!.dispatch({ type: 'dictionary-save', word: 'DeepFlywheel' });
    });
    await flush();

    expect(probes.runtime.writeDictionary).toHaveBeenCalledTimes(1);
    const [, fileJson] = probes.runtime.writeDictionary.mock.calls[0] as unknown as [
      string,
      string,
      string,
    ];
    const written = JSON.parse(fileJson) as Record<string, unknown>;

    expect(written.future).toEqual({ nested: 1 });
    expect(written.revision).toBe(2);
    expect((written.entries as unknown[]).length).toBe(1);
    act(() => renderer.unmount());
  });
});

describe('历史日志同一 runId 只追加一次', () => {
  function historyEntry(id: string) {
    return {
      id,
      status: 'inserted' as const,
      text: '正文',
      appName: null,
      detectedLanguage: null,
      durationMs: 1000,
      wordCount: 2,
      createdAt: new Date().toISOString(),
    };
  }

  it('进程内重复 addHistory 只追加一行，重复记 Devlog', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    resetDevlogForTests();
    await act(async () => {
      await contextRef.current!.addHistory(historyEntry('run-dup'));
    });
    await act(async () => {
      await contextRef.current!.addHistory(historyEntry('run-dup'));
    });
    await flush();

    expect(probes.runtime.appendHistory).toHaveBeenCalledTimes(1);
    expect(
      contextRef.current!.state.history.filter((entry) => entry.id === 'run-dup'),
    ).toHaveLength(1);
    expect(recentDevlog().map((entry) => entry.event)).toContain('history.append.duplicate');
    act(() => renderer.unmount());
  });

  it('主 App 写历史行：有口述原文时一并写入，没有时不写该字段', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    await act(async () => {
      await contextRef.current!.addHistory({
        ...historyEntry('run-with-transcript'),
        transcript: '嗯正文',
        context: { visibleText: '私密文字' },
      });
    });
    await act(async () => {
      await contextRef.current!.addHistory(historyEntry('run-without-transcript'));
    });
    await flush();
    const lines = (
      probes.runtime.appendHistory.mock.calls as unknown as [string, Record<string, unknown>][]
    ).map(([, line]) => line);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      id: 'run-with-transcript',
      text: '正文',
      transcript: '嗯正文',
      context: null,
    });
    expect(lines[1]).not.toHaveProperty('transcript');
    expect(
      contextRef.current!.state.history.find((entry) => entry.id === 'run-with-transcript')
        ?.transcript,
    ).toBe('嗯正文');
    act(() => renderer.unmount());
  });

  it('改成「不保存」时键盘写的历史一并删除，改回「永久」也不会复活', async () => {
    const stored = {
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('forever'),
      historyKeyboard: JSON.stringify(historyEntry('keyboard-run')),
    };
    probes.runtime.readStore.mockResolvedValue(stored);
    probes.api.updatePreferences.mockImplementation((async (_token: string, patch: object) => ({
      ...DEFAULT_MY_PREFERENCES,
      ...patch,
    })) as never);
    // The native prune deletes the keyboard row as well: later reads no longer return it.
    probes.runtime.pruneHistory.mockImplementation(async () => {
      probes.runtime.readStore.mockResolvedValue({ ...stored, historyKeyboard: null });
    });
    const renderer = await mount();
    expect(contextRef.current!.state.history.map((entry) => entry.id)).toEqual(['keyboard-run']);

    await act(async () => {
      await contextRef
        .current!.updatePreferences({ historyRetention: 'none' })
        .catch(() => undefined);
    });
    await flush();

    expect(probes.runtime.pruneHistory).toHaveBeenCalledWith(OWNER_ID, 'none');
    expect(contextRef.current!.state.history).toEqual([]);

    await act(async () => {
      await contextRef
        .current!.updatePreferences({ historyRetention: 'forever' })
        .catch(() => undefined);
    });
    await flush();

    expect(contextRef.current!.state.history).toEqual([]);
    act(() => renderer.unmount());
  });

  it('历史库不可用时仍初始化登录和账户，重读恢复历史且瞬时故障不清除已加载的记录', async () => {
    const snapshot = signedInStore();
    const failing = { ...snapshot, historyReadFailed: true };
    probes.runtime.readStore.mockResolvedValue(failing);
    const renderer = await mount();

    expect(contextRef.current).toMatchObject({
      ready: true,
      historyUnavailable: true,
      state: { ownerId: OWNER_ID },
    });
    expect(contextRef.current!.state.account?.user.id).toBe(OWNER_ID);
    expect(probes.runtime.pruneHistory).not.toHaveBeenCalled();

    probes.runtime.readStore.mockResolvedValue({
      ...snapshot,
      historyApp: JSON.stringify(historyEntry('read-recovered')),
    });
    await act(async () => {
      await contextRef.current!.refreshFromDisk();
    });

    expect(contextRef.current!.historyUnavailable).toBe(false);
    expect(contextRef.current!.state.history.map((entry) => entry.id)).toContain('read-recovered');

    probes.runtime.readStore.mockResolvedValue(failing);
    await act(async () => {
      await contextRef.current!.refreshFromDisk();
    });

    expect(contextRef.current!.historyUnavailable).toBe(true);
    expect(contextRef.current!.state.history.map((entry) => entry.id)).toContain('read-recovered');
    act(() => renderer.unmount());
  });

  it('永久历史超过千条时，冷启动及新增记录均保留完整历史', async () => {
    const historyApp = Array.from({ length: 1_001 }, (_, index) =>
      JSON.stringify({
        ...historyEntry(`stored-${index}`),
        createdAt: new Date(index * 1_000).toISOString(),
      }),
    ).join('\n');
    probes.runtime.readStore.mockResolvedValue({
      ...signedInStore(),
      account: accountFileJson('forever'),
      historyApp,
    });
    const renderer = await mount();

    expect(contextRef.current!.state.history).toHaveLength(1_001);
    expect(probes.runtime.readStore).toHaveBeenCalledTimes(1);

    await act(async () => {
      await contextRef.current!.addHistory(historyEntry('new-after-load'));
    });

    expect(contextRef.current!.state.history).toHaveLength(1_002);
    expect(contextRef.current!.state.history.at(-1)?.id).toBe('stored-0');
    act(() => renderer.unmount());
  });

  it('旧历史行（无 transcript）与带 transcript 的新行照常读取与合并，坏值按缺失处理', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      historyApp: `${JSON.stringify(historyEntry('run-legacy'))}\n`,
      historyKeyboard:
        [
          JSON.stringify({ ...historyEntry('run-keyboard-new'), transcript: '键盘原文' }),
          JSON.stringify({ ...historyEntry('run-keyboard-bad'), transcript: 42 }),
        ].join('\n') + '\n',
    });
    const renderer = await mount();
    await flush();
    const history = contextRef.current!.state.history;

    expect(history.map((entry) => entry.id).sort()).toEqual([
      'run-keyboard-bad',
      'run-keyboard-new',
      'run-legacy',
    ]);
    expect(history.find((entry) => entry.id === 'run-legacy')).toMatchObject({ text: '正文' });
    expect(history.find((entry) => entry.id === 'run-legacy')?.transcript).toBeUndefined();
    expect(history.find((entry) => entry.id === 'run-keyboard-new')?.transcript).toBe('键盘原文');
    expect(history.find((entry) => entry.id === 'run-keyboard-bad')).toMatchObject({
      text: '正文',
    });
    expect(history.find((entry) => entry.id === 'run-keyboard-bad')?.transcript).toBeUndefined();
    act(() => renderer.unmount());
  });

  it('主动重试成功后落历史：正文是新成稿、口述原文是新识别结果、字数取整理结果；保留身份、时间与出口状态，不新增行，键盘日志不动，重复替换以最后一次为准', async () => {
    const keyboardLine = {
      ...historyEntry('run-keyboard'),
      createdAt: '2099-11-16T03:00:00.000Z',
      appName: 'com.example',
      transcript: '旧原文',
    };
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      historyApp: `${JSON.stringify(historyEntry('run-other'))}\n`,
      historyKeyboard: `${JSON.stringify(keyboardLine)}\n`,
    });
    const renderer = await mount();
    await flush();
    const result = (text: string) => ({
      text,
      transcript: `嗯${text}`,
      wordCount: 9,
      detectedLanguage: 'zh',
    });
    await act(async () => {
      await contextRef.current!.saveRetriedHistory('run-keyboard', result('第一次成稿'));
    });
    await act(async () => {
      await contextRef.current!.saveRetriedHistory('run-keyboard', result('第二次成稿'));
    });
    await act(async () => {
      await contextRef.current!.saveRetriedHistory('run-missing', result('不存在的行'));
    });
    await act(async () => {
      await contextRef.current!.saveRetriedHistory('run-other', { ...result('x'), text: '   ' });
    });
    await flush();
    const history = contextRef.current!.state.history;

    expect(history).toHaveLength(2);
    expect(history.find((entry) => entry.id === 'run-keyboard')).toEqual({
      ...keyboardLine,
      text: '第二次成稿',
      transcript: '嗯第二次成稿',
      wordCount: 9,
      detectedLanguage: 'zh',
    });
    expect(history.find((entry) => entry.id === 'run-other')).toMatchObject({ text: '正文' });
    expect(probes.runtime.appendHistory).not.toHaveBeenCalled();
    const writes = probes.runtime.replaceHistoryEntry.mock.calls as unknown as [string, string][];

    expect(writes).toHaveLength(2);
    const lines = writes[1]![1]
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { id: string; text: string });

    expect(lines.map((line) => [line.id, line.text])).toEqual([['run-keyboard', '第二次成稿']]);
    act(() => renderer.unmount());
  });

  it('主动重试可以读旧明文上下文，缺少公钥时投影与写回的新行都保存 null', async () => {
    const context = {
      appId: 'com.example.notes',
      input: { before: '前文', selected: '选中', after: '后文' },
    };
    const keyboardLine = {
      ...historyEntry('run-keyboard'),
      createdAt: '2099-11-16T03:00:00.000Z',
      transcript: '旧原文',
      context,
    };
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      historyKeyboard: `${JSON.stringify(keyboardLine)}\n`,
    });
    const renderer = await mount();
    await flush();

    expect(
      contextRef.current!.state.history.find((entry) => entry.id === 'run-keyboard')?.context,
    ).toEqual(context);
    await act(async () => {
      await contextRef.current!.saveRetriedHistory('run-keyboard', {
        text: '新成稿',
        transcript: '嗯新成稿',
        wordCount: 3,
        detectedLanguage: 'zh',
      });
    });
    await flush();

    expect(
      contextRef.current!.state.history.find((entry) => entry.id === 'run-keyboard'),
    ).toMatchObject({ text: '新成稿', transcript: '嗯新成稿', context: null });
    const writes = probes.runtime.replaceHistoryEntry.mock.calls as unknown as [string, string][];

    expect(writes).toHaveLength(1);
    expect(
      writes[0]![1]
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown),
    ).toEqual([expect.objectContaining({ id: 'run-keyboard', text: '新成稿', context: null })]);
    act(() => renderer.unmount());
  });

  it('只有录音没有历史行的记录：成稿落成它的第一条历史行，身份与时间取调用方给的首行', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
    });
    const renderer = await mount();
    await flush();
    const first = {
      ...historyEntry('11111111-1111-4111-8111-111111111111'),
      text: '',
      status: 'closed' as const,
      createdAt: '2099-11-16T03:00:00.000Z',
      wordCount: 0,
    };
    await act(async () => {
      await contextRef.current!.saveRetriedHistory(
        first.id,
        { text: '成稿。', transcript: '嗯成稿', wordCount: 2, detectedLanguage: null },
        first,
      );
    });
    // Drop when the first line's identity does not match the request.
    await act(async () => {
      await contextRef.current!.saveRetriedHistory(
        'another-id',
        { text: '成稿。', transcript: '嗯成稿', wordCount: 2, detectedLanguage: null },
        first,
      );
    });
    await flush();

    expect(contextRef.current!.state.history).toEqual([
      { ...first, text: '成稿。', transcript: '嗯成稿', wordCount: 2 },
    ]);
    expect(probes.runtime.replaceHistoryEntry).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it('保存期限为不保存时不替换也不写盘', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d', { historyRetention: 'none' }),
    });
    const renderer = await mount();
    await act(async () => {
      await contextRef.current!.saveRetriedHistory('run-any', {
        text: '文字',
        transcript: '文字',
        wordCount: 1,
        detectedLanguage: null,
      });
    });
    await flush();

    expect(probes.runtime.replaceHistoryEntry).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('文字整理沿文件文字票据：按任务取幂等键，配置是当前账户的口述模式（不翻译），账户换代后代次复核为假', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    probes.refineFileTranscript.mockResolvedValue({
      refinedText: '成稿。',
      wordCount: 2,
      detectedLanguage: 'zh',
    });
    const renderer = await mount();
    await flush();
    const taskId = '55555555-5555-4555-8555-555555555555';
    const abort = new AbortController();

    await expect(
      contextRef.current!.refineRecoveredText(taskId, '嗯成稿', abort.signal),
    ).resolves.toEqual({ text: '成稿。', wordCount: 2, detectedLanguage: 'zh' });
    const input = probes.refineFileTranscript.mock.calls[0]![0] as {
      requestId: string;
      fileTaskId: string;
      fileTranscript: string;
      config: Record<string, unknown>;
      current(): boolean;
      signal: AbortSignal;
      token: string;
    };

    expect(input).toMatchObject({
      requestId: `${taskId}-text`,
      fileTaskId: taskId,
      fileTranscript: '嗯成稿',
      signal: abort.signal,
    });
    expect(input.config).toMatchObject({ mode: 'dictation', outputLanguage: 'auto' });
    expect(input.config).not.toHaveProperty('context');
    expect(input.current()).toBe(true);

    await act(async () => {
      await contextRef.current!.signOut();
    });

    expect(input.current()).toBe(false);
    act(() => renderer.unmount());
  });

  it('磁盘日志里已有的 runId 同样拒重：重启后的重放不追加重复行', async () => {
    probes.runtime.readStore.mockResolvedValue({
      ...emptyStore(authFileJson(FAR_FUTURE)),
      account: accountFileJson('30d'),
      historyApp: `${JSON.stringify(historyEntry('run-seeded'))}\n`,
    });
    const renderer = await mount();
    await act(async () => {
      await contextRef.current!.addHistory(historyEntry('run-seeded'));
    });
    await flush();

    expect(probes.runtime.appendHistory).not.toHaveBeenCalled();
    expect(
      contextRef.current!.state.history.filter((entry) => entry.id === 'run-seeded'),
    ).toHaveLength(1);
    act(() => renderer.unmount());
  });
});

describe('系统锁屏与普通后台的预热边界', () => {
  it('键盘出现只准备服务端凭据，重复出现合并，撤回同意后不再预热', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    probes.api.getMe.mockResolvedValueOnce({
      ...JSON.parse(accountFileJson()),
      speechFileCapabilities: { enabled: true },
      quota: { noticeLevel: 'none' },
    } as never);
    const renderer = await mount();
    const prepare = probes.runtime.onKeyboardPrepare.mock.calls.at(-1)![0];
    const invalidate = probes.runtime.onVoiceTicketsInvalidated.mock.calls.at(-1)![0];
    act(() => invalidate());
    probes.api.prepareVoiceGrant.mockClear();
    act(() => {
      prepare();
      prepare();
    });
    expect(probes.api.prepareVoiceGrant).toHaveBeenCalledTimes(1);
    expect(probes.api.createVoiceRun).not.toHaveBeenCalled();
    act(() =>
      contextRef.current!.dispatch({ type: 'patch-device', patch: { consentOwnerIds: [] } }),
    );
    act(() => {
      invalidate();
      prepare();
    });
    expect(probes.api.prepareVoiceGrant).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it('系统受保护数据不可用时立即失效票据', async () => {
    probes.runtime.readStore.mockResolvedValue(emptyStore(authFileJson(FAR_FUTURE)));
    const renderer = await mount();
    const { voiceTicketWarmSlot } = await import('../services/voice-ticket-warm-slot');
    vi.mocked(voiceTicketWarmSlot.clear).mockClear();
    const listener = probes.runtime.onVoiceTicketsInvalidated.mock.calls.at(-1)![0];
    act(() => listener());

    expect(voiceTicketWarmSlot.clear).toHaveBeenCalledOnce();
    act(() => renderer.unmount());
  });
});

describe('受保护接口 401 的会话裁决只作用于发出请求的会话', () => {
  const unauthorized = () => new ApiError('expired', 401, 'unauthorized');

  it('后台请求吞掉错误时仍处理原凭据的 401，忽略迟到旧拒绝和 503', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    await act(async () => {
      reportSessionRejection(unauthorized(), 'old');
      reportSessionRejection(new ApiError('busy', 503, 'unauthorized'), 'a'.repeat(40));
    });
    expect(contextRef.current!.state.auth).not.toBeNull();
    await act(async () => {
      reportSessionRejection(unauthorized(), 'a'.repeat(40));
    });
    expect(contextRef.current!.state.auth).toBeNull();
    expect(probes.runtime.deleteAccountData).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('以当前会话凭据发出的请求得到 401：清除登录态', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();

    let expired = false;
    await act(async () => {
      expired = contextRef.current!.adjudicateSessionError(unauthorized(), 'a'.repeat(40));
    });
    await flush();

    expect(expired).toBe(true);
    expect(contextRef.current?.state.auth).toBeNull();
    act(() => renderer.unmount());
  });

  it('先以旧会话发出请求，随后同账户重新登录，旧请求迟到的 401 不清新会话', async () => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();
    const staleToken = contextRef.current!.state.auth!.session.accessToken;
    await signOutViaContext();
    await signInSameOwner();

    let expired = true;
    await act(async () => {
      expired = contextRef.current!.adjudicateSessionError(unauthorized(), staleToken);
    });
    await flush();

    expect(expired).toBe(false);
    expect(contextRef.current?.state.auth?.session.accessToken).toBe('b'.repeat(40));
    act(() => renderer.unmount());
  });

  it.each([
    ['403 权限不足', new ApiError('forbidden', 403, 'forbidden')],
    ['断网', new ApiError('offline', 0, null)],
    ['服务异常', new ApiError('down', 503, 'upstream_unavailable')],
  ])('当前会话的请求遇到%s：保留登录态', async (_label, error) => {
    probes.runtime.readStore.mockResolvedValue(signedInStore());
    const renderer = await mount();

    let expired = true;
    await act(async () => {
      expired = contextRef.current!.adjudicateSessionError(error, 'a'.repeat(40));
    });
    await flush();

    expect(expired).toBe(false);
    expect(contextRef.current?.state.auth).not.toBeNull();
    act(() => renderer.unmount());
  });
});
