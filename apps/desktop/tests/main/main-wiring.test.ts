import { EventEmitter } from 'node:events';

import {
  DEFAULT_MY_PREFERENCES,
  type CreateAuthSessionResponse,
  type HistoryRetention,
  type MyPreferences,
} from '@pressay/contracts';
import {
  DEFAULT_DESKTOP_DEVICE_FILE,
  type DesktopDeviceFile,
} from '../../src/main/storage/device-file.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Main process startup wiring.
 *
 * The four defects covered here have one common feature: the code is written, but it doesn't work.
 * The protocol is registered, but there is no receiver; the switch is stored, but no one is monitoring it; the cleanup script is written, but it only runs once.
 * Exits took a detour path. They are not within any module, but exist only in the connections in index.ts.
 * So, only at this level can the testing be conducted.
 */
/** Device preferences and account preferences are stored in two separate stores; index.ts only consumes data, without merging them. */
const device: DesktopDeviceFile = { ...DEFAULT_DESKTOP_DEVICE_FILE };
const deviceStore = Object.assign(new EventEmitter(), {
  get: (): DesktopDeviceFile => device,
  update: vi.fn(
    (patch: Partial<DesktopDeviceFile>): DesktopDeviceFile => Object.assign(device, patch),
  ),
  flush: vi.fn(),
});
const preferences: MyPreferences = { ...DEFAULT_MY_PREFERENCES };
/** When account.json cannot be read (missing or damaged), the account store returns null, instead of the default preference. */
let accountReadable = true;
const accountStore = Object.assign(new EventEmitter(), {
  preferences: (): MyPreferences => preferences,
  historyRetention: () => (accountReadable ? preferences.historyRetention : null),
});
const settingsEvents = new EventEmitter();

const app = Object.assign(new EventEmitter(), {
  isPackaged: true,
  requestSingleInstanceLock: vi.fn(() => true),
  quit: vi.fn(),
  exit: vi.fn(),
  focus: vi.fn(),
  isReady: vi.fn(() => false),
  whenReady: vi.fn(() => readyPromise),
  setAsDefaultProtocolClient: vi.fn(),
  setLoginItemSettings: vi.fn(),
  getLoginItemSettings: vi.fn(() => ({ wasOpenedAtLogin: false })),
  getVersion: vi.fn(() => '0.1.0'),
  getLocale: vi.fn(() => 'en-US'),
  getPreferredSystemLanguages: vi.fn(() => ['en-US']),
  getPath: vi.fn(() => '/tmp/pressay-main-wiring'),
  setPath: vi.fn(),
  setName: vi.fn(),
  setAppUserModelId: vi.fn(),
  dock: { show: vi.fn(), hide: vi.fn(), setIcon: vi.fn() },
});
const dialog = { showMessageBox: vi.fn(async (_options?: unknown) => ({ response: 0 })) };
const electronSession = {
  defaultSession: {
    webRequest: { onBeforeSendHeaders: vi.fn() },
    clearStorageData: vi.fn(async () => undefined),
  },
};

const hubWindow = { id: 'hub' };
const recordAppActivity = vi.fn();
vi.mock('../../src/main/telemetry/activity-events.js', () => ({ recordAppActivity }));
const windowManager = {
  gateHubBehindOnboarding: vi.fn<(pending: () => boolean) => void>(),
  get: vi.fn((key: string) => (key === 'hub' ? hubWindow : null)),
  openHub: vi.fn(),
  openLogin: vi.fn(),
  openOnboarding: vi.fn(),
  broadcast: vi.fn(),
  ensureSurfaces: vi.fn(),
  reassertSurfaceWindowLevelsAfterApplicationBlur: vi.fn(),
  close: vi.fn(),
  closeAll: vi.fn(),
  resetAccountScopedWindowState: vi.fn(),
};
/** Derivative list surrogate isomorphic to the real module; the derivative logic itself is protected by account-isolation.test.ts using the real module. */
const accountContentWindowKeys = [
  'hub',
  'onboarding',
  'capsule',
  'workspace',
  'workspace-footer',
  'menu',
  'alert',
] as const;

const historyStore = {
  applyRetention: vi.fn(),
  startRetentionSweep: vi.fn(),
  stopRetentionSweep: vi.fn(),
  list: vi.fn(() => []),
};

const authStore = Object.assign(new EventEmitter(), {
  isSignedIn: true,
  restore: vi.fn(),
  snapshot: vi.fn(() => ({
    user: { locale: 'zh-TW' },
    signedIn: true,
    quota: null,
    entitlement: null,
  })),
  syncUser: vi.fn(async () => undefined),
  flushPendingPreferences: vi.fn(async () => undefined),
  cancelLogin: vi.fn(),
  receiveBrowserLogin: vi.fn(async () => false),
  receiveHandoff: vi.fn<(ticket: string) => Promise<HandoffOutcome>>(async () => ({
    kind: 'invalid',
  })),
  resolveHandoff: vi.fn<
    (decision: 'switch' | 'keep', handoffId: number) => Promise<CreateAuthSessionResponse | null>
  >(async () => null),
  adoptHandoff: vi.fn<(data: CreateAuthSessionResponse) => Promise<boolean>>(async () => true),
});
const voiceRunController = {
  getState: vi.fn(() => ({ phase: 'idle' })),
  cancel: vi.fn(),
  setDictationOutputMute: vi.fn(),
  voidActiveWorkForAuthChange: vi.fn(),
  recoverPendingRecordings: vi.fn(async () => undefined),
};
const voiceChannelWarmSlot = {
  start: vi.fn(),
  stop: vi.fn(),
};
const nativeHelper = Object.assign(new EventEmitter(), {
  start: vi.fn(async () => undefined),
  stop: vi.fn(),
  suspend: vi.fn(),
  startKeyMonitor: vi.fn(async () => true),
});
let accessibilityGranted = false;
const permissionMonitor = Object.assign(new EventEmitter(), {
  start: vi.fn<() => Promise<void>>(async () => undefined),
  stop: vi.fn(),
  current: vi.fn(() => ({
    accessibility: accessibilityGranted,
    microphone: 'granted',
    keyMonitorRunning: accessibilityGranted,
  })),
  refreshAccessibility: vi.fn(async () => undefined),
});
const powerMonitor = new EventEmitter();
const dictionaryStore = new EventEmitter();
vi.mock('../../src/main/dictionary/dictionary-store.js', () => ({ dictionaryStore }));
const desktopNotifications = {
  showLearning: vi.fn(),
  clearLearning: vi.fn(),
  startWatching: vi.fn(),
  stopWatching: vi.fn(),
  showIdleTip: vi.fn(),
  clearRunScoped: vi.fn(),
  showProActivated: vi.fn(),
  showHandoffExpired: vi.fn(),
};
let productionDesktopRunning = false;
const runtimeProfileDefinition = {
  kind: 'production',
  displayName: 'Pressay',
  identifier: 'ai.pressay.desktop',
  persistentDataDirectoryName: 'Pressay',
  visualLabel: null,
  iconFileName: null,
  deepLinkProtocol: 'pressay',
  usesProductionApi: true,
  allowsLoginItem: true,
  allowsUpdater: true,
  apiBaseUrl: 'https://api.pressay.ai',
  allowsApiOverride: false,
};

import type { HandoffOutcome } from '../../src/main/account/auth-store.js';

/** loadMain will modify process.argv to simulate a cold start with a deep chain, and values must be restored between test cases. */
const realArgv = [...process.argv];

let readyPromise: Promise<void>;
let markReady: () => void;

vi.mock('electron', () => ({ app, dialog, powerMonitor, session: electronSession }));
vi.mock('@runtime-profile-definition', () => ({
  RUNTIME_PROFILE_DEFINITION: runtimeProfileDefinition,
}));
vi.mock('@runtime-profile-data-definition', () => ({
  resolveRuntimeProfileUserData: (appDataDirectory: string) =>
    `${appDataDirectory}/${runtimeProfileDefinition.persistentDataDirectoryName ?? 'invalid'}`,
}));
vi.mock('../../src/main/windows/window-manager.js', () => ({
  windowManager,
  ACCOUNT_CONTENT_WINDOW_KEYS: accountContentWindowKeys,
}));
vi.mock('../../src/main/dictionary/dictionary-sync.js', () => ({
  dictionarySync: { wire: vi.fn(), onFocus: vi.fn() },
}));
vi.mock('../../src/main/dictionary/dictionary-observation.js', () => ({
  dictionaryObservation: { wire: vi.fn(), open: vi.fn(async () => undefined), close: vi.fn() },
}));
vi.mock('../../src/main/storage/device-store.js', () => ({ deviceStore }));
vi.mock('../../src/main/account/account-store.js', () => ({ accountStore }));
vi.mock('../../src/main/settings/settings-view.js', () => ({
  settingsEvents,
  resolveInterfaceLocale: () => 'en-US',
}));
vi.mock('../../src/main/storage/local-data.js', () => ({
  sweepLegacyRootFiles: vi.fn(),
}));
vi.mock('../../src/main/storage/history-store.js', () => ({ historyStore }));
const sweepRecordings = vi.hoisted(() => vi.fn());
const reconcileCapacity = vi.hoisted(() => vi.fn());
vi.mock('../../src/main/storage/recording-store.js', () => ({
  recordingStore: { sweepExpired: sweepRecordings, reconcileCapacity },
}));
vi.mock('../../src/main/telemetry/client-event-outbox/index.js', () => ({
  startClientEventOutbox: vi.fn(),
}));
vi.mock('../../src/main/account/auth-store.js', () => ({ authStore }));
vi.mock('../../src/main/voice/voice-run-controller.js', () => ({ voiceRunController }));
vi.mock('../../src/main/voice/voice-channel-warm-slot.js', () => ({ voiceChannelWarmSlot }));
vi.mock('../../src/main/system/native-helper.js', () => ({
  nativeHelper,
  excludeRecordingDirectoryFromBackup: vi.fn(),
}));
vi.mock('../../src/main/system/permission-monitor.js', () => ({ permissionMonitor }));
vi.mock('../../src/main/runtime/install-location.js', () => ({
  enforceInstallLocation: () => true,
}));
vi.mock('../../src/main/runtime/profile-resource-guard.js', () => ({
  isProductionDesktopRunning: vi.fn(async () => productionDesktopRunning),
  isDevelopmentDesktopRunning: vi.fn(async () => false),
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { start: vi.fn(), log: vi.fn(), ensureDirectory: vi.fn(() => '/logs') },
}));
vi.mock('../../src/main/notifications/desktop-notifications.js', () => ({ desktopNotifications }));
const guardStdio = vi.hoisted(() => vi.fn());
vi.mock('../../src/main/diagnostics/stdio-guard.js', () => ({ guardStdio }));
const updateService = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  on: vi.fn(),
  setPolicyCheck: vi.fn(),
}));
vi.mock('../../src/main/updates/update-service.js', () => ({ updateService }));
vi.mock('../../src/main/shortcuts/shortcut-runtime.js', () => ({
  shortcutEngine: { invalidate: vi.fn() },
  startShortcutRuntime: vi.fn(),
}));
vi.mock('../../src/main/windows/surface-anchor.js', () => ({
  surfaceAnchor: { start: vi.fn(), stop: vi.fn(), bindTarget: vi.fn(), clearTarget: vi.fn() },
}));
vi.mock('../../src/main/shell/tray.js', () => ({ setupTray: vi.fn(), destroyTray: vi.fn() }));
vi.mock('../../src/main/shell/app-menu.js', () => ({ setupApplicationMenu: vi.fn() }));
vi.mock('../../src/main/ipc/register.js', () => ({
  registerIpcHandlers: vi.fn(),
  wireStateBroadcasts: vi.fn(),
}));

/** Loaded index.ts. `ready: false` is used to observe the path that "arrives before the ready". */
async function loadMain(options: { argv?: string[]; ready?: boolean } = {}): Promise<void> {
  process.argv = options.argv ?? ['/Applications/Pressay.app/Contents/MacOS/Pressay'];
  vi.resetModules();
  await import('../../src/main/index.js');
  if (options.ready !== false) await becomeReady();
}

async function becomeReady(
  waitFor: 'bootstrap-completed' | 'bootstrap-started' | 'none' = 'bootstrap-completed',
): Promise<void> {
  app.isReady.mockReturnValue(true);
  markReady();
  if (waitFor === 'none') return;
  if (waitFor === 'bootstrap-started') {
    await vi.waitFor(() => expect(permissionMonitor.start).toHaveBeenCalledOnce());
    return;
  }
  // The bootstrap is only truly complete after both the first screen and the permanent surface are created; there is no need to guess how many rounds of micro-tasks are required.
  await vi.waitFor(() => expect(windowManager.ensureSurfaces).toHaveBeenCalled());
}

beforeEach(() => {
  vi.clearAllMocks();
  // Each test case will reload the index.ts file, and if it is not cleared, the listeners will accumulate on these singletons over time.
  for (const emitter of [
    app,
    deviceStore,
    accountStore,
    settingsEvents,
    dictionaryStore,
    authStore,
    nativeHelper,
    permissionMonitor,
    powerMonitor,
  ]) {
    emitter.removeAllListeners();
  }
  Object.assign(device, DEFAULT_DESKTOP_DEVICE_FILE);
  Object.assign(preferences, DEFAULT_MY_PREFERENCES);
  accountReadable = true;
  authStore.isSignedIn = true;
  authStore.receiveBrowserLogin.mockResolvedValue(false);
  app.requestSingleInstanceLock.mockReturnValue(true);
  app.isPackaged = true;
  app.isReady.mockReturnValue(false);
  voiceRunController.getState.mockReturnValue({ phase: 'idle' });
  accessibilityGranted = false;
  productionDesktopRunning = false;
  Object.assign(runtimeProfileDefinition, {
    kind: 'production',
    displayName: 'Pressay',
    identifier: 'ai.pressay.desktop',
    persistentDataDirectoryName: 'Pressay',
    visualLabel: null,
    iconFileName: null,
    deepLinkProtocol: 'pressay',
    usesProductionApi: true,
    allowsLoginItem: true,
    allowsUpdater: true,
    syncsAuthUser: true,
    apiBaseUrl: 'https://api.pressay.ai',
    allowsApiOverride: false,
  });
  readyPromise = new Promise<void>((resolve) => {
    markReady = resolve;
  });
});

afterEach(() => {
  for (const emitter of [
    app,
    deviceStore,
    accountStore,
    settingsEvents,
    dictionaryStore,
    authStore,
    nativeHelper,
    permissionMonitor,
    powerMonitor,
  ]) {
    emitter.removeAllListeners();
  }
  process.argv = realArgv;
});

it('[pressay-rf-2026-11-06] 更新监听先于语音快捷键启用，启动期间的首次检查不会漏接', async () => {
  await loadMain();

  expect(updateService.start).toHaveBeenCalledOnce();
  expect(updateService.start.mock.invocationCallOrder[0]!).toBeLessThan(
    nativeHelper.start.mock.invocationCallOrder[0]!,
  );
});

it('使用中策略切换到强制升级时立即取消语音任务和预热', async () => {
  await loadMain();
  const { admissionService } = await import('../../src/main/updates/admission-service.js');
  const current = admissionService.current();
  admissionService.emit('changed', {
    ...current,
    policy: { ...current.policy, status: 'unsupported' },
  });
  expect(voiceRunController.cancel).toHaveBeenCalledOnce();
  expect(voiceChannelWarmSlot.stop).toHaveBeenCalledOnce();
});

describe('深链', () => {
  it('注册了 open-url 处理器', async () => {
    // Previously, only setAsDefaultProtocolClient was called, without any receiver:
    // The system returns the link, and the application remains silent.
    await loadMain();

    expect(app.listenerCount('open-url')).toBeGreaterThan(0);
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('pressay');
  });

  it('open-url 收到链接后开对应窗口并拦下系统默认行为', async () => {
    await loadMain();
    const event = { preventDefault: vi.fn() };

    app.emit('open-url', event, 'pressay://settings');

    expect(event.preventDefault).toHaveBeenCalled();
    expect(windowManager.openHub).toHaveBeenCalledWith('/settings');
    // The link is from a browser, and we are definitely not on the front end at this moment.
    expect(app.focus).toHaveBeenCalledWith({ steal: true });
  });

  it('auth 链接按登录态分流', async () => {
    await loadMain();

    app.emit('open-url', { preventDefault: vi.fn() }, 'pressay://auth/callback?token=x');

    expect(windowManager.openHub).toHaveBeenCalledWith('/home');

    authStore.isSignedIn = false;
    app.emit('open-url', { preventDefault: vi.fn() }, 'pressay://auth/callback?token=x');

    expect(windowManager.openLogin).toHaveBeenCalled();
  });

  it('pressay-rf-2026-09-22：浏览器回跳始终返回登录窗，失效时结束等待并允许重试', async () => {
    authStore.isSignedIn = false;
    await loadMain();
    windowManager.openLogin.mockClear();
    windowManager.broadcast.mockClear();
    app.focus.mockClear();

    const event = { preventDefault: vi.fn() };
    app.emit('open-url', event, 'pressay://auth/browser');

    expect(event.preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(windowManager.openLogin).toHaveBeenCalledOnce();
      expect(windowManager.broadcast).toHaveBeenCalledWith('auth:browser-failed');
      expect(app.focus).toHaveBeenCalledWith({ steal: true });
    });
  });

  it('pressay-rf-2026-09-22：有效 浏览器回跳完成会话并离开登录窗', async () => {
    authStore.isSignedIn = false;
    authStore.receiveBrowserLogin.mockResolvedValueOnce(true);
    await loadMain();
    windowManager.close.mockClear();

    app.emit(
      'open-url',
      { preventDefault: vi.fn() },
      `pressay://auth/browser#flow=${'f'.repeat(43)}&ticket=${'t'.repeat(43)}`,
    );

    await vi.waitFor(() => expect(windowManager.close).toHaveBeenCalledWith('login'));

    expect(windowManager.openOnboarding).toHaveBeenCalled();
  });

  /**
   * Website ticket: Traffic distribution is decided by authStore, only wiring here.
   * After conversion, open a window based on the result, send a receipt, pop up a confirmation box, and when switching accounts, wait until the log-out and cleanup are completed before saving the data.
   */
  describe('官网唤起', () => {
    const ticket = 'T'.repeat(43);
    const link = `pressay://auth/handoff#ticket=${ticket}`;
    const flush = async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    };

    it('未登录时兑换即登录，按引导完成情况路由，权益为 Pro 才发开通回执', async () => {
      preferences.onboardingCompleted = true;
      authStore.isSignedIn = false;
      authStore.receiveHandoff.mockResolvedValueOnce({ kind: 'signed-in' });
      authStore.snapshot.mockReturnValueOnce({
        user: { locale: 'zh-TW' },
        signedIn: true,
        quota: null,
        entitlement: { source: 'pro' },
      } as never);
      await loadMain();
      windowManager.openHub.mockClear();

      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(authStore.receiveHandoff).toHaveBeenCalledWith(ticket);
      expect(windowManager.close).toHaveBeenCalledWith('login');
      expect(windowManager.openHub).toHaveBeenCalledWith('/home');
      expect(desktopNotifications.showProActivated).toHaveBeenCalledOnce();
      expect(app.focus).toHaveBeenCalledWith({ steal: true });
    });

    it('同一账户只刷新并把主窗口带到前台；权益不是 Pro 就没有开通回执', async () => {
      preferences.onboardingCompleted = true;
      authStore.receiveHandoff.mockResolvedValueOnce({ kind: 'same-account' });
      await loadMain();
      windowManager.openHub.mockClear();

      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(windowManager.openHub).toHaveBeenCalledWith();
      expect(desktopNotifications.showProActivated).not.toHaveBeenCalled();
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
    });

    it('票据失效：发失效回执，本机登录态不变；未登录时另开登录窗', async () => {
      authStore.receiveHandoff.mockResolvedValueOnce({ kind: 'invalid' });
      await loadMain();
      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(desktopNotifications.showHandoffExpired).toHaveBeenCalledOnce();
      expect(windowManager.openLogin).not.toHaveBeenCalled();

      authStore.isSignedIn = false;
      authStore.receiveHandoff.mockResolvedValueOnce({ kind: 'invalid' });
      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(windowManager.openLogin).toHaveBeenCalledOnce();
      expect(authStore.resolveHandoff).not.toHaveBeenCalled();
    });

    it('另一账户：确认框写明两个邮箱；选切换时先等登出清场做完再落盘新会话，不再开登录窗', async () => {
      preferences.onboardingCompleted = true;
      authStore.receiveHandoff.mockResolvedValueOnce({
        kind: 'conflict',
        current: 'old@pressay.ai',
        incoming: 'new@pressay.ai',
        handoffId: 7,
      });
      const pending: CreateAuthSessionResponse = {
        session: { accessToken: 'n'.repeat(48), expiresAt: 'x' },
        user: { id: 'new', email: 'new@pressay.ai', createdAt: 'x' },
      };
      let finishClear!: () => void;
      electronSession.defaultSession.clearStorageData.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            finishClear = () => resolve(undefined);
          }),
      );
      authStore.resolveHandoff.mockImplementationOnce(async (decision) => {
        expect(decision).toBe('switch');
        // Existing log-out path: Clear the environment first (asynchronous), then the login state becomes unlogged-in.
        authStore.isSignedIn = false;
        authStore.emit('changed', { user: null, signedIn: false });
        return pending;
      });
      authStore.adoptHandoff.mockImplementationOnce(async () => {
        authStore.isSignedIn = true;
        return true;
      });
      await loadMain();
      windowManager.openHub.mockClear();
      windowManager.openLogin.mockClear();

      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(dialog.showMessageBox).toHaveBeenCalledOnce();
      const options = dialog.showMessageBox.mock.calls[0]![0] as {
        detail: string;
        buttons: string[];
        defaultId: number;
        cancelId: number;
      };

      expect(options.detail).toContain('new@pressay.ai');
      expect(options.detail).toContain('old@pressay.ai');
      expect(options.buttons).toEqual(['Switch to new@pressay.ai', 'Keep using old@pressay.ai']);
      expect(options.defaultId).toBe(0);
      expect(options.cancelId).toBe(1);
      expect(authStore.resolveHandoff).toHaveBeenCalledWith('switch', 7);
      // Cleanup not completed: No new conversations allowed to be saved.
      expect(authStore.adoptHandoff).not.toHaveBeenCalled();

      finishClear();
      await flush();

      expect(authStore.adoptHandoff).toHaveBeenCalledWith(pending);
      expect(windowManager.openLogin).not.toHaveBeenCalled();
      expect(windowManager.openHub).toHaveBeenCalledWith('/home');
    });

    it('等待切号时原会话失效，关闭包含两位用户邮箱的确认框', async () => {
      authStore.receiveHandoff.mockResolvedValueOnce({
        kind: 'conflict',
        current: 'old@pressay.ai',
        incoming: 'new@pressay.ai',
        handoffId: 7,
      });
      let cancel!: () => void;
      dialog.showMessageBox.mockReturnValueOnce(
        new Promise((resolve) => {
          cancel = () => resolve({ response: 1 });
        }),
      );
      await loadMain();
      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();
      const { signal } = dialog.showMessageBox.mock.calls[0]![0] as { signal: AbortSignal };
      expect(signal.aborted).toBe(false);
      authStore.isSignedIn = false;
      authStore.emit('changed', { user: null, signedIn: false });
      cancel();
      await flush();
      expect(signal.aborted).toBe(true);
      expect(windowManager.openLogin).toHaveBeenCalled();
      expect(authStore.adoptHandoff).not.toHaveBeenCalled();
    });

    it('切换中收到新会话失效回执，清场后回到登录窗并保持业务窗口关闭', async () => {
      authStore.receiveHandoff.mockResolvedValueOnce({
        kind: 'conflict',
        current: 'old@pressay.ai',
        incoming: 'new@pressay.ai',
        handoffId: 7,
      });
      authStore.resolveHandoff.mockImplementationOnce(async () => {
        authStore.isSignedIn = false;
        authStore.emit('changed', { user: null, signedIn: false });
        return {
          session: { accessToken: 'n'.repeat(48), expiresAt: 'x' },
          user: { id: 'new', email: 'new@pressay.ai', createdAt: 'x' },
        };
      });
      authStore.adoptHandoff.mockImplementationOnce(async () => {
        authStore.emit('changed', { user: null, signedIn: false });
        return false;
      });
      await loadMain();
      windowManager.openOnboarding.mockClear();
      windowManager.openHub.mockClear();
      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await vi.waitFor(() => expect(windowManager.openLogin).toHaveBeenCalledOnce());
      expect(windowManager.openOnboarding).not.toHaveBeenCalled();
      expect(windowManager.openHub).not.toHaveBeenCalled();
    });

    it('另一账户选继续用：只吊销唤起会话，不路由、不发回执', async () => {
      authStore.receiveHandoff.mockResolvedValueOnce({
        kind: 'conflict',
        current: 'old@pressay.ai',
        incoming: 'new@pressay.ai',
        handoffId: 7,
      });
      dialog.showMessageBox.mockResolvedValueOnce({ response: 1 } as never);
      await loadMain();
      windowManager.openHub.mockClear();

      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(authStore.resolveHandoff).toHaveBeenCalledWith('keep', 7);
      expect(authStore.adoptHandoff).not.toHaveBeenCalled();
      expect(windowManager.openHub).not.toHaveBeenCalled();
      expect(desktopNotifications.showProActivated).not.toHaveBeenCalled();
    });

    it('B 的确认框未作答时 C 的交接到达：关掉 B 的框，B 框的结果只带 B 的交接编号，不会切到 C', async () => {
      authStore.receiveHandoff
        .mockResolvedValueOnce({
          kind: 'conflict',
          current: 'a@pressay.ai',
          incoming: 'b@pressay.ai',
          handoffId: 1,
        })
        .mockResolvedValueOnce({
          kind: 'conflict',
          current: 'a@pressay.ai',
          incoming: 'c@pressay.ai',
          handoffId: 2,
        });
      const answers: Array<(response: number) => void> = [];
      const signals: AbortSignal[] = [];
      dialog.showMessageBox.mockImplementation(async (options?: unknown) => {
        signals.push((options as { signal: AbortSignal }).signal);
        return new Promise((resolve) => {
          answers.push((response) => resolve({ response }));
        });
      });
      await loadMain();

      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();
      app.emit('open-url', { preventDefault: vi.fn() }, link);
      await flush();

      expect(signals).toHaveLength(2);
      expect(signals[0]!.aborted).toBe(true);
      expect(signals[1]!.aborted).toBe(false);

      // The box of B (even if it returns to "switch" late) can only be adjudicated with the B number; the store will consider it to have been replaced.
      answers[0]!(0);
      await flush();
      expect(authStore.resolveHandoff).toHaveBeenCalledWith('switch', 1);
      expect(authStore.resolveHandoff).not.toHaveBeenCalledWith('switch', 2);

      answers[1]!(1);
      await flush();
      expect(authStore.resolveHandoff).toHaveBeenCalledWith('keep', 2);
      dialog.showMessageBox.mockReset();
      dialog.showMessageBox.mockImplementation(async () => ({ response: 0 }));
    });

    it('形状不对的 handoff 链接不兑换：按普通 auth 链接分流', async () => {
      await loadMain();
      app.emit('open-url', { preventDefault: vi.fn() }, `pressay://auth/handoff?ticket=${ticket}`);
      await flush();

      expect(authStore.receiveHandoff).not.toHaveBeenCalled();
      expect(windowManager.openHub).toHaveBeenCalledWith('/home');
    });
  });

  it('第二个实例把 argv 里的深链转交过来', async () => {
    // When linking to the cold start point, the deep link is a command-line parameter and does not follow the open-url approach.
    await loadMain();

    app.emit('second-instance', {}, ['/Applications/Pressay.app', 'pressay://history']);

    expect(windowManager.openHub).toHaveBeenCalledWith('/history');
  });

  it('引导没走完的已登录账户，打开主窗口一律落到引导窗；未登录或已走完不拦', async () => {
    await loadMain();
    // The gate is installed at module loading time, prior to any window opening events.
    const pending = windowManager.gateHubBehindOnboarding.mock.calls.at(-1)?.[0];

    expect(pending).toBeTypeOf('function');

    preferences.onboardingCompleted = false;

    expect(pending!()).toBe(true);
    preferences.onboardingCompleted = true;

    expect(pending!()).toBe(false);
    authStore.isSignedIn = false;
    preferences.onboardingCompleted = false;

    expect(pending!()).toBe(false);
  });

  it('第二个实例没带深链时只是把当前窗口带到前台', async () => {
    preferences.onboardingCompleted = true;
    await loadMain();
    windowManager.openHub.mockClear();

    app.emit('second-instance', {}, ['/Applications/Pressay.app']);

    expect(windowManager.openHub).toHaveBeenCalledWith();
    expect(app.focus).not.toHaveBeenCalled();
  });

  it('点 Dock 只唤回主窗口，不把用户切回首页', async () => {
    preferences.onboardingCompleted = true;
    await loadMain();
    windowManager.openHub.mockClear();

    app.emit('activate');

    expect(windowManager.openHub).toHaveBeenCalledWith();
  });

  it('ready 之前到达的链接会排队，ready 后补投递', async () => {
    await loadMain({ ready: false });

    app.emit('open-url', { preventDefault: vi.fn() }, 'pressay://dictionary');

    expect(windowManager.openHub).not.toHaveBeenCalledWith('/dictionary');

    await becomeReady();

    expect(windowManager.openHub).toHaveBeenCalledWith('/dictionary');
  });

  it('冷启动时 argv 里的深链同样会被补投递', async () => {
    await loadMain({
      argv: ['/Applications/Pressay.app', 'pressay://settings'],
      ready: false,
    });
    await becomeReady();

    expect(windowManager.openHub).toHaveBeenCalledWith('/settings');
  });
});

describe('composer 常驻', () => {
  it('启动时拉起 composer：胶囊常驻底部，采音 renderer 同时完成预热', async () => {
    await loadMain();

    expect(windowManager.ensureSurfaces).toHaveBeenCalled();
  });
});

describe('前台活跃事件接线', () => {
  it('主窗口每次获得焦点记录活跃，其他窗口获焦不记录', async () => {
    await loadMain();
    app.emit('browser-window-focus', {}, { id: 'onboarding' });
    app.emit('browser-window-focus', {}, { id: 'capsule' });

    expect(recordAppActivity).not.toHaveBeenCalled();
    app.emit('browser-window-focus', {}, hubWindow);

    expect(recordAppActivity).toHaveBeenCalledExactlyOnceWith('foreground');
    app.emit('browser-window-focus', {}, hubWindow);

    expect(recordAppActivity).toHaveBeenCalledTimes(2);
  });
});

describe('鉴权失效', () => {
  it('auth 解绑清场：作废在途工作、销毁账户内容窗口面、清完 Electron session 才回登录并重建表面', async () => {
    await loadMain();
    windowManager.close.mockClear();
    windowManager.openLogin.mockClear();
    windowManager.ensureSurfaces.mockClear();

    authStore.emit('changed', { user: null, signedIn: false });

    expect(voiceRunController.voidActiveWorkForAuthChange).toHaveBeenCalledOnce();
    expect(desktopNotifications.clearRunScoped).toHaveBeenCalledOnce();
    // Only the hub cannot stop the text and draft throttling within the renderer: All windows hosting account content are destroyed.
    // The list is derived from the entire WindowKey collection. The handwritten list previously missed the workspace-footer.
    for (const key of accountContentWindowKeys) {
      expect(windowManager.close).toHaveBeenCalledWith(key);
    }
    // The window destruction only clears the renderer; the account content cache retained by the main process for the window interface (footer status, menu data) is reset synchronously.
    expect(windowManager.resetAccountScopedWindowState).toHaveBeenCalledOnce();
    expect(electronSession.defaultSession.clearStorageData).toHaveBeenCalledOnce();
    // Emptying is asynchronous and must be completed before creating a new surface on the login page: it's a fire-and-forget mechanism.
    // The new renderer is racing against cleanup; pages that are deployed first can display the session output of old accounts.
    expect(windowManager.openLogin).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(windowManager.openLogin).toHaveBeenCalledOnce());
    // The capsule and editing area have been rebuilt as a completely new empty renderer. The permanent form does not disappear when the user logs out.
    expect(windowManager.ensureSurfaces).toHaveBeenCalledOnce();
  });

  it('session 清不掉也照常回登录页：登出不能被清理卡住', async () => {
    await loadMain();
    windowManager.openLogin.mockClear();
    windowManager.ensureSurfaces.mockClear();
    electronSession.defaultSession.clearStorageData.mockRejectedValueOnce(new Error('disk'));

    authStore.emit('changed', { user: null, signedIn: false });

    await vi.waitFor(() => expect(windowManager.openLogin).toHaveBeenCalledOnce());

    expect(windowManager.ensureSurfaces).toHaveBeenCalledOnce();
  });

  it('登录态恢复不触发清场', async () => {
    await loadMain();
    voiceRunController.voidActiveWorkForAuthChange.mockClear();
    windowManager.close.mockClear();

    authStore.emit('changed', { user: { id: 'user' }, signedIn: true });

    expect(voiceRunController.voidActiveWorkForAuthChange).not.toHaveBeenCalled();
    expect(windowManager.close).not.toHaveBeenCalled();
  });
});

describe('界面语言跟随系统', () => {
  it('启动时不因系统语言写任何文件：解析在读取时做，不是被保存的选择', async () => {
    app.getPreferredSystemLanguages.mockReturnValueOnce(['zh-Hans-US']);

    await loadMain();

    expect(deviceStore.update).not.toHaveBeenCalled();
  });

  it('设备偏好变化应用登录项和录音静音，退出时释放静音并写出变更', async () => {
    await loadMain();
    app.setLoginItemSettings.mockClear();

    deviceStore.emit('changed', { ...device, launchAtLogin: false, muteBackgroundAudio: true });
    expect(voiceRunController.setDictationOutputMute).toHaveBeenCalledWith(true);

    expect(app.setLoginItemSettings).toHaveBeenCalledWith(
      process.platform === 'win32'
        ? { openAtLogin: false, args: ['--launched-at-login'] }
        : { openAtLogin: false },
    );

    app.emit('before-quit');

    expect(voiceRunController.setDictationOutputMute).toHaveBeenLastCalledWith(false);
    expect(deviceStore.flush).toHaveBeenCalled();
  });

  it('主窗口获焦时刷新账户统计，并独立重发未确认的偏好补丁', async () => {
    await loadMain();
    authStore.syncUser.mockClear();
    authStore.flushPendingPreferences.mockClear();

    app.emit('browser-window-focus');

    expect(authStore.syncUser).toHaveBeenCalledOnce();
    expect(authStore.flushPendingPreferences).toHaveBeenCalledOnce();
  });

  it('主窗口让出前台时重新声明 Windows 浮层级，但不把焦点抢回来', async () => {
    await loadMain();
    windowManager.reassertSurfaceWindowLevelsAfterApplicationBlur.mockClear();

    app.emit('browser-window-blur');

    expect(windowManager.reassertSurfaceWindowLevelsAfterApplicationBlur).toHaveBeenCalledOnce();
    expect(app.focus).not.toHaveBeenCalled();
  });
});

describe('辅助功能授权恢复', () => {
  it('首次权限快照完成前不启动提示中心，避免把未知态误报成未授权', async () => {
    let finishSnapshot: (() => void) | undefined;
    permissionMonitor.start.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSnapshot = resolve;
      }),
    );
    await loadMain({ ready: false });

    await becomeReady('bootstrap-started');

    expect(desktopNotifications.startWatching).not.toHaveBeenCalled();

    finishSnapshot?.();
    await vi.waitFor(() => expect(desktopNotifications.startWatching).toHaveBeenCalledOnce());
  });

  it('从系统设置切回窗口时，未授权状态会立即重新检测主应用权限', async () => {
    await loadMain();
    permissionMonitor.refreshAccessibility.mockClear();

    app.emit('browser-window-focus');

    expect(permissionMonitor.refreshAccessibility).toHaveBeenCalledOnce();
  });

  it('权限正常时聚焦窗口不会反复重启 helper', async () => {
    accessibilityGranted = true;
    await loadMain();
    permissionMonitor.refreshAccessibility.mockClear();

    app.emit('browser-window-focus');

    expect(permissionMonitor.refreshAccessibility).not.toHaveBeenCalled();
  });
});

describe('历史保留', () => {
  it('启动时既清理一次，也起了周期清理', async () => {
    await loadMain();

    expect(historyStore.applyRetention).toHaveBeenCalled();
    expect(sweepRecordings).toHaveBeenCalledOnce();
    expect(historyStore.startRetentionSweep).toHaveBeenCalled();
  });

  it('周期维护遇到录音中跳过容量扫描，回到空闲后同一维护回调重新核对', async () => {
    await loadMain();
    const maintain = historyStore.startRetentionSweep.mock.calls[0]?.[1] as () => void;
    voiceRunController.getState.mockReturnValueOnce({ phase: 'sustained' });
    maintain();
    expect(reconcileCapacity).not.toHaveBeenCalled();
    expect(sweepRecordings).toHaveBeenCalledOnce();
    voiceRunController.getState.mockReturnValueOnce({ phase: 'idle' });
    maintain();
    expect(reconcileCapacity).toHaveBeenCalledOnce();
    expect(sweepRecordings).toHaveBeenCalledTimes(2);
  });

  it('周期清理每轮现读账户偏好里的保留期', async () => {
    preferences.historyRetention = '7d';
    await loadMain();

    const readRetention = historyStore.startRetentionSweep.mock.calls[0]?.[0] as
      | (() => HistoryRetention | null)
      | undefined;
    preferences.historyRetention = '30d';

    expect(readRetention?.()).toBe('30d');
  });

  it('账户偏好读不出来就不压缩：启动那次和每一轮都给 null', async () => {
    // When account.json is missing or damaged, `preferences()` will use the default values specified in the contract `30d`.
    // Compressing it is equivalent to permanently deleting the history of users. Therefore, this path is only recognized by `historyRetention()`.
    accountReadable = false;
    preferences.historyRetention = 'forever';
    await loadMain();

    expect(historyStore.applyRetention).toHaveBeenCalledWith(null);
    const readRetention = historyStore.startRetentionSweep.mock.calls[0]?.[0] as
      | (() => HistoryRetention | null)
      | undefined;

    expect(readRetention?.()).toBeNull();

    // After the preference is re-readable, the same reader immediately returns to the real retention period.
    accountReadable = true;

    expect(readRetention?.()).toBe('forever');
  });

  it('退出时停掉周期清理', async () => {
    await loadMain();

    app.emit('before-quit');

    expect(historyStore.stopRetentionSweep).toHaveBeenCalled();
  });
});

describe('单实例', () => {
  it('先应用 Profile 的 userData，再申请单实例锁', async () => {
    await loadMain({ ready: false });

    expect(app.setPath).toHaveBeenCalledWith('userData', '/tmp/pressay-main-wiring/Pressay');
    expect(app.setPath.mock.invocationCallOrder[0]).toBeLessThan(
      app.requestSingleInstanceLock.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it('拿不到锁时走 quit 而不是 exit——收尾必须跑到', async () => {
    app.requestSingleInstanceLock.mockReturnValue(false);

    await loadMain({ ready: false });

    expect(app.quit).toHaveBeenCalled();
    expect(app.exit).not.toHaveBeenCalled();
  });

  it('拿不到锁时不启动第二套后台服务', async () => {
    // The exit is asynchronous, meaning the code will continue to run after the quit command is issued.
    // If not explicitly blocked, the second instance will re-create all the helper, tray, and IPC components.
    app.requestSingleInstanceLock.mockReturnValue(false);

    await loadMain({ ready: false });
    await becomeReady('none');

    expect(nativeHelper.start).not.toHaveBeenCalled();
    expect(windowManager.openHub).not.toHaveBeenCalled();
  });
});

describe('Development Profile', () => {
  it('只允许 macOS 用独立右 Option 与正式版共存，Windows 保持互斥', async () => {
    const { canShareProductionGlobalInput, createDevelopmentProfileInputCoordinator } =
      await import('../../src/main/runtime/input-coordinators/development.js');

    expect(canShareProductionGlobalInput('darwin')).toBe(true);
    expect(canShareProductionGlobalInput('win32')).toBe(false);
    productionDesktopRunning = true;

    await expect(createDevelopmentProfileInputCoordinator('darwin').prepare()).resolves.toBe(true);
    await expect(createDevelopmentProfileInputCoordinator('win32').prepare()).resolves.toBe(false);
  });

  it.runIf(process.platform === 'darwin')(
    '正式版已运行时 macOS Dev 仍启动独立 helper，但不启用正式版能力',
    async () => {
      Object.assign(runtimeProfileDefinition, {
        kind: 'development',
        displayName: 'Pressay Dev',
        identifier: 'ai.pressay.desktop.dev',
        persistentDataDirectoryName: 'Pressay Dev',
        visualLabel: 'DEV',
        iconFileName: 'appIconDev.png',
        deepLinkProtocol: null,
        usesProductionApi: false,
        allowsLoginItem: false,
        allowsUpdater: false,
        apiBaseUrl: 'http://127.0.0.1:10040',
        allowsApiOverride: true,
      });
      productionDesktopRunning = true;

      await loadMain();

      expect(app.setName).toHaveBeenCalledWith('Pressay Dev');
      expect(app.setPath).toHaveBeenCalledWith('userData', '/tmp/pressay-main-wiring/Pressay Dev');
      expect(windowManager.ensureSurfaces).toHaveBeenCalled();
      expect(nativeHelper.start).toHaveBeenCalledOnce();
      expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
      expect(app.setLoginItemSettings).not.toHaveBeenCalled();
      expect(dialog.showMessageBox).not.toHaveBeenCalled();

      app.emit('before-quit');
    },
  );

  it.runIf(process.platform === 'darwin')(
    'macOS Dev 不会因正式版随后出现而停掉独立 helper',
    async () => {
      vi.useFakeTimers();
      try {
        Object.assign(runtimeProfileDefinition, {
          kind: 'development',
          displayName: 'Pressay Dev',
          identifier: 'ai.pressay.desktop.dev',
          persistentDataDirectoryName: 'Pressay Dev',
          visualLabel: 'DEV',
          iconFileName: 'appIconDev.png',
          deepLinkProtocol: null,
          usesProductionApi: false,
          allowsLoginItem: false,
          allowsUpdater: false,
          apiBaseUrl: 'http://127.0.0.1:10040',
          allowsApiOverride: true,
        });

        await loadMain();

        expect(nativeHelper.start).toHaveBeenCalledOnce();

        productionDesktopRunning = true;
        await vi.advanceTimersByTimeAsync(2_000);

        expect(voiceRunController.cancel).not.toHaveBeenCalled();
        expect(permissionMonitor.stop).not.toHaveBeenCalled();
        expect(nativeHelper.suspend).not.toHaveBeenCalled();
        expect(dialog.showMessageBox).not.toHaveBeenCalled();
      } finally {
        app.emit('before-quit');
        vi.useRealTimers();
      }
    },
  );
});

describe('日志接线', () => {
  it('原生 helper 的日志有了消费者', async () => {
    await loadMain();

    expect(nativeHelper.listenerCount('log')).toBeGreaterThan(0);
  });

  it('stdio 断管保护早于一切启动动作', async () => {
    await loadMain({ ready: false });

    expect(guardStdio).toHaveBeenCalledOnce();
    expect(guardStdio.mock.invocationCallOrder[0]).toBeLessThan(
      app.setName.mock.invocationCallOrder[0]!,
    );
  });
});

it('完成教学后历史为空也不重复弹启动教学', async () => {
  preferences.onboardingCompleted = true;
  await loadMain();

  expect(desktopNotifications.showIdleTip).not.toHaveBeenCalled();
});

it('routes committed learning to the overlay and clears it only on owner changes', async () => {
  await loadMain();
  const changes = [{ word: 'Pressay' }];
  const undo = vi.fn(() => true);
  dictionaryStore.emit('learned', changes, undo);
  expect(desktopNotifications.showLearning).toHaveBeenCalledWith(changes, undo);
  dictionaryStore.emit('changed', 'sync');
  expect(desktopNotifications.clearLearning).not.toHaveBeenCalled();
  dictionaryStore.emit('changed', 'owner');
  expect(desktopNotifications.clearLearning).toHaveBeenCalledOnce();
});
