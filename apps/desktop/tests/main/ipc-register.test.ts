import { onPlatform } from '../support/test-platform.js';
import { EventEmitter } from 'node:events';

import { DEFAULT_MY_PREFERENCES, type MyPreferences } from '@pressay/contracts';
import {
  DEFAULT_DESKTOP_DEVICE_FILE,
  type DesktopDeviceFile,
} from '../../src/main/storage/device-file.js';
import { shortcutBindingSchemaForPlatform } from '../../src/shared/shortcuts.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeechError } from '@deepflywheel/speech/client';

/**
 * Failed path for writing.
 *
 * When the previous verification failed, directly `return settingsStore.get()`: The rendering layer received an old set of settings.
 * The interface appears to "change then bounce back," but the real reason (that a certain key is not within the valid range) is not mentioned at all.
 * The most expensive aspect of such defects is not the defect itself, but the fact that it is hidden.
 *
 * Set in two parts: device-store for device preferences, and auth-store to write cache first and then perform PATCH for account preferences.
 */
const device: DesktopDeviceFile = { ...DEFAULT_DESKTOP_DEVICE_FILE, futureDeviceField: true };
const deviceStore = Object.assign(new EventEmitter(), {
  get: (): DesktopDeviceFile => device,
  update: vi.fn((patch: Partial<DesktopDeviceFile>) => ({ ...device, ...patch })),
});
const preferences: MyPreferences = { ...DEFAULT_MY_PREFERENCES };
const accountStore = Object.assign(new EventEmitter(), {
  preferences: (): MyPreferences => preferences,
});
const noop = (): void => undefined;
const logger = { log: vi.fn(), start: vi.fn(), ensureDirectory: vi.fn(() => '/logs') };
const audioSender = { id: 41 };
const hubSender = Object.assign(new EventEmitter(), { id: 45 });
const translationSender = { id: 46 };
const onboardingSender = Object.assign(new EventEmitter(), { id: 43 });
const loginSender = Object.assign(new EventEmitter(), { id: 44 });
const runtimeProfile = { kind: 'production' };
const authStore = Object.assign(new EventEmitter(), {
  requestEmailCode: noop,
  isSignedIn: true,
  verifyLoginCode: vi.fn(async (_code: string, senderAlive: () => boolean) => ({
    ok: senderAlive(),
  })),
  signOut: noop,
  deleteAccount: noop,
  speechProviders: vi.fn(async () => ({ providers: [] })),
  updatePreferences: vi.fn(async () => ({ ok: true as const })),
});

type InvokeHandler = (event: unknown, ...args: never[]) => unknown;
const handlers = new Map<string, InvokeHandler>();
const ipcMain = Object.assign(new EventEmitter(), {
  handle: (channel: string, handler: InvokeHandler): void => void handlers.set(channel, handler),
});

const voiceRunController = {
  translationSetup: {
    snapshot: vi.fn(() => ({ requestId: 'setup-1' })),
    select: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(),
  },
  openChannelForRenderer: noop,
  getState: vi.fn(() => ({ runId: 'e6bbd828-d4af-44b3-b54e-2c769705ecad', confirmed: true })),
  recoverFile: vi.fn(),
  reportCapturing: vi.fn(),
  reportTranscript: vi.fn(),
  reportRecovery: vi.fn(),
  reportResult: vi.fn(),
  reportFailure: vi.fn(),
  reportRuntime: vi.fn(),
  reportAsrFinished: vi.fn(),
  recover: noop,
  commit: noop,
  discardSession: noop,
  rewrite: noop,
  reportComposerState: noop,
  setOnboardingShortcutDemoActive: vi.fn(),
  setOnboardingPracticeActive: vi.fn(),
  setOnboardingPracticeSelection: vi.fn(),
};
const recordingStore = Object.assign(new EventEmitter(), {
  list: vi.fn(),
  get: vi.fn(),
  listPlayable: vi.fn(),
  readPlaybackAudio: vi.fn(),
  append: vi.fn(),
  seal: vi.fn(() => ({ state: 'sealed' })),
  isRetentionDisabled: vi.fn((_id?: string) => false),
});
vi.mock('../../src/main/storage/recording-store.js', () => ({ recordingStore }));
const fileRecovery = {
  recoverForHistory: vi.fn(),
  remove: vi.fn(async (): Promise<void> => undefined),
};
vi.mock('../../src/main/voice/file-recovery.js', () => ({ fileRecovery }));
const historyFeedback = { submit: vi.fn() };
vi.mock('../../src/main/history/history-feedback.js', () => ({ historyFeedback }));

vi.mock('electron', () => ({
  ipcMain,
  app: {
    getVersion: () => '43.4.1',
    getPath: () => '/tmp',
    getLocale: () => 'en-US',
    getPreferredSystemLanguages: () => ['zh-Hant-TW'],
    relaunch: noop,
    exit: noop,
    quit: noop,
  },
  BrowserWindow: { fromWebContents: () => null },
  clipboard: { writeText: noop },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openExternal: async () => undefined },
  session: { defaultSession: { clearStorageData: async () => undefined } },
}));
vi.mock('../../src/main/storage/device-store.js', () => ({
  deviceStore,
  shortcutBindingSchemaForDesktopRuntime: shortcutBindingSchemaForPlatform,
}));
vi.mock('../../src/main/account/account-store.js', () => ({ accountStore }));
vi.mock('../../src/main/dictionary/dictionary-store.js', () => ({
  dictionaryStore: { list: noop, add: noop, remove: noop, clear: noop },
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => runtimeProfile,
}));
vi.mock('../../src/main/windows/window-manager.js', () => ({
  windowManager: {
    broadcast: noop,
    openHub: noop,
    openLogin: noop,
    openOnboarding: noop,
    ensureSurfaces: noop,
    resizeSurface: noop,
    nudgeCapsule: noop,
    surfaceKeyOf: () => null,
    get: (key: string) =>
      key === 'audio'
        ? { webContents: audioSender }
        : key === 'onboarding'
          ? { webContents: onboardingSender }
          : key === 'login'
            ? { webContents: loginSender }
            : key === 'hub'
              ? { webContents: hubSender }
              : null,
    isTranslationSetup: (sender: { id: number }) => sender.id === translationSender.id,
    isAudio: (sender: { id: number }) => sender.id === audioSender.id,
    close: noop,
  },
}));
vi.mock('../../src/main/notifications/desktop-notifications.js', () => ({
  desktopNotifications: Object.assign(new EventEmitter(), {
    current: noop,
    runAction: noop,
    dismiss: noop,
  }),
}));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore,
}));
const historyRows: { id: string; recordingId?: string }[] = [];
const historyStore = Object.assign(new EventEmitter(), {
  find: vi.fn((id: string) => historyRows.find((row) => row.id === id)),
  listForRenderer: vi.fn((_limit?: number) => historyRows),
  remove: vi.fn(),
  clear: noop,
  applyRetention: noop,
});
vi.mock('../../src/main/storage/history-store.js', () => ({ historyStore }));
const setKeyCaptureMode = vi.fn(async () => undefined);
const checkKeyBinding = vi.fn(async () => ({ checked: false, available: true }));
vi.mock('../../src/main/system/native-helper.js', () => ({
  nativeHelper: Object.assign(new EventEmitter(), {
    openPrivacySettings: noop,
    setKeyCaptureMode,
    checkKeyBinding,
  }),
}));
vi.mock('../../src/main/system/permission-monitor.js', () => ({
  permissionMonitor: Object.assign(new EventEmitter(), {
    current: noop,
    requestAccessibility: noop,
    requestMicrophone: noop,
    openSettings: noop,
    refreshAccessibility: noop,
    repairAccessibility: noop,
  }),
}));
const observeHeldKeys = vi.fn();
vi.mock('../../src/main/shortcuts/shortcut-runtime.js', () => ({
  shortcutEngine: Object.assign(new EventEmitter(), {
    observeHeldKeys,
    startCapture: noop,
    stopCapture: noop,
    finishFromUi: noop,
    cancelFromUi: noop,
    setBinding: noop,
  }),
}));
const updateService = {
  current: vi.fn(),
  check: vi.fn(),
  checkSilently: vi.fn(),
  setDialogOpen: vi.fn(),
  install: vi.fn(),
};
vi.mock('../../src/main/updates/update-service.js', () => ({ updateService }));
vi.mock('../../src/main/voice/voice-run-controller.js', () => ({ voiceRunController }));

const { registerIpcHandlers } = await import('../../src/main/ipc/register.js');
const { speechStreamHost } = await import('../../src/main/voice/speech-stream-host.js');
const { ownerEpoch } = await import('../../src/main/storage/local-data.js');

function updateSettings(patch: unknown): unknown {
  const handler = handlers.get('settings:update');
  if (!handler) throw new Error('settings:update 没有注册 handler');
  return handler(null, patch as never);
}

const onSignedIn = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  historyRows.length = 0;
  ownerEpoch.bind('test-owner');
  recordingStore.get.mockReset();
  fileRecovery.remove.mockReset().mockResolvedValue(undefined);
  handlers.clear();
  ipcMain.removeAllListeners();
  for (const sender of [hubSender, loginSender, onboardingSender]) sender.removeAllListeners();
  runtimeProfile.kind = 'production';
  registerIpcHandlers(onSignedIn);
});

it('账户验证码通过统一 IPC 入口校验，只有窗口仍在且登录成功时才触发导航', async () => {
  const verify = handlers.get('auth:verify-login-code')!;
  const activeWindow = { sender: { isDestroyed: () => false } };
  const closedWindow = { sender: { isDestroyed: () => true } };

  await expect(verify(activeWindow, '12345' as never)).resolves.toMatchObject({ ok: false });
  expect(authStore.verifyLoginCode).not.toHaveBeenCalled();
  await expect(verify(closedWindow, '123456' as never)).resolves.toEqual({ ok: false });
  expect(onSignedIn).not.toHaveBeenCalled();
  await expect(verify(activeWindow, '123456' as never)).resolves.toEqual({ ok: true });
  expect(onSignedIn).toHaveBeenCalledOnce();
});

describe('产品版本 IPC', () => {
  it.each(['development', 'e2e', 'production'])(
    '[pressay-rf-2026-11-04] %s 返回产品版本并记录正确的已读版本线',
    (profile) => {
      runtimeProfile.kind = profile;

      expect(handlers.get('app:get-version')!(null)).toBe('0.0.0-test');
      handlers.get('windows:complete-onboarding')!(null);

      expect(deviceStore.update).toHaveBeenCalledWith(
        expect.objectContaining({ lastSeenProductUpdate: '0.0' }),
      );
    },
  );
});

describe('实时 ASR 启动 IPC', () => {
  it.each(['connect_timeout', 'unauthorized', 'audio_encoding_failed'] as const)(
    '结构化传递 %s，保留跨进程诊断类别',
    async (code) => {
      const open = vi
        .spyOn(speechStreamHost, 'open')
        .mockRejectedValueOnce(new SpeechError(code, 'provider failed', false));
      try {
        const result = handlers.get('voice:speech-open')!({ sender: audioSender }, {
          runId: 'run-current',
          sampleRateHz: 16000,
          languageHints: ['zh'],
          terms: [],
        } as never);

        await expect(result).resolves.toEqual({ errorCode: code });
      } finally {
        open.mockRestore();
      }
    },
  );
});

describe('更新检查 IPC', () => {
  it('手动与静默检查接到同一个更新服务的对应入口', () => {
    handlers.get('updates:check')!(null);
    handlers.get('updates:check-silently')!(null);

    expect(updateService.check).toHaveBeenCalledOnce();
    expect(updateService.checkSilently).toHaveBeenCalledOnce();
  });

  it.each(['destroyed', 'did-start-loading'])('主界面 %s 时释放弹窗的静默检查抑制', (event) => {
    const handler = handlers.get('updates:set-dialog-open')!;
    handler({ sender: hubSender }, true as never);

    expect(updateService.setDialogOpen).toHaveBeenLastCalledWith(true);
    hubSender.emit(event);

    expect(updateService.setDialogOpen).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ['主界面', hubSender],
    ['登录', loginSender],
    ['引导', onboardingSender],
  ])('%s窗口打开更新弹窗时触发手动检查，关闭时恢复静默检查', (_window, sender) => {
    const handler = handlers.get('updates:set-dialog-open')!;
    handler({ sender }, true as never);
    handler({ sender }, false as never);

    expect(updateService.setDialogOpen.mock.calls).toEqual([[true], [false]]);
  });

  it('登录窗重载时引导窗仍有更新弹窗，直到引导窗销毁才恢复静默检查', () => {
    const handler = handlers.get('updates:set-dialog-open')!;
    handler({ sender: loginSender }, true as never);
    handler({ sender: onboardingSender }, true as never);

    loginSender.emit('did-start-loading');
    expect(updateService.setDialogOpen.mock.calls).toEqual([[true], [true]]);

    onboardingSender.emit('destroyed');
    expect(updateService.setDialogOpen.mock.calls).toEqual([[true], [true], [false]]);
  });

  it('同一窗口打开两个更新弹窗，关闭其中一个时继续抑制静默检查', () => {
    const handler = handlers.get('updates:set-dialog-open')!;
    handler({ sender: hubSender }, true as never);
    handler({ sender: hubSender }, true as never);
    handler({ sender: hubSender }, false as never);

    expect(updateService.setDialogOpen.mock.calls).toEqual([[true], [true]]);

    handler({ sender: hubSender }, false as never);
    expect(updateService.setDialogOpen.mock.calls).toEqual([[true], [true], [false]]);
  });

  it('其他 renderer 和非布尔载荷不能改变手动弹窗状态', () => {
    const handler = handlers.get('updates:set-dialog-open')!;

    expect(() => handler({ sender: audioSender }, true as never)).toThrow(
      '更新弹窗只属于登录、引导和主界面',
    );
    expect(() => handler({ sender: hubSender }, 'true' as never)).toThrow();
    expect(updateService.setDialogOpen).not.toHaveBeenCalled();
  });
});

describe('speech:get-providers', () => {
  it('E2E Profile 不携带本地假 token 访问外部目录', async () => {
    runtimeProfile.kind = 'e2e';

    expect(handlers.get('speech:get-providers')?.(null)).toBeNull();
    expect(authStore.speechProviders).not.toHaveBeenCalled();
  });

  it('正式 Profile 仍从服务端读取目录', async () => {
    await handlers.get('speech:get-providers')?.(null);

    expect(authStore.speechProviders).toHaveBeenCalledOnce();
  });
});

describe('settings:update', () => {
  it('设备补丁写 device-store，偏好补丁经 auth-store 先写缓存再 PATCH', () => {
    updateSettings({ device: { launchAtLogin: false }, preferences: { historyRetention: '7d' } });

    expect(deviceStore.update).toHaveBeenCalledWith({ launchAtLogin: false });
    expect(authStore.updatePreferences).toHaveBeenCalledWith({ historyRetention: '7d' });
  });

  it('设置读取只投影页面字段，写入拒绝迁移字段和未知字段，磁盘格式仍保留未知字段', () => {
    const view = handlers.get('settings:get')!(null);

    expect(view).toMatchObject({
      device: { voiceShortcut: device.voiceShortcut, launchAtLogin: true },
    });
    for (const key of ['onboardingFlowVersion', 'quotaNoticeAcknowledgment', 'futureDeviceField']) {
      expect(view).not.toHaveProperty(['device', key]);
      expect(() => updateSettings({ device: { [key]: device[key] } })).toThrow(/Unrecognized/iu);
    }
    expect(deviceStore.update).not.toHaveBeenCalled();
    expect(deviceStore.get()).toHaveProperty('futureDeviceField', true);
  });

  it('非法快捷键会抛错，而不是静默返回旧设置', () => {
    // The error thrown in ipcMain.handle may cause the rendering layer to reject the invoke promise.
    // This is the only way to send back the failure reasons without changing the IPC contract.
    expect(() => updateSettings({ device: { voiceShortcut: ['Eject'] } })).toThrow();
    expect(deviceStore.update).not.toHaveBeenCalled();
  });

  it('错误信息指出是哪个字段出的问题；持久化 schema 的 catch 不会把非法值吞成默认', () => {
    expect(() => updateSettings({ preferences: { historyRetention: -5 } })).toThrow(
      /historyRetention/,
    );
    expect(() => updateSettings({ device: { launchAtLogin: 'yes' } })).toThrow(/launchAtLogin/);
    expect(deviceStore.update).not.toHaveBeenCalled();
    expect(authStore.updatePreferences).not.toHaveBeenCalled();
  });

  it('失败同时写进日志——用户报障时这是唯一的证据', () => {
    expect(() => updateSettings({ preferences: { historyRetention: '90d' } })).toThrow();
    expect(logger.log).toHaveBeenCalledWith(
      'settings',
      expect.stringContaining('historyRetention'),
    );
  });

  it('说话语言的值域是闭合的：目录外的码报错，而不是静默丢掉', () => {
    // The consequences of silently discarding are even worse: the save operation was successful, but that language didn't take effect at all.
    expect(() => updateSettings({ preferences: { spokenLanguages: ['zh', 'xx'] } })).toThrow(
      /spokenLanguages/,
    );
    expect(authStore.updatePreferences).not.toHaveBeenCalled();

    updateSettings({ preferences: { spokenLanguages: ['zh', 'en'] } });

    expect(authStore.updatePreferences).toHaveBeenCalledWith({ spokenLanguages: ['zh', 'en'] });
  });

  it('已删除的旁路布尔与顶层散放的键一律拒绝', () => {
    expect(() => updateSettings({ launchAtLogin: false })).toThrow();
    expect(() => updateSettings({ preferences: { translateTargetConfirmed: true } })).toThrow();
    expect(() => updateSettings({ preferences: { translateTargets: ['en'] } })).toThrow();
    expect(() => updateSettings({ device: { localeManuallySelected: true } })).toThrow();
  });

  it('schema 已经收编的键不再被拒', () => {
    onPlatform('darwin');
    // After the value fields are aligned, the keys such as the direction key and keypad must be able to be stored.
    updateSettings({ device: { voiceShortcut: ['Fn', 'Left'] } });

    expect(deviceStore.update).toHaveBeenCalled();
  });

  it('普通输入键不能单独成为全局语音快捷键', () => {
    expect(() => updateSettings({ device: { voiceShortcut: ['Space'] } })).toThrow(
      /must include a modifier/,
    );
    expect(deviceStore.update).not.toHaveBeenCalled();
  });

  it('当前平台无法可靠报告的键不能保存', () => {
    const unsupported = process.platform === 'win32' ? 'Fn' : 'LeftAlt';

    expect(() => updateSettings({ device: { voiceShortcut: [unsupported] } })).toThrow(
      `${unsupported} is not supported on this platform`,
    );
    expect(deviceStore.update).not.toHaveBeenCalled();
  });
});

describe('[pressay-rf-2026-11-03] keyboard:validate-binding', () => {
  it('只读校验返回具体原因与冲突模式，不写入设备或账户；保存仍拒绝同一冲突', async () => {
    onPlatform('darwin');
    const validate = handlers.get('keyboard:validate-binding') as (
      event: unknown,
      field: string,
      binding: string[],
    ) => Promise<unknown>;

    expect(await validate(null, 'voiceShortcut', ['LeftCommand', 'Space'])).toEqual({
      valid: false,
      reason: 'reserved',
    });
    expect(await validate(null, 'translationShortcut', device.voiceShortcut)).toEqual({
      valid: false,
      reason: 'conflict',
      conflictField: 'voiceShortcut',
    });
    expect(() => updateSettings({ device: { translationShortcut: device.voiceShortcut } })).toThrow(
      /conflict/,
    );
    expect(deviceStore.update).not.toHaveBeenCalled();
    expect(authStore.updatePreferences).not.toHaveBeenCalled();
  });
});

describe('界面语言', () => {
  it('显式选择同时写本机覆盖与账户偏好；「跟随系统」只清本机覆盖，不向账户写语言（L3）', () => {
    updateSettings({ device: { localeOverride: 'zh-TW' }, preferences: { locale: 'zh-TW' } });

    expect(deviceStore.update).toHaveBeenCalledWith({ localeOverride: 'zh-TW' });
    expect(authStore.updatePreferences).toHaveBeenCalledWith({ locale: 'zh-TW' });
    vi.mocked(authStore.updatePreferences).mockClear();

    updateSettings({ device: { localeOverride: null } });

    expect(deviceStore.update).toHaveBeenLastCalledWith({ localeOverride: null });
    expect(authStore.updatePreferences).not.toHaveBeenCalled();
  });
});

describe('错误信息', () => {
  it('多个字段一起出错时逐个点名', () => {
    // If only the first field is reported, the user will hit the wall again after making changes.
    expect(() =>
      updateSettings({ preferences: { historyRetention: -5 }, device: { showInDock: 'yes' } }),
    ).toThrow(/historyRetention[\s\S]*showInDock|showInDock[\s\S]*historyRetention/);
  });
});

describe('voice:report-failure', () => {
  it('完整转发 runId 与 retryable，避免旧 run 串台和错误降级', () => {
    ipcMain.emit(
      'voice:report-failure',
      { sender: audioSender },
      'run-1',
      '通道断开',
      false,
      'connection_failed',
    );

    expect(voiceRunController.reportFailure).toHaveBeenCalledWith(
      'run-1',
      '通道断开',
      false,
      'connection_failed',
    );
  });
});

it('终态、转录和诊断仅接收采音窗口的合法载荷，畸形上报不进入任务控制器', () => {
  const audio = { sender: audioSender };
  const hub = { sender: hubSender };
  const result = {
    runId: 'run-1',
    serverRunId: null,
    transcript: '原话',
    refinedText: '结果',
    durationMs: 800,
    detectedLanguage: 'zh',
    wordCount: null,
    quality: 'formatted',
  };
  const diagnostic = { event: 'network_changed', online: true };
  ipcMain.emit('voice:report-result', hub, result);
  ipcMain.emit('voice:report-result', audio, { ...result, refinedText: 42 });
  ipcMain.emit('voice:report-result', audio, { ...result, durationMs: Infinity });
  ipcMain.emit('voice:report-result', audio, null);
  ipcMain.emit('voice:report-transcript', hub, result.runId, result.transcript);
  ipcMain.emit('voice:report-transcript', audio, null, result.transcript);
  ipcMain.emit('voice:report-transcript', audio, result.runId, {});
  ipcMain.emit('voice:report-runtime', hub, result.runId, diagnostic);
  ipcMain.emit('voice:report-runtime', audio, result.runId, { ...diagnostic, online: 'true' });

  expect(voiceRunController.reportResult).not.toHaveBeenCalled();
  expect(voiceRunController.reportTranscript).not.toHaveBeenCalled();
  expect(voiceRunController.reportRuntime).not.toHaveBeenCalled();

  ipcMain.emit('voice:report-result', audio, result);
  ipcMain.emit('voice:report-transcript', audio, result.runId, result.transcript);
  ipcMain.emit('voice:report-runtime', audio, result.runId, diagnostic);
  expect(voiceRunController.reportResult).toHaveBeenCalledExactlyOnceWith(result);
  expect(voiceRunController.reportTranscript).toHaveBeenCalledExactlyOnceWith(
    result.runId,
    result.transcript,
  );
  expect(voiceRunController.reportRuntime).toHaveBeenCalledExactlyOnceWith(
    result.runId,
    diagnostic,
  );
});

describe('voice:report-recovery', () => {
  it('只把完整、受限的结构化本机文字快照交给当前 run owner', () => {
    const snapshot = {
      runId: 'run-1',
      serverRunId: 'wire-1',
      rawText: '原始转录',
      runText: '恢复文字。',
      durationMs: 800,
      quality: 'raw_recovery',
    } as const;

    ipcMain.emit('voice:report-recovery', { sender: audioSender }, snapshot);
    ipcMain.emit(
      'voice:report-recovery',
      { sender: audioSender },
      { ...snapshot, quality: 'formatted' },
    );
    ipcMain.emit('voice:report-recovery', { sender: { id: 99 } }, snapshot);

    expect(voiceRunController.reportRecovery).toHaveBeenCalledExactlyOnceWith(snapshot);
  });
});

it('只有引导窗能接管按住的键，反复进入演示后销毁只清理一次', () => {
  const channel = 'onboarding:set-shortcut-demo-active';
  ipcMain.emit(channel, { sender: hubSender }, true);
  ipcMain.emit(channel, { sender: onboardingSender }, 'true');
  expect(observeHeldKeys).not.toHaveBeenCalled();
  expect(voiceRunController.setOnboardingShortcutDemoActive).not.toHaveBeenCalled();
  ipcMain.emit(channel, { sender: onboardingSender }, true);
  ipcMain.emit(channel, { sender: onboardingSender }, false);
  ipcMain.emit(channel, { sender: onboardingSender }, true);
  expect(observeHeldKeys).toHaveBeenCalledTimes(2);
  voiceRunController.setOnboardingShortcutDemoActive.mockClear();
  onboardingSender.emit('destroyed');
  expect(voiceRunController.setOnboardingShortcutDemoActive).toHaveBeenCalledExactlyOnceWith(false);
});

it.each(['dictation', 'translation', 'command'])(
  '只有引导窗能注册练习目标模式 %s，拒绝无效模式值，退出后不重复清理',
  (mode) => {
    const channel = 'onboarding:set-practice-active';
    const sender = { sender: onboardingSender };
    ipcMain.emit(channel, { sender: hubSender }, true, 'editable', 'p1', mode);
    ipcMain.emit(channel, sender, true, 'editable', 'p1', 'unknown');
    ipcMain.emit(channel, sender, true, 'editable', 'p1', null);
    expect(voiceRunController.setOnboardingPracticeActive).not.toHaveBeenCalled();
    ipcMain.emit(channel, sender, true, 'editable', 'p1', mode);
    expect(voiceRunController.setOnboardingPracticeActive).toHaveBeenCalledExactlyOnceWith(
      true,
      'editable',
      'p1',
      mode,
    );
    ipcMain.emit(channel, sender, false);
    expect(voiceRunController.setOnboardingPracticeActive).toHaveBeenLastCalledWith(
      false,
      undefined,
      null,
      undefined,
    );
    onboardingSender.emit('destroyed');
    expect(voiceRunController.setOnboardingPracticeActive).toHaveBeenCalledTimes(2);
  },
);

describe('onboarding:report-practice-selection', () => {
  it('只接受引导窗自己上报的练习框选区，空串视为没有选区', () => {
    ipcMain.emit(
      'onboarding:report-practice-selection',
      { sender: onboardingSender },
      '选中的一段',
    );

    expect(voiceRunController.setOnboardingPracticeSelection).toHaveBeenLastCalledWith(
      '选中的一段',
    );
    ipcMain.emit('onboarding:report-practice-selection', { sender: onboardingSender }, '');

    expect(voiceRunController.setOnboardingPracticeSelection).toHaveBeenLastCalledWith(null);

    // No other windows can impersonate the practice box: the selected regions reported by them are never accepted by the controller.
    voiceRunController.setOnboardingPracticeSelection.mockClear();
    ipcMain.emit('onboarding:report-practice-selection', { sender: audioSender }, '别的窗口');

    expect(voiceRunController.setOnboardingPracticeSelection).not.toHaveBeenCalled();
  });
});

describe('windows:complete-onboarding', () => {
  it('只翻引导完成标记并写入已读的产品版本，不碰说话语言', () => {
    // The recommendations for completion on the language page are visible and can be deleted; recompleting them at the end is essentially secretly altering the user's choices.
    preferences.spokenLanguages = ['ja'];
    handlers.get('windows:complete-onboarding')?.(null);

    expect(authStore.updatePreferences).toHaveBeenCalledWith({ onboardingCompleted: true });
    expect(voiceRunController.setOnboardingShortcutDemoActive).toHaveBeenCalledWith(false);
    // Device progress reset: It only increases or decreases once during a single boot process, following the pattern of "close the window, reopen it, and return to the original position".
    // Instead of a permanent water level line—otherwise, "run the bootstrapping again" would be directly sent to the end page.
    expect(deviceStore.update).toHaveBeenCalledWith({
      lastSeenProductUpdate: '0.0',
      lastSeenProductUpdateRevision: 'desktop-three-modes-v1',
      onboardingStep: 0,
    });
  });

  it('空数组保存使用产品默认，收尾不得回写推荐值', () => {
    preferences.spokenLanguages = [];
    handlers.get('windows:complete-onboarding')?.(null);

    expect(authStore.updatePreferences).toHaveBeenCalledWith({ onboardingCompleted: true });
    expect(voiceRunController.setOnboardingShortcutDemoActive).toHaveBeenCalledWith(false);
  });
});

describe('快捷键录制', () => {
  it('录制期间切换原生 capture mode，避免透传哨兵污染配置', async () => {
    await handlers.get('keyboard:start-capture')?.(null);

    expect(setKeyCaptureMode).toHaveBeenCalledWith(true);

    await handlers.get('keyboard:stop-capture')?.(null);

    expect(setKeyCaptureMode).toHaveBeenCalledWith(false);
  });
});

describe('录音IPC边界', () => {
  const id = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
  const invoke = (name: string, sender: unknown, ...args: unknown[]) =>
    handlers.get(name)!({ sender }, ...(args as never[]));
  it('[pressay-rf-2026-10-25-2] 从不保存允许无文件完成封口，其他档位缺文件仍报错', () => {
    recordingStore.seal.mockReturnValueOnce(null!);
    recordingStore.isRetentionDisabled.mockReturnValueOnce(true);

    expect(() => invoke('voice:recording-seal', audioSender, id, true, 2, 640)).not.toThrow();
    expect(recordingStore.isRetentionDisabled).toHaveBeenCalledWith(id);
    recordingStore.seal.mockReturnValueOnce(null!);

    expect(() => invoke('voice:recording-seal', audioSender, id, true, 2, 640)).toThrow(
      'seal failed',
    );
  });
  it('只有audio且仍是已确认run能追加；旧run、别的窗、过大块均不能写', () => {
    const pcm = new Uint8Array(640);
    invoke('voice:recording-audio', { id: 99 }, id, 0, pcm);
    invoke('voice:recording-audio', audioSender, 'old-run', 0, pcm);
    invoke('voice:recording-audio', audioSender, id, 0, new Uint8Array(65_537));
    voiceRunController.getState.mockReturnValueOnce({ runId: id, confirmed: false });
    invoke('voice:recording-audio', audioSender, id, 0, pcm);

    expect(recordingStore.append).not.toHaveBeenCalled();
    invoke('voice:recording-audio', audioSender, id, 0, pcm);

    expect(recordingStore.append).toHaveBeenCalledExactlyOnceWith(id, 0, pcm);
  });
  it('封口传递真实帧数和采样数；不完整不能冒充封口成功，恢复也拒绝非audio调用', () => {
    invoke('voice:recording-seal', { id: 99 }, id, true, 2, 640);

    expect(recordingStore.seal).not.toHaveBeenCalled();
    invoke('voice:recording-seal', audioSender, id, true, 2, 640);

    expect(recordingStore.seal).toHaveBeenCalledWith(id, true, { frames: 2, samples: 640 });
    recordingStore.seal.mockReturnValueOnce({ state: 'incomplete' });

    expect(() => invoke('voice:recording-seal', audioSender, id, true, 2, 640)).toThrow(
      'seal failed',
    );
    invoke('voice:file-recover', { id: 99 }, id);

    expect(voiceRunController.recoverFile).not.toHaveBeenCalled();
    invoke('voice:file-recover', audioSender, id);

    expect(voiceRunController.recoverFile).toHaveBeenCalledWith(id);
  });
});

it('[pressay-rf-2026-10-23-6] 手动恢复返回结构化限制原因且校验录音 UUID', async () => {
  const id = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
  fileRecovery.recoverForHistory.mockResolvedValueOnce({ ok: false, reason: 'request_rate' });
  const recover = handlers.get('recordings:recover')!;

  expect(() => recover({ sender: hubSender }, 'bad-id' as never)).toThrow();
  expect(fileRecovery.recoverForHistory).not.toHaveBeenCalled();
  expect(await recover({ sender: hubSender }, id as never)).toEqual({
    ok: false,
    reason: 'request_rate',
  });
  expect(fileRecovery.recoverForHistory).toHaveBeenCalledExactlyOnceWith(id, false);
  // Only strict true is considered for active retry; all other values are treated as starting or continuing the same recovery process.
  await recover({ sender: hubSender }, id as never, true as never);

  expect(fileRecovery.recoverForHistory).toHaveBeenLastCalledWith(id, true);

  await recover({ sender: hubSender }, id as never, 'yes' as never);

  expect(fileRecovery.recoverForHistory).toHaveBeenLastCalledWith(id, false);
});

it('历史列表给渲染层的是不含口述原文的视图，不直接交出存储行', () => {
  historyStore.listForRenderer.mockClear();

  expect(handlers.get('history:list')!({ sender: hubSender }, 50 as never)).toBe(historyRows);
  expect(historyStore.listForRenderer).toHaveBeenCalledExactlyOnceWith(50);
});

it('历史和录音读删拒绝非 Hub，Hub 的畸形参数也不进入存储层', async () => {
  const read = handlers.get('history:list')!;
  const remove = handlers.get('history:remove')!;
  const recordings = handlers.get('recordings:list')!;
  const removeRecording = handlers.get('recordings:remove')!;
  const hub = { sender: hubSender };
  const audio = { sender: audioSender };
  const id = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';

  expect(() => read(audio)).toThrow('Hub required');
  await expect(remove(audio, 'server-run' as never)).rejects.toThrow('Hub required');
  expect(() => recordings(audio)).toThrow('Hub required');
  expect(() => removeRecording(audio, id as never)).toThrow('Hub required');
  expect(() => read(hub, 1.5 as never)).toThrow();
  await expect(remove(hub, {} as never)).rejects.toThrow();
  expect(() => removeRecording(hub, 'bad-id' as never)).toThrow();
  expect(historyStore.listForRenderer).not.toHaveBeenCalled();
  expect(historyStore.find).not.toHaveBeenCalled();
  expect(historyStore.remove).not.toHaveBeenCalled();
  expect(recordingStore.list).not.toHaveBeenCalled();
  expect(fileRecovery.remove).not.toHaveBeenCalled();

  read(hub);
  await remove(hub, 'legacy-history-id' as never);
  recordings(hub);
  await removeRecording(hub, id as never);
  expect(historyStore.listForRenderer).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(historyStore.remove).toHaveBeenCalledExactlyOnceWith('legacy-history-id');
  expect(recordingStore.list).toHaveBeenCalledOnce();
  expect(fileRecovery.remove).toHaveBeenCalledExactlyOnceWith(id);
});

it('反馈只允许 Hub 发起，请求原样交给主进程的提交服务裁决', async () => {
  const request = {
    feedbackId: '0f6d3a5e-6f0b-4c0c-9a55-2c1d8a2f3b10',
    feedbackText: '识别错了',
    historyId: 'run-1',
    recordingId: null,
  };
  historyFeedback.submit.mockResolvedValueOnce({ status: 'sent', audio: 'none' });
  const send = handlers.get('history:send-feedback')!;

  expect(() => send({ sender: audioSender }, request as never)).toThrow('Hub required');
  expect(historyFeedback.submit).not.toHaveBeenCalled();
  await expect(send({ sender: hubSender }, request as never)).resolves.toEqual({
    status: 'sent',
    audio: 'none',
  });
  expect(historyFeedback.submit).toHaveBeenCalledExactlyOnceWith(request);
});

it('可用录音身份列表只给 Hub；渲染层没有读取音频字节的通道', () => {
  expect(() => handlers.get('recordings:list-playable')!({ sender: audioSender })).toThrow(
    'Hub required',
  );
  handlers.get('recordings:list-playable')!({ sender: hubSender });

  expect(recordingStore.listPlayable).toHaveBeenCalledOnce();
  // Playback recording: The audio bytes are only uploaded with feedback and used for file recognition within the main process, and are not passed to any window through IPC.
  expect(handlers.has('recordings:read-audio')).toBe(false);
  expect(recordingStore.readPlaybackAudio).not.toHaveBeenCalled();
});

it('删除合并行先清理对应录音，再删除历史，旧同名身份也能清理', async () => {
  const id = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
  for (const row of [{ id: 'server-run', recordingId: id }, { id }]) {
    historyRows.splice(0, historyRows.length, row);
    recordingStore.get.mockReturnValue({ id });
    await handlers.get('history:remove')!({ sender: hubSender }, row.id as never);
    expect(fileRecovery.remove).toHaveBeenLastCalledWith(id);
    expect(historyStore.remove).toHaveBeenLastCalledWith(row.id);
  }
});
it('录音删除等待期间换账户，不删除新账户历史；本机删除失败保留文字供重试', async () => {
  const id = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
  historyRows.push({ id: 'server-run', recordingId: id });
  recordingStore.get.mockReturnValue({ id });
  let done!: () => void;
  fileRecovery.remove.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      done = resolve;
    }),
  );
  const removal = handlers.get('history:remove')!({ sender: hubSender }, 'server-run' as never);
  ownerEpoch.bind('another-owner');
  done();
  await removal;

  expect(historyStore.remove).not.toHaveBeenCalled();
  fileRecovery.remove.mockRejectedValueOnce(new Error('cleanup failed'));

  await expect(
    handlers.get('history:remove')!({ sender: hubSender }, 'server-run' as never),
  ).rejects.toThrow('cleanup failed');
  expect(historyStore.remove).not.toHaveBeenCalled();
});

it('ASR 完成里程碑仅接受 audio renderer 的字符串 runId', () => {
  ipcMain.emit('voice:report-asr-finished', { sender: hubSender }, 'run-current');
  ipcMain.emit('voice:report-asr-finished', { sender: audioSender }, null);
  ipcMain.emit('voice:report-asr-finished', { sender: audioSender }, 42);

  expect(voiceRunController.reportAsrFinished).not.toHaveBeenCalled();
  ipcMain.emit('voice:report-asr-finished', { sender: audioSender }, 'run-current');

  expect(voiceRunController.reportAsrFinished).toHaveBeenCalledExactlyOnceWith('run-current');
});

describe('首次翻译 IPC 只接受当前语言选择窗口', () => {
  const invoke = (channel: string, sender: { id: number }, ...args: unknown[]): unknown =>
    handlers.get(channel)!({ sender }, ...(args as never[]));
  it('其他窗口不能查看、提交或取消选择', async () => {
    expect(invoke('translation-setup:get', hubSender)).toBeNull();
    expect(await invoke('translation-setup:select', hubSender, 'setup-1', 'en')).toMatchObject({
      ok: false,
    });
    invoke('translation-setup:cancel', hubSender, 'setup-1');

    expect(voiceRunController.translationSetup.select).not.toHaveBeenCalled();
    expect(voiceRunController.translationSetup.cancel).not.toHaveBeenCalled();
  });
  it('当前窗口通过请求身份完成选择，非法请求身份被拒绝', async () => {
    expect(invoke('translation-setup:get', translationSender)).toEqual({ requestId: 'setup-1' });
    expect(await invoke('translation-setup:select', translationSender, null, 'en')).toMatchObject({
      ok: false,
    });

    await invoke('translation-setup:select', translationSender, 'setup-1', 'en');

    expect(voiceRunController.translationSetup.select).toHaveBeenCalledWith('setup-1', 'en');
    invoke('translation-setup:cancel', translationSender, 'setup-1');

    expect(voiceRunController.translationSetup.cancel).toHaveBeenCalledWith('setup-1');
  });
});
