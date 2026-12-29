import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALERT_ACTION_SCHEMA, ALERT_IDS } from '../../src/shared/alerts.js';
import { NOTICE_COPIED_DWELL_MS } from '../../src/shared/surface-motion.js';

const mocks = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  const emitter = () => {
    const listeners = new Map<string, Set<Listener>>();
    return {
      on: vi.fn((event: string, listener: Listener) => {
        const set = listeners.get(event) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(event, set);
      }),
      off: vi.fn((event: string, listener: Listener) => listeners.get(event)?.delete(listener)),
      emit(event: string, ...args: unknown[]) {
        for (const listener of listeners.get(event) ?? []) listener(...args);
      },
      reset() {
        listeners.clear();
      },
    };
  };

  return {
    canRecover: vi.fn(() => false),
    isOnline: vi.fn(() => true),
    broadcast: vi.fn(),
    setAlertPresentation: vi.fn(),
    openHub: vi.fn(),
    openLogin: vi.fn(),
    permission: emitter(),
    permissionState: {
      accessibility: true,
      microphone: 'granted' as 'granted' | 'denied' | 'not-determined',
    },
    auth: emitter(),
    authSignedIn: true,
    authUserId: 'user-a',
    signOutReason: null as 'sign-out' | 'deleted' | 'invalidated' | null,
    quotaBackupEnabled: false,
    quota: null as null | {
      wordsUsedThisPeriod: number;
      wordsLimitPerPeriod: number | null;
      periodEndsAt: string;
      noticeLevel: 'none' | 'low' | 'exhausted';
    },
    account: emitter(),
    onboardingCompleted: true,
    settings: emitter(),
    update: emitter(),
    updateState: {
      status: 'idle' as
        | 'idle'
        | 'checking'
        | 'available'
        | 'downloading'
        | 'downloaded'
        | 'installing'
        | 'up-to-date'
        | 'error',
      currentVersion: '0.1.0',
      latestVersion: null as string | null,
      percent: 0,
      message: null as string | null,
    },
    openPermissionSettings: vi.fn(),
    openPrivacySettings: vi.fn(),
    installUpdate: vi.fn(),
    openExternal: vi.fn(),
    writeClipboard: vi.fn(),
    removeHistory: vi.fn(),
    findHistory: vi.fn(),
    getRecording: vi.fn(),
    removeRecording: vi.fn(),
    markCopied: vi.fn(() => true),
    forget: vi.fn(),
    unobserve: vi.fn(),
    device: {
      voiceShortcut: ['Fn'],
      quotaNoticeAcknowledgment: null as null | {
        ownerId: string;
        periodEndsAt: string;
        level: 'low' | 'exhausted';
      },
    },
    updateDevice: vi.fn(),
  };
});

vi.mock('../../src/main/storage/recording-store.js', () => ({
  recordingStore: { canRecover: mocks.canRecover, get: mocks.getRecording },
}));
vi.mock('../../src/main/storage/local-data.js', () => ({
  ownerEpoch: { guard: () => ({ valid: () => true }) },
}));
vi.mock('../../src/main/voice/file-recovery.js', () => ({
  fileRecovery: { remove: mocks.removeRecording },
}));

vi.mock('electron', () => ({ net: { isOnline: mocks.isOnline } }));
vi.mock('../../src/main/windows/window-manager.js', () => ({
  windowManager: {
    broadcast: mocks.broadcast,
    setAlertPresentation: mocks.setAlertPresentation,
    openHub: mocks.openHub,
    openLogin: mocks.openLogin,
  },
}));
vi.mock('../../src/main/account/auth-store.js', () => {
  const authStore = Object.assign(mocks.auth, {
    snapshot: () => ({
      quota: mocks.quota,
      quotaBackupEnabled: mocks.quotaBackupEnabled,
      user: mocks.authSignedIn ? { id: mocks.authUserId } : null,
    }),
  });
  Object.defineProperties(authStore, {
    isSignedIn: { get: () => mocks.authSignedIn },
    signOutReason: { get: () => mocks.signOutReason },
  });
  return { authStore };
});
vi.mock('../../src/main/system/native-helper.js', () => ({
  nativeHelper: { openPrivacySettings: mocks.openPrivacySettings },
}));
vi.mock('../../src/main/system/permission-monitor.js', () => ({
  permissionMonitor: Object.assign(mocks.permission, {
    current: () => mocks.permissionState,
    openSettings: mocks.openPermissionSettings,
  }),
}));
vi.mock('../../src/main/storage/device-store.js', () => ({
  deviceStore: {
    get: () => mocks.device,
    update: (patch: Partial<typeof mocks.device>) => {
      Object.assign(mocks.device, patch);
      mocks.updateDevice(patch);
      return mocks.device;
    },
  },
}));
vi.mock('../../src/main/account/account-store.js', () => ({
  accountStore: Object.assign(mocks.account, {
    preferences: () => ({ onboardingCompleted: mocks.onboardingCompleted }),
  }),
}));
vi.mock('../../src/main/settings/settings-view.js', () => ({
  settingsEvents: mocks.settings,
  resolveInterfaceLocale: () => 'en',
}));
vi.mock('../../src/main/dictionary/dictionary-store.js', () => ({
  dictionaryStore: { forget: mocks.forget, unobserve: mocks.unobserve },
}));
vi.mock('../../src/main/storage/history-store.js', () => ({
  historyStore: {
    find: mocks.findHistory,
    remove: mocks.removeHistory,
    markCopied: mocks.markCopied,
  },
}));
vi.mock('../../src/main/updates/update-service.js', () => ({
  updateService: Object.assign(mocks.update, {
    current: () => mocks.updateState,
    install: mocks.installUpdate,
  }),
}));
vi.mock('../../src/main/system/host-gateway.js', () => ({
  hostGateway: { openExternal: mocks.openExternal, writeClipboard: mocks.writeClipboard },
}));

const { DesktopNotifications, networkSettingsUriForPlatform, pasteShortcutForPlatform } =
  await import('../../src/main/notifications/desktop-notifications.js');

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.isOnline.mockReturnValue(true);
  mocks.canRecover.mockReturnValue(false);
  mocks.permissionState = { accessibility: true, microphone: 'granted' };
  mocks.authSignedIn = true;
  mocks.authUserId = 'user-a';
  mocks.signOutReason = null;
  mocks.quota = null;
  mocks.quotaBackupEnabled = false;
  mocks.onboardingCompleted = true;
  mocks.updateState = {
    status: 'idle',
    currentVersion: '0.1.0',
    latestVersion: null,
    percent: 0,
    message: null,
  };
  mocks.device.quotaNoticeAcknowledgment = null;
  for (const source of [
    mocks.permission,
    mocks.auth,
    mocks.account,
    mocks.settings,
    mocks.update,
  ]) {
    source.reset();
  }
});

describe('DesktopNotifications 模型', () => {
  const centers: InstanceType<typeof DesktopNotifications>[] = [];
  const createCenter = (): InstanceType<typeof DesktopNotifications> => {
    const center = new DesktopNotifications();
    centers.push(center);
    return center;
  };

  afterEach(() => {
    for (const center of centers.splice(0)) center.stopWatching();
    vi.useRealTimers();
  });

  it('可恢复录音只在确认可用时说明保存，并由按钮定位历史而不自动恢复', async () => {
    mocks.canRecover.mockReturnValue(true);
    const center = createCenter();
    center.showRunFailed('error.speech_unavailable', true, 'recording-id');
    const notice = center.current()!;

    expect(notice).toMatchObject({
      description: { key: 'alert.recording_saved_body' },
      actions: [{ action: 'view-recording', labelKey: 'action.view_recording' }],
    });

    await center.runAction('view-recording', notice.id, notice.instanceId);

    expect(mocks.openHub).toHaveBeenCalledWith('/history?recording=recording-id');
    expect(center.current()).toBeNull();
    mocks.canRecover.mockReturnValue(false);
    center.showRunFailed('error.speech_unavailable', true, 'recording-id');

    expect(center.current()?.actions).toEqual([]);
    expect(center.current()?.description?.key).toBe('alert.failure_speech_unavailable_body');
  });

  it('录音通知打开前再次验证，到期时撤下保存承诺并原位说明，不打开错误入口', async () => {
    mocks.canRecover.mockReturnValue(true);
    const center = createCenter();
    center.showRunFailed('error.unavailable', true, 'expired');
    const notice = center.current()!;
    mocks.canRecover.mockReturnValue(false);
    await center.runAction('view-recording', notice.id, notice.instanceId);

    expect(mocks.openHub).not.toHaveBeenCalled();
    expect(center.current()).toMatchObject({
      instanceId: notice.instanceId,
      actionError: { key: 'alert.recording_unavailable_body' },
    });
    expect(center.current()?.description).toBeUndefined();
    vi.advanceTimersByTime(10_000);

    expect(center.current()?.instanceId).toBe(notice.instanceId);
  });

  it('从通知删除已保留的口述时，先清理关联录音和恢复结果再删文字', async () => {
    const center = createCenter();
    const recordingId = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
    mocks.findHistory.mockReturnValueOnce({ id: 'server', recordingId });
    mocks.getRecording.mockReturnValueOnce({ id: recordingId });
    center.showRunKeptInHistory('server');
    const notice = center.current()!;
    await center.runAction('delete-run', notice.id, notice.instanceId);
    expect(mocks.removeRecording).toHaveBeenCalledWith(recordingId);
    expect(mocks.removeHistory).toHaveBeenCalledWith('server');
    expect(mocks.removeRecording).toHaveBeenCalledBefore(mocks.removeHistory);
    expect(center.current()).toBeNull();
  });

  it('删除失败留在原卡且暂停到期，重试成功后收起，不再额外弹通知', async () => {
    const center = createCenter();
    center.showRunKeptInHistory('delete-me');
    const notice = center.current()!;
    mocks.removeHistory.mockImplementationOnce(() => {
      throw new Error('storage failed');
    });
    await center.runAction('delete-run', notice.id, notice.instanceId);

    expect(center.current()).toMatchObject({
      instanceId: notice.instanceId,
      actionError: { key: 'alert.delete_failed' },
    });
    vi.advanceTimersByTime(10_000);

    expect(center.current()?.instanceId).toBe(notice.instanceId);

    await center.runAction('delete-run', notice.id, notice.instanceId);

    expect(center.current()).toBeNull();
    expect(mocks.removeHistory).toHaveBeenCalledTimes(2);
  });

  it('旧实例动作迟到失败不能改变新通知', async () => {
    let reject!: (reason: Error) => void;
    mocks.openPermissionSettings.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const center = createCenter();
    center.showVoiceInputUnverified();
    const old = center.current()!;
    const pending = center.runAction('open-accessibility-settings', old.id, old.instanceId);
    center.clearRunScoped();
    center.showRunFailed('error.request', true);
    const next = center.current()!;
    reject(new Error('late'));
    await pending;

    expect(center.current()).toEqual(next);
  });

  it('整理时连续点按只产生一个实例，不重新计时或在结束后补显重复回执', () => {
    const center = createCenter();
    center.showFinishing();
    const instanceId = center.current()!.instanceId;
    vi.advanceTimersByTime(1_000);
    for (let i = 0; i < 8; i++) center.showFinishing();

    expect(center.current()?.instanceId).toBe(instanceId);
    vi.advanceTimersByTime(1_400);

    expect(center.current()).toBeNull();
    center.showFinishing();

    expect(center.current()).toBeNull();
    center.dismissFinishing();
    center.showFinishing();

    expect(center.current()?.instanceId).not.toBe(instanceId);
    center.showRunFailed('error.request', true);

    expect(center.current()?.id).toBe(ALERT_IDS.failed);
  });

  it('低额度从实际可见起读满五秒，刷新不重置，同周期重启不重弹且保留托盘', () => {
    const center = createCenter();
    center.noteSurfaceVisible(false);
    const quota = {
      wordsUsedThisPeriod: 800,
      wordsLimitPerPeriod: 1000,
      periodEndsAt: '2026-12-01T00:00:00.000Z',
      noticeLevel: 'low' as const,
    };
    center.noteQuota(quota);
    vi.advanceTimersByTime(20_000);

    expect(mocks.updateDevice).not.toHaveBeenCalled();
    const instanceId = center.current()!.instanceId;
    center.noteSurfaceVisible(true);

    expect(mocks.updateDevice).toHaveBeenCalledWith({
      quotaNoticeAcknowledgment: {
        ownerId: 'user-a',
        periodEndsAt: quota.periodEndsAt,
        level: 'low',
      },
    });
    vi.advanceTimersByTime(2_000);
    center.noteQuota({ ...quota, wordsUsedThisPeriod: 850 });

    expect(center.current()?.instanceId).toBe(instanceId);
    vi.advanceTimersByTime(3_000);

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()?.id).toBe(ALERT_IDS.quotaLow);
    const restarted = createCenter();
    restarted.noteQuota(quota);

    expect(restarted.current()).toBeNull();
    restarted.noteDictateAttempt();
    restarted.noteQuota(quota);

    expect(restarted.current()).toBeNull();
    restarted.noteQuota({ ...quota, periodEndsAt: '2027-01-01T00:00:00.000Z' });

    expect(restarted.current()?.id).toBe(ALERT_IDS.quotaLow);
    restarted.noteQuota({ ...quota, noticeLevel: 'exhausted' });

    expect(restarted.current()?.id).toBe(ALERT_IDS.quotaExhausted);
  });

  it('中断后交付只留下最终去向与质量，关闭后不再补显旧中断回执', () => {
    const center = createCenter();
    center.showRunTruncated('speech_stream_lost');
    center.showDeliveryCopied('真实结果', 'saved', true);

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.injectFallback,
      description: { key: 'alert.raw_truncated_copied_body' },
      body: '真实结果',
    });
    center.dismiss(ALERT_IDS.injectFallback);

    expect(center.current()).toBeNull();
    center.clearRunScoped();
    center.showDeliveryCopied('下一段', undefined, false);

    expect(center.current()?.description?.key).toBe('alert.manual_paste');
  });

  it('中断后自动写入与指令结果保留质量说明，正常成功不新增通知', () => {
    const center = createCenter();
    center.showInsertedDelivery();

    expect(center.current()).toBeNull();
    center.showRunTruncated('speech_stream_lost');
    center.showInsertedDelivery();

    expect(center.current()?.title.key).toBe('alert.truncated_inserted_title');
    center.clearRunScoped();
    center.showRunTruncated('speech_stream_lost');
    center.showCommandModeResultCopied('生成结果');

    expect(center.current()).toMatchObject({
      presentation: 'result',
      description: { key: 'alert.command_truncated_body' },
    });
    center.dismiss(ALERT_IDS.injectFallback);

    expect(center.current()).toBeNull();
  });

  it('接续时的潜在缺字不会因合并通知而消失，最终去向仍保留质量说明', () => {
    const center = createCenter();
    center.showSpeechResumed();
    center.showDeliveryCopied('接续结果');

    expect(center.current()?.description?.key).toBe('alert.truncated_copied_body');
    center.dismiss(ALERT_IDS.injectFallback);

    expect(center.current()).toBeNull();
    center.clearRunScoped();
    center.showSpeechResumed();
    center.showInsertedDelivery();

    expect(center.current()?.title.key).toBe('alert.truncated_inserted_title');
  });

  it('更新通知不投影版本号，仍提供真实重启更新动作', () => {
    const center = createCenter();
    center.showUpdateReady('9.9.9');

    expect(center.current()).toMatchObject({
      title: { key: 'alert.update_ready' },
      actions: [{ action: 'install-update' }],
    });
    expect(center.current()?.title.values).toBeUndefined();
  });

  it('跨进程只输出 key/values，tone 与 scope 不在载荷里', () => {
    const center = createCenter();
    center.showRunFailed('error.request', true);

    expect(center.current()).toEqual(
      expect.objectContaining({
        id: ALERT_IDS.failed,
        instanceId: expect.any(String),
        title: { key: 'error.request' },
        description: { key: 'alert.failed_retry_body' },
        actions: [],
      }),
    );
    expect(center.current()).not.toHaveProperty('level');
    expect(center.current()).not.toHaveProperty('scope');
  });

  it('有留存文字时只显示历史去向和删除动作', () => {
    const center = createCenter();
    center.showRunKeptInHistory('history-cancelled');

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.keptInHistory,
      title: { key: 'alert.kept_in_history_title' },
    });
    expect(center.current()?.actions).toEqual([expect.objectContaining({ action: 'delete-run' })]);
  });

  it('网络恢复动作使用当前桌面平台的真实系统设置 URI', () => {
    expect(networkSettingsUriForPlatform('darwin')).toBe(
      'x-apple.systempreferences:com.apple.Network-Settings.extension',
    );
    expect(networkSettingsUriForPlatform('win32')).toBe('ms-settings:network-status');
  });

  it('回执按 FIFO 展示，后来者不抢占当前回执', () => {
    const center = createCenter();
    center.showProActivated();
    center.showRunFailed('error.request', false);

    expect(center.current()?.id).toBe(ALERT_IDS.proActivated);
    vi.advanceTimersByTime(5_000);

    expect(center.current()?.id).toBe(ALERT_IDS.failed);
  });

  it('blocking 与 ambient 各自在同档后来居上', () => {
    mocks.permissionState = { accessibility: false, microphone: 'denied' };
    const blocking = createCenter();
    blocking.startWatching();

    expect(blocking.current()?.id).toBe(ALERT_IDS.microphoneRequired);

    const ambient = createCenter();
    ambient.noteQuota({
      wordsUsedThisPeriod: 800,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt: '2026-09-01T00:00:00.000Z',
      noticeLevel: 'low',
    });
    ambient.showUpdateReady('0.9.0');

    expect(ambient.current()?.id).toBe(ALERT_IDS.updateReady);
  });

  it.each([
    { scenario: '初始空闲', idle: true },
    { scenario: '初始正在录音', idle: false },
  ])('下载就绪立即允许上屏，且语音活动切换不隐藏（$scenario）', ({ idle }) => {
    const center = createCenter();
    center.noteVoiceActivity(idle);
    center.startWatching();
    const state = {
      ...mocks.updateState,
      status: 'downloaded',
      latestVersion: '1.3.1',
      percent: 100,
    };
    mocks.update.emit('changed', state);
    const ready = center.current()!;

    expect(ready.id).toBe(ALERT_IDS.updateReady);
    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(ready, true);
    center.noteVoiceActivity(!idle);

    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(ready, true);
    center.noteVoiceActivity(idle);
    vi.advanceTimersByTime(60_000);

    expect(center.current()).toEqual(ready);
    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(ready, true);

    mocks.update.emit('changed', state);

    expect(center.current()).toEqual(ready);
    center.dismissByUser(ready.id, ready.instanceId);
    mocks.update.emit('changed', state);
    vi.advanceTimersByTime(60_000);

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()?.id).toBe(ALERT_IDS.updateReady);

    mocks.update.emit('changed', { ...state, latestVersion: '1.3.2' });

    expect(center.current()?.id).toBe(ALERT_IDS.updateReady);
    expect(center.current()?.instanceId).not.toBe(ready.instanceId);
    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(center.current(), true);
  });

  it.each(['checking', 'available', 'downloading', 'idle', 'installing', 'error'] as const)(
    '更新从 downloaded 进入 %s 时立即撤销 ready 事实',
    (status) => {
      const center = createCenter();
      center.startWatching();
      mocks.update.emit('changed', {
        ...mocks.updateState,
        status: 'downloaded',
        latestVersion: '0.9.0',
        percent: 100,
      });

      expect(center.current()?.id).toBe(ALERT_IDS.updateReady);
      expect(center.currentPassiveStatus()?.id).toBe(ALERT_IDS.updateReady);
      mocks.update.emit('changed', { ...mocks.updateState, status, latestVersion: '0.9.0' });

      expect(center.current()).toBeNull();
      expect(center.currentPassiveStatus()).toBeNull();
      vi.advanceTimersByTime(60_000);

      expect(center.current()).toBeNull();
    },
  );

  it('安装动作被接受就撤销 ready，不被安装器的异步收尾拖住', () => {
    mocks.installUpdate.mockReturnValueOnce(new Promise(() => {}));
    const center = createCenter();
    center.showUpdateReady('0.9.0');
    const ready = center.current()!;

    void center.runAction('install-update', ready.id, ready.instanceId);

    expect(mocks.installUpdate).toHaveBeenCalledOnce();
    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()).toBeNull();
  });

  it('空闲提示的快捷键参数保留键位结构，由呈现端按界面语言格式化', () => {
    const center = createCenter();
    center.showIdleTip(['RightAlt']);

    expect(center.current()?.title).toEqual({
      key: 'alert.idle_shortcut',
      values: { shortcut: { kind: 'shortcut', keys: ['RightAlt'] } },
    });
  });

  it('教学被真实任务打断后直接丢弃，不在任务结束后过时复现', () => {
    const center = createCenter();
    center.showIdleTip(['Fn']);

    expect(center.current()?.id).toBe(ALERT_IDS.idleTip);

    center.showFinishing();

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);
    vi.advanceTimersByTime(2_400);

    expect(center.current()).toBeNull();
  });

  it('表面隐藏时暂停余额，恢复后续计而非重置', () => {
    const center = createCenter();
    center.showFinishing();
    vi.advanceTimersByTime(1_000);

    center.noteSurfaceVisible(false);
    vi.advanceTimersByTime(10_000);

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);

    center.noteSurfaceVisible(true);
    vi.advanceTimersByTime(1_399);

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);
    vi.advanceTimersByTime(1);

    expect(center.current()).toBeNull();
  });

  it('stop → start 只重挂一套监听，并从原余额继续有限提示计时', () => {
    const center = createCenter();
    center.startWatching();
    center.startWatching();

    expect(mocks.permission.on).toHaveBeenCalledTimes(1);

    center.showFinishing();
    vi.advanceTimersByTime(1_000);
    center.stopWatching();
    vi.advanceTimersByTime(10_000);

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);

    center.startWatching();
    vi.advanceTimersByTime(1_399);

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);
    vi.advanceTimersByTime(1);

    expect(center.current()).toBeNull();
  });

  it('启动时已有就绪更新立即发布，恢复监听不重复提醒已关闭的同一版本', () => {
    const center = createCenter();
    mocks.updateState = {
      ...mocks.updateState,
      status: 'downloaded',
      latestVersion: '0.9.0',
      percent: 100,
    };
    center.noteVoiceActivity(false);
    center.startWatching();
    const ready = center.current()!;

    expect(ready.id).toBe(ALERT_IDS.updateReady);
    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(ready, true);
    center.dismissByUser(ready.id, ready.instanceId);
    center.stopWatching();
    center.startWatching();

    expect(center.current()).toBeNull();
  });

  it('移除非当前状态不重启当前回执的计时', () => {
    mocks.permissionState = { accessibility: false, microphone: 'granted' };
    const center = createCenter();
    center.startWatching();
    center.showFinishing();
    vi.advanceTimersByTime(1_000);

    mocks.permissionState = { accessibility: true, microphone: 'granted' };
    mocks.permission.emit('changed');
    vi.advanceTimersByTime(1_399);

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);
    vi.advanceTimersByTime(1);

    expect(center.current()).toBeNull();
  });

  it('用户可关权限状态，下一次受阻尝试从快照重现新实例', () => {
    mocks.permissionState = { accessibility: false, microphone: 'granted' };
    const center = createCenter();
    center.startWatching();
    const first = center.current();

    center.dismissByUser(first!.id, first!.instanceId);

    expect(center.current()).toBeNull();
    center.noteDictateAttempt();

    expect(center.current()?.id).toBe(ALERT_IDS.accessibilityRequired);
    expect(center.current()?.instanceId).not.toBe(first?.instanceId);
  });

  it('托盘镜像保留被关闭的当前状态、排除 run 回执，并随事实恢复消失', () => {
    mocks.permissionState = { accessibility: false, microphone: 'granted' };
    const center = createCenter();
    center.startWatching();
    const permission = center.current()!;

    center.dismissByUser(permission.id, permission.instanceId);

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()).toMatchObject({
      id: ALERT_IDS.accessibilityRequired,
      title: { key: 'alert.accessibility_title' },
    });

    center.showFinishing();

    expect(center.current()?.id).toBe(ALERT_IDS.finishing);
    expect(center.currentPassiveStatus()?.id).toBe(ALERT_IDS.accessibilityRequired);

    mocks.permissionState = { accessibility: true, microphone: 'granted' };
    mocks.permission.emit('changed');

    expect(center.currentPassiveStatus()).toBeNull();
  });

  it('认证失效事实由 AuthStore 记住，关闭后再次尝试仍能重现', () => {
    mocks.authSignedIn = false;
    mocks.signOutReason = 'invalidated';
    const center = createCenter();
    center.startWatching();
    const first = center.current();

    expect(first?.id).toBe(ALERT_IDS.signedOut);

    center.dismissByUser(first!.id, first!.instanceId);
    center.noteDictateAttempt();

    expect(center.current()?.id).toBe(ALERT_IDS.signedOut);
  });

  it('旧实例动作不能操作新提示，正文与 historyId 绑定到具体实例', async () => {
    const center = createCenter();
    center.showDeliveryBlocked('第一段', 'history-1');
    const old = center.current()!;
    center.dismissByUser(old.id, old.instanceId);
    center.showDeliveryBlocked('第二段', 'history-2');
    const current = center.current()!;

    await center.runAction('copy-to-clipboard', old.id, old.instanceId);

    expect(mocks.writeClipboard).not.toHaveBeenCalled();

    await center.runAction('copy-again', current.id, current.instanceId);

    expect(mocks.writeClipboard).not.toHaveBeenCalled();

    await center.runAction('copy-to-clipboard', current.id, current.instanceId);

    expect(mocks.writeClipboard).toHaveBeenCalledWith('第二段');
    expect(mocks.markCopied).toHaveBeenCalledWith('history-2');
  });

  it('降级到剪贴板的回执：确实存进历史时标题一并说出，没存进时只说剪贴板', () => {
    const center = createCenter();
    center.showDeliveryCopied('口述正文', 'history-1');

    expect(center.current()?.title).toEqual({ key: 'alert.delivery_copied_saved_title' });
    // When the spoken content isn't written down, users need to see this text first before deciding where to paste it.
    expect(center.current()?.body).toBe('口述正文');
    const blocked = createCenter();
    blocked.showDeliveryBlocked('口述正文', 'history-1');

    expect(blocked.current()?.body).toBe('口述正文');

    // Retention period "never", no history when the practice or account has been switched: cannot be said to have been saved to history.
    const unsaved = createCenter();
    unsaved.showDeliveryCopied('口述正文');

    expect(unsaved.current()?.title).toEqual({ key: 'alert.delivery_copied_title' });
  });

  it.each([
    [
      '重新复制',
      'copy-again',
      (center: ReturnType<typeof createCenter>) =>
        center.showDeliveryCopied('口述正文', 'history-1'),
    ],
    [
      '复制到剪贴板',
      'copy-to-clipboard',
      (center: ReturnType<typeof createCenter>) =>
        center.showDeliveryBlocked('口述正文', 'history-1'),
    ],
  ] as const)(
    '交付失败提示上点「%s」：翻为已复制态，片刻后整条撤下，不转成另一级提示',
    async (_label, action, show) => {
      vi.useFakeTimers();
      try {
        const center = createCenter();
        show(center);
        const notice = center.current()!;

        await center.runAction(action, notice.id, notice.instanceId);

        expect(mocks.writeClipboard).toHaveBeenCalledWith('口述正文');
        expect(mocks.markCopied).toHaveBeenCalledWith('history-1');
        // In-place copy error: After the user clicks to copy, it should not be left as is, nor should it be replaced with a new "Copied" message.
        expect(center.current()).toMatchObject({
          id: notice.id,
          instanceId: notice.instanceId,
          copied: true,
        });

        vi.advanceTimersByTime(NOTICE_COPIED_DWELL_MS);

        expect(center.current()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('指令模式结果通知上点「复制」：只翻按钮为已复制态，不弹新通知，片刻后整条通知自行消失', async () => {
    vi.useFakeTimers();
    try {
      const center = createCenter();
      center.showCommandModeResultCopied('敏捷的棕色狐狸跳过了那只懒狗。', 'history-1');
      const notice = center.current()!;

      expect(notice.presentation).toBe('result');
      expect(notice.copied).toBeUndefined();

      await center.runAction('copy-again', notice.id, notice.instanceId);

      expect(mocks.writeClipboard).toHaveBeenCalledWith('敏捷的棕色狐狸跳过了那只懒狗。');
      expect(mocks.markCopied).toHaveBeenCalledWith('history-1');
      // Same instance, same location: Only the "copied" field has been translated, the main text remains unchanged.
      expect(center.current()).toMatchObject({
        instanceId: notice.instanceId,
        copied: true,
        body: '敏捷的棕色狐狸跳过了那只懒狗。',
      });

      // Float in and stop after a moment, without taking a glance at the prompt: the user has received the text, and notifying would only seem to cause a hang.
      expect(NOTICE_COPIED_DWELL_MS).toBeLessThan(1_000);
      vi.advanceTimersByTime(NOTICE_COPIED_DWELL_MS - 1);

      expect(center.current()?.instanceId).toBe(notice.instanceId);
      vi.advanceTimersByTime(1);

      expect(center.current()?.instanceId).not.toBe(notice.instanceId);
    } finally {
      vi.useRealTimers();
    }
  });

  it('剪贴板写入失败时不改历史、不撤掉失败态', async () => {
    mocks.writeClipboard.mockImplementationOnce(() => {
      throw new Error('clipboard unavailable');
    });
    const center = createCenter();
    center.showDeliveryBlocked('正文', 'history-1');
    const alert = center.current()!;

    await center.runAction('copy-to-clipboard', alert.id, alert.instanceId);

    expect(mocks.markCopied).not.toHaveBeenCalled();
    expect(center.current()?.instanceId).toBe(alert.instanceId);
  });

  it('撤回练习通知只删除指定实例，不撤下其他结果或留下排队中的译文', () => {
    const center = createCenter();
    const other = center.showCommandModeResultCopied('正常使用的结果', 'history-1')!;
    const practice = center.showCommandModeResultCopied('练习译文')!;

    expect(center.current()?.instanceId).toBe(other);
    center.dismissInstance(practice);

    expect(center.current()?.instanceId).toBe(other);
    center.dismissInstance(other);

    expect(center.current()).toBeNull();
  });

  it('练习结果没有历史 ID，剪贴板失败仍保留完整结果与复制动作', async () => {
    vi.useFakeTimers();
    try {
      const center = createCenter();
      const id = center.showCommandModeResultBlocked('真实译文');
      const notice = center.current()!;

      expect(notice).toMatchObject({ instanceId: id, presentation: 'result', body: '真实译文' });
      mocks.writeClipboard.mockImplementationOnce(() => {
        throw new Error('clipboard unavailable');
      });
      await center.runAction('copy-to-clipboard', notice.id, notice.instanceId);

      expect(center.current()?.copied).not.toBe(true);
      expect(center.current()?.copyFailed).toBe(true);

      await center.runAction('copy-to-clipboard', notice.id, notice.instanceId);

      expect(center.current()?.copied).toBe(true);
      expect(center.current()?.copyFailed).not.toBe(true);
      expect(mocks.markCopied).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_400);

      expect(center.current()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('新版仅在交付后跨进将尽档弹出升级提示，耗尽刷新撤销该提示', () => {
    const before = {
      periodEndsAt: '2026-11-30T00:00:00Z',
      wordsLimitPerPeriod: 5000,
      wordsUsedThisPeriod: 3999,
      noticeLevel: 'none',
    } as const;
    const low = { ...before, wordsUsedThisPeriod: 4200, noticeLevel: 'low' } as const;
    const exhausted = { ...before, wordsUsedThisPeriod: 5200, noticeLevel: 'exhausted' } as const;
    mocks.quotaBackupEnabled = true;
    mocks.quota = low;
    const center = createCenter();
    center.startWatching();

    expect(center.current()).toBeNull();
    center.noteRealtimeQuotaAfterDelivery(before, low, 'another-owner');

    expect(center.current()).toBeNull();
    center.noteRealtimeQuotaAfterDelivery(before, low, 'user-a');

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.quotaLow,
      title: { key: 'alert.quota_week_low', values: { remaining: 800 } },
      description: { key: 'alert.quota_low_slow' },
      actions: [{ action: 'open-pro-pricing' }],
    });
    center.noteSurfaceVisible(true);

    expect(mocks.device.quotaNoticeAcknowledgment).toMatchObject({ level: 'low' });
    mocks.quota = exhausted;
    mocks.auth.emit('changed');
    center.noteRealtimeQuotaAfterDelivery(before, exhausted, 'user-a');

    expect(center.current()).toBeNull();
  });

  it('同一次额度备用保留慢速正文和购买动作，直到终态', () => {
    const center = createCenter();
    center.noteNetworkDemand(true);
    center.noteSpeechFallback(true);
    const first = center.current();

    expect(first).toMatchObject({
      id: ALERT_IDS.speechFallback,
      title: { key: 'alert.quota_backup_title' },
      description: { key: 'alert.speech_fallback_title' },
      actions: [{ action: 'open-pro-pricing' }],
    });
    center.noteSpeechFallback();

    expect(center.current()?.instanceId).toBe(first?.instanceId);
    center.clearRunScoped();

    expect(center.current()).toBeNull();
  });

  it('额度已读按周期和档位持久抑制，exhausted 可越过已读 low', () => {
    const periodEndsAt = '2026-09-01T00:00:00.000Z';
    const center = createCenter();
    center.noteQuota({
      wordsUsedThisPeriod: 800,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt,
      noticeLevel: 'low',
    });
    const low = center.current()!;

    expect(low.id).toBe(ALERT_IDS.quotaLow);
    center.dismissByUser(low.id, low.instanceId);

    expect(mocks.updateDevice).toHaveBeenCalledWith({
      quotaNoticeAcknowledgment: { ownerId: 'user-a', periodEndsAt, level: 'low' },
    });

    center.noteQuota({
      wordsUsedThisPeriod: 850,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt,
      noticeLevel: 'low',
    });

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()).toMatchObject({
      id: ALERT_IDS.quotaLow,
      title: { key: 'alert.quota_low_title', values: { remaining: 150 } },
    });

    const exhaustedQuota = {
      wordsUsedThisPeriod: 1_000,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt,
      noticeLevel: 'exhausted' as const,
    };
    mocks.quota = exhaustedQuota;
    center.noteQuota(exhaustedQuota);

    expect(center.current()?.id).toBe(ALERT_IDS.quotaExhausted);
    expect(center.current()?.description?.values?.time).toEqual({
      kind: 'date-time',
      value: periodEndsAt,
    });

    const exhausted = center.current()!;
    center.dismissByUser(exhausted.id, exhausted.instanceId);

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()?.id).toBe(ALERT_IDS.quotaExhausted);
    center.noteDictateAttempt();

    expect(center.current()?.id).toBe(ALERT_IDS.quotaExhausted);
    expect(center.current()?.instanceId).not.toBe(exhausted.instanceId);
  });

  it('额度已读绑定账户，同周期换账户也必须重新呈现', () => {
    const periodEndsAt = '2026-09-01T00:00:00.000Z';
    const quota = {
      wordsUsedThisPeriod: 800,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt,
      noticeLevel: 'low' as const,
    };
    mocks.device.quotaNoticeAcknowledgment = {
      ownerId: 'user-a',
      periodEndsAt,
      level: 'low',
    };
    const center = createCenter();

    center.noteQuota(quota);

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()?.id).toBe(ALERT_IDS.quotaLow);

    mocks.authUserId = 'user-b';
    center.noteQuota(quota);

    expect(center.current()?.id).toBe(ALERT_IDS.quotaLow);

    const current = center.current()!;
    center.dismissByUser(current.id, current.instanceId);

    expect(mocks.updateDevice).toHaveBeenLastCalledWith({
      quotaNoticeAcknowledgment: { ownerId: 'user-b', periodEndsAt, level: 'low' },
    });
  });

  it('429 先显示不编造周期的额度阻塞，旧快照与失败刷新不得撤销', () => {
    const center = createCenter();
    center.startWatching();

    center.noteQuotaCapabilityBlocked();

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.quotaExhausted,
      title: { key: 'alert.quota_exhausted_title' },
      actions: [{ action: 'open-pro-pricing' }],
    });
    expect(center.current()?.description).toEqual({ key: 'alert.quota_exhausted_body' });

    // During the pending /me period, other auths still have the old null values, and the new fact of 429 cannot be removed.
    mocks.quota = null;
    mocks.auth.emit('changed');

    expect(center.current()?.id).toBe(ALERT_IDS.quotaExhausted);

    // Old none, also not fresh /me successful receipt.
    mocks.quota = {
      wordsUsedThisPeriod: 0,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt: '2026-09-01T00:00:00.000Z',
      noticeLevel: 'none',
    };
    mocks.auth.emit('changed');

    expect(center.current()?.id).toBe(ALERT_IDS.quotaExhausted);
    expect(center.current()?.description).toEqual({ key: 'alert.quota_exhausted_body' });
  });

  it('退出账户时清掉 429 的账户域阻塞，不让下一账户继承', () => {
    const center = createCenter();
    center.startWatching();
    center.noteQuotaCapabilityBlocked();

    expect(center.current()?.id).toBe(ALERT_IDS.quotaExhausted);

    mocks.authSignedIn = false;
    mocks.signOutReason = 'sign-out';
    mocks.quota = null;
    mocks.auth.emit('changed');

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()).toBeNull();
  });

  it('fresh /me 成功后才用完整额度快照替换或解除 429 阻塞', () => {
    const center = createCenter();
    center.startWatching();
    center.noteQuotaCapabilityBlocked();
    const periodEndsAt = '2026-09-01T00:00:00.000Z';
    const exhausted = {
      wordsUsedThisPeriod: 1_000,
      wordsLimitPerPeriod: 1_000,
      periodEndsAt,
      noticeLevel: 'exhausted' as const,
    };

    mocks.auth.emit('quota-refreshed', exhausted);

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.quotaExhausted,
      description: {
        key: 'alert.quota_exhausted_reset_body',
        values: { time: { kind: 'date-time', value: periodEndsAt } },
      },
    });

    center.noteQuotaCapabilityBlocked();
    mocks.auth.emit('quota-refreshed', {
      ...exhausted,
      wordsUsedThisPeriod: 0,
      noticeLevel: 'none',
    });

    expect(center.current()).toBeNull();
    expect(center.currentPassiveStatus()).toBeNull();
  });

  it('holds learning while hovered, defers to delivery and accepts the active undo only once', async () => {
    const center = createCenter();
    const undo = vi.fn(() => true);
    center.showLearning([{ word: 'Pressay' }, { word: 'Soniox', reading: 'Sonics' }], undo);
    const entry = center.current()!;
    expect(entry.actions[0]?.labelKey).toBe('action.learn_all');
    vi.advanceTimersByTime(1000);
    center.holdLearning(entry.instanceId, true);
    vi.advanceTimersByTime(9000);
    center.holdLearning(entry.instanceId, false);
    center.showRunFailed('error.speech_unavailable', true);
    expect(center.current()?.id).not.toBe(entry.id);
    await center.runAction('undo-learning', entry.id, entry.instanceId);
    expect(undo).not.toHaveBeenCalled();
    center.dismissInstance(center.current()!.instanceId);
    vi.advanceTimersByTime(3999);
    expect(center.current()?.instanceId).toBe(entry.instanceId);
    await center.runAction('undo-learning', entry.id, entry.instanceId);
    await center.runAction('undo-learning', entry.id, entry.instanceId);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(center.current()?.title.key).toBe('alert.learn_done');
    vi.advanceTimersByTime(2400);
    expect(center.current()).toBeNull();
  });

  it('clears all learning callbacks on account change and expires after five seconds', () => {
    const center = createCenter();
    center.showLearning([{ word: 'DeepFlywheelWorkspace' }], () => true);
    expect(center.current()?.title.values?.word).toBe('DeepFly…rkspace');
    vi.advanceTimersByTime(5000);
    expect(center.current()).toBeNull();
    center.showLearning([{ word: 'First' }], () => true);
    center.showLearning([{ word: 'Next' }], () => true);
    center.clearLearning();
    expect(center.current()).toBeNull();
  });

  it('reports a failed undo without a false success or a persistent blocker', async () => {
    const center = createCenter();
    center.showLearning([{ word: 'Pressay', reading: 'Press say' }], () => {
      throw Error('disk');
    });
    const entry = center.current()!;
    expect(entry.title.key).toBe('alert.learn_reading');
    await center.runAction('undo-learning', entry.id, entry.instanceId);
    expect(center.current()?.title.key).toBe('alert.learn_conflict');
    vi.advanceTimersByTime(5000);
    expect(center.current()).toBeNull();
  });

  it('每个契约动作都有 producer 和主进程 handler', () => {
    const source = readFileSync(
      new URL('../../src/main/notifications/desktop-notifications.ts', import.meta.url),
      'utf8',
    );
    const handlersStart = source.indexOf('switch (binding.action)');
    expect(handlersStart).toBeGreaterThan(0);
    const producers = source.slice(source.indexOf('startWatching()'), handlersStart);
    const handlers = source.slice(handlersStart);
    for (const action of ALERT_ACTION_SCHEMA.options) {
      expect(producers, `${action} 缺 producer`).toContain(`action: '${action}'`);
      expect(handlers, `${action} 缺 handler`).toContain(`case '${action}'`);
    }
  });

  it('手动粘贴快捷键按平台选择', () => {
    expect(pasteShortcutForPlatform('darwin')).toBe('⌘V');
    expect(pasteShortcutForPlatform('win32')).toBe('Ctrl+V');
  });
  // The compatibility scenarios only lock in the current behaviors that have not been adjusted this round; subsequent rule modifications should update these assertions accordingly.
  it('纯重构保持现状：常驻交付回执会无限阻塞随后到达的权益回执', () => {
    const center = createCenter();
    center.showDeliveryCopied('正文', 'h1');
    center.showProActivated();
    vi.advanceTimersByTime(60_000);

    expect(center.current()?.id).toBe(ALERT_IDS.injectFallback);
    center.clearRunScoped();

    expect(center.current()).toBeNull();
  });
  it('更新通知在语音期间仍可见，优先级高于长按教学', () => {
    const center = createCenter();
    center.showUpdateReady('1.3.2');
    center.noteVoiceActivity(false);
    center.showHoldHint();

    expect(center.current()?.id).toBe(ALERT_IDS.updateReady);
    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: ALERT_IDS.updateReady }),
      true,
    );
  });
  it('纯重构保持现状：权限未恢复且未关闭，常驻阻塞仍在五秒后隐藏', () => {
    const center = createCenter();
    mocks.permissionState = { accessibility: false, microphone: 'granted' };
    center.startWatching();
    center.noteDictateAttempt();

    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: ALERT_IDS.accessibilityRequired }),
      true,
    );
    vi.advanceTimersByTime(5001);

    expect(center.current()?.id).toBe(ALERT_IDS.accessibilityRequired);
    expect(mocks.setAlertPresentation).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: ALERT_IDS.accessibilityRequired }),
      false,
    );
  });
  it('纯重构保持现状：没有历史 ID 的彻底投递失败仍输出固定的历史留存文案', () => {
    const center = createCenter();
    center.showDeliveryBlocked('仅在提示中保留的正文');

    expect(center.current()?.description?.key).toBe('alert.delivery_blocked_body');
  });
});

/** Offline prompt to speak at the run phase. */
describe('DesktopNotifications 离线与接续', () => {
  const centers: InstanceType<typeof DesktopNotifications>[] = [];
  const createCenter = (): InstanceType<typeof DesktopNotifications> => {
    const center = new DesktopNotifications();
    centers.push(center);
    return center;
  };

  afterEach(() => {
    for (const center of centers.splice(0)) center.stopWatching();
    vi.useRealTimers();
  });

  it('确认后还没开录时离线：弹「这次口述没有开始」', () => {
    const center = createCenter();
    mocks.isOnline.mockReturnValue(false);
    center.noteNetworkDemand(true);

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.offline,
      title: { key: 'alert.offline_title' },
    });
  });

  it('录音或整理中离线：直接显示「正在重连」，不弹「没有开始」；网络恢复不撤它，接上才撤', () => {
    const center = createCenter();
    center.noteNetworkDemand(true);
    center.noteRunInProgress();

    center.noteNetworkChanged(false);

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.speechReconnecting,
      title: { key: 'alert.speech_reconnecting_title' },
    });
    center.noteNetworkChanged(true);

    expect(center.current()?.id).toBe(ALERT_IDS.speechReconnecting);
    center.dismissSpeechReconnecting();

    expect(center.current()).toBeNull();
  });

  it('采音进程的在线状态优先于轮询；run 结束后回落并清掉进行中状态', () => {
    const center = createCenter();
    center.noteNetworkDemand(true);
    center.noteRunInProgress();
    mocks.isOnline.mockReturnValue(true);
    mocks.canRecover.mockReturnValue(false);
    center.noteNetworkChanged(false);

    expect(center.current()?.id).toBe(ALERT_IDS.speechReconnecting);
    center.dismissSpeechReconnecting();
    center.noteNetworkDemand(false);

    mocks.isOnline.mockReturnValue(false);
    center.noteNetworkDemand(true);

    expect(center.current()?.id).toBe(ALERT_IDS.offline);
  });

  it('离线提示在场时，网络类失败回执不再叠加', () => {
    const center = createCenter();
    mocks.isOnline.mockReturnValue(false);
    center.noteNetworkDemand(true);

    expect(center.current()?.id).toBe(ALERT_IDS.offline);

    center.showRunFailed('error.network', true);

    center.dismiss(ALERT_IDS.offline);

    expect(center.current()).toBeNull();
    center.showRunFailed('error.unavailable', true);

    expect(center.current()?.id).toBe(ALERT_IDS.failed);
  });
  it('没有保存成功的历史 ID 时不发布历史成功回执，正常空口述也不发布失败通知', () => {
    const center = createCenter();
    center.showRunKeptInHistory(null);

    expect(center.current()).toBeNull();
    center.showRunFailed('error.no_speech', true);

    expect(center.current()).toBeNull();
    center.showRunKeptInHistory('saved-record');

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.keptInHistory,
      actions: [{ action: 'delete-run', labelKey: 'action.delete_this' }],
    });
  });

  it('原话复制与失败沿用交付回执，不声称已写入；恢复策略改变时等待提示同步更新', () => {
    const center = createCenter();
    center.showDeliveryCopied('原话', 'h1', true);

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.injectFallback,
      description: { key: 'alert.raw_copied_body' },
    });
    center.clearRunScoped();
    center.showDeliveryBlocked('原话', undefined, true);

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.deliveryBlocked,
      description: { key: 'alert.raw_blocked_body' },
    });
    center.clearRunScoped();
    center.showSpeechReconnecting();
    center.noteSpeechFallback();

    expect(center.current()?.title.key).toBe('alert.speech_fallback_title');
  });

  it('fallback 立即提示且只发布一次，关闭后重连与重复事件不再打扰', () => {
    const center = createCenter();
    center.noteNetworkDemand(true);
    center.noteSpeechFallback();
    const first = center.current();

    expect(first).toMatchObject({
      id: ALERT_IDS.speechFallback,
      title: { key: 'alert.speech_fallback_title' },
    });
    expect(first?.description).toBeUndefined();
    center.noteSpeechFallback();

    expect(center.current()?.instanceId).toBe(first?.instanceId);
    center.dismiss(ALERT_IDS.speechFallback);
    center.showSpeechReconnecting();
    center.noteSpeechFallback();

    expect(center.current()).toBeNull();
    center.noteNetworkDemand(false);
    center.clearRunScoped();
    center.noteNetworkDemand(true);
    center.noteSpeechFallback();

    expect(center.current()?.id).toBe(ALERT_IDS.speechFallback);
    expect(center.current()?.instanceId).not.toBe(first?.instanceId);
  });

  it.each(['delivered', 'failed', 'silent', 'cancelled'] as const)(
    'fallback 提示在任务 %s 时撤销',
    (ending) => {
      const center = createCenter();
      center.noteNetworkDemand(true);
      center.noteSpeechFallback();
      if (ending === 'delivered') center.showInsertedDelivery();
      if (ending === 'failed') center.showRunFailed('error.unavailable', true);
      if (ending === 'silent') center.showRunFailed('error.no_speech', true);
      if (ending === 'cancelled') center.noteNetworkDemand(false);

      expect(center.current()?.id).not.toBe(ALERT_IDS.speechFallback);
      center.dismiss(ALERT_IDS.failed);

      expect(center.current()?.id).not.toBe(ALERT_IDS.speechFallback);
    },
  );

  it('剩余 1 字时选择英文单数文案，额度周期仍来自真实快照', () => {
    mocks.authSignedIn = true;
    mocks.authUserId = 'quota-singular-user';
    mocks.device.quotaNoticeAcknowledgment = null;
    const center = createCenter();
    center.noteQuota({
      wordsUsedThisPeriod: 999,
      wordsLimitPerPeriod: 1000,
      periodEndsAt: '2026-12-01T00:00:00.000Z',
      noticeLevel: 'low',
    });

    expect(center.current()).toMatchObject({
      id: ALERT_IDS.quotaLow,
      title: { key: 'alert.quota_low_title_one', values: { remaining: 1 } },
    });
  });
});
