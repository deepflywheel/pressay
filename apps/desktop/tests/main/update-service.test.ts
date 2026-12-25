import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({
  getVersion: vi.fn(() => '43.4.1'),
  isPackaged: true,
}));
const autoUpdater = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    // The default exit point of electron-updater is console; after importing update-service, it must be set to null.
    logger: console as unknown,
    autoDownload: true,
    autoInstallOnAppQuit: false,
    autoRunAppAfterInstall: false,
    allowDowngrade: true,
    checkForUpdates: vi.fn(async () => undefined),
    downloadUpdate: vi.fn(async () => []),
    quitAndInstall: vi.fn(),
    on(event: string, listener: (...args: unknown[]) => void) {
      const eventListeners = listeners.get(event) ?? new Set();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    removeAllListeners() {
      listeners.clear();
    },
  };
});
const nativeAutoUpdater = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    on(event: string, listener: (...args: unknown[]) => void) {
      const eventListeners = listeners.get(event) ?? new Set();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    removeListener(event: string, listener: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(listener);
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    reset() {
      listeners.clear();
    },
  };
});
const macUpdateReadiness = vi.hoisted(() => ({
  enabled: false,
  prewarm: vi.fn(async (_bundleIdentifier: string) => 'scanned' as const),
}));
const nativeHelper = vi.hoisted(() => ({ stop: vi.fn() }));
const logger = vi.hoisted(() => ({ log: vi.fn() }));
const windowManager = vi.hoisted(() => ({ broadcast: vi.fn() }));
const runtimeProfile = vi.hoisted(() => ({
  allowsUpdater: true,
  identifier: 'ai.pressay.desktop',
}));

vi.mock('electron', () => ({ app, autoUpdater: nativeAutoUpdater }));
vi.mock('electron-updater', () => ({ default: { autoUpdater } }));
vi.mock('../../src/main/updates/mac-update-readiness.js', () => ({
  usesNativeMacUpdateReadiness: () => macUpdateReadiness.enabled,
  prewarmPreparedMacUpdate: (bundleIdentifier: string) =>
    macUpdateReadiness.prewarm(bundleIdentifier),
}));
vi.mock('../../src/main/system/native-helper.js', () => ({ nativeHelper }));
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger }));
vi.mock('../../src/main/windows/window-manager.js', () => ({ windowManager }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => runtimeProfile,
}));

const { UpdateService, updaterCacheDirectory } =
  await import('../../src/main/updates/update-service.js');

const clearCache = vi.fn();
let service: InstanceType<typeof UpdateService>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  autoUpdater.removeAllListeners();
  nativeAutoUpdater.reset();
  macUpdateReadiness.enabled = false;
  macUpdateReadiness.prewarm.mockResolvedValue('scanned');
  app.isPackaged = true;
  service = new UpdateService(clearCache);
  service.start();
});

afterEach(() => {
  service.stop();
  vi.useRealTimers();
});

describe('UpdateService', () => {
  it.each([
    { scenario: '开发运行', isPackaged: false },
    { scenario: '正式打包', isPackaged: true },
  ])('[pressay-rf-2026-11-04] $scenario时，更新信息返回同一个产品版本', ({ isPackaged }) => {
    app.isPackaged = isPackaged;
    const updates = new UpdateService(clearCache);

    expect(updates.current().currentVersion).toBe('0.0.0-test');
    expect(updates.current().currentVersion).not.toBe(app.getVersion());
  });

  it('electron-updater 自带的 console 出口在装载时即置空', () => {
    // After the parent process exits, stdout becomes disconnected. By default, the logger's console.info will throw an EPIPE exception, which is an uncaught exception in the Main process.
    expect(autoUpdater.logger).toBeNull();
  });

  it('事件和手动检查均通知准入刷新，已下载待安装仍检查后继版本', async () => {
    const checkRequested = vi.fn();
    service.setPolicyCheck(checkRequested.mockResolvedValue('deprecated'));
    await service.check();

    expect(checkRequested).toHaveBeenCalledTimes(1);

    await service.checkSilently();

    expect(checkRequested).toHaveBeenCalledTimes(2);
    autoUpdater.emit('update-downloaded', { version: '1.0.0' });
    autoUpdater.checkForUpdates.mockClear();
    await service.checkSilently();

    expect(checkRequested).toHaveBeenCalledTimes(3);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();

    await service.check();

    expect(checkRequested).toHaveBeenCalledTimes(4);
  });

  it('不再按启动延时或固定周期检查', async () => {
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('检查在途合并重复触发，完成后没有时间节流', async () => {
    let finish!: (value: undefined) => void;
    autoUpdater.checkForUpdates.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finish = resolve;
        }),
    );
    const first = service.checkSilently();
    await service.checkSilently();
    await service.check();

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    finish(undefined);
    await first;
    await service.checkSilently();

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('弹窗打开立即检查，期间跳过静默检查，关闭后恢复', async () => {
    await service.setDialogOpen(true);
    await service.checkSilently();

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    await service.setDialogOpen(false);
    await service.checkSilently();

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('下载尚未产生进度以及 macOS 安装准备期间均不重查、不删缓存', async () => {
    macUpdateReadiness.enabled = true;
    autoUpdater.emit('update-available', { version: '0.2.8' });
    await service.checkSilently();

    expect(clearCache).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });
    await Promise.resolve();
    await Promise.resolve();
    await service.checkSilently();

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('已准备版本不重复下载，检查不撤回安装入口，更高版本继续下载', async () => {
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('checking-for-update');
      expect(service.current().status).toBe('downloaded');
      autoUpdater.emit('update-available', { version: '0.2.8' });
    });
    await service.checkSilently();

    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(clearCache).not.toHaveBeenCalled();
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { version: '0.2.9' });
    });
    await service.checkSilently();

    expect(autoUpdater.downloadUpdate).toHaveBeenCalledOnce();
    expect(service.current()).toMatchObject({ status: 'available', latestVersion: '0.2.9' });
  });

  it('失败后下一事件立即重试，不等下一轮定时器', async () => {
    autoUpdater.checkForUpdates.mockRejectedValueOnce(new Error('network unavailable'));
    await service.checkSilently();

    expect(service.current().status).toBe('error');

    await service.checkSilently();

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('已就绪后的 feed 查询失败不作废安装包', async () => {
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      const error = new Error('network unavailable');
      autoUpdater.emit('error', error);
      throw error;
    });
    await service.checkSilently();

    expect(service.current()).toMatchObject({ status: 'downloaded', latestVersion: '0.2.8' });
    expect(clearCache).not.toHaveBeenCalled();
  });

  it('用户确认安装后，迟到的新版本不再启动下载或改写安装状态', async () => {
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });
    const installing = service.install();
    autoUpdater.emit('update-available', { version: '0.2.9' });

    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(service.current()).toMatchObject({ status: 'installing', latestVersion: '0.2.8' });
    await vi.advanceTimersByTimeAsync(3_000);
    await installing;
  });

  it('macOS 只在原生 Squirrel 就绪并通过 Gatekeeper 预扫描后允许安装', async () => {
    service.stop();
    macUpdateReadiness.enabled = true;
    service = new UpdateService(clearCache);
    service.start();

    autoUpdater.emit('update-downloaded', { version: '0.2.8' });

    expect(service.current().status).not.toBe('downloaded');

    nativeAutoUpdater.emit('update-downloaded');
    await vi.waitFor(() => expect(service.current().status).toBe('downloaded'));

    expect(macUpdateReadiness.prewarm).toHaveBeenCalledWith('ai.pressay.desktop');
    expect(service.current().latestVersion).toBe('0.2.8');
  });

  it('Gatekeeper 预扫描失败时不暴露可安装状态', async () => {
    service.stop();
    macUpdateReadiness.enabled = true;
    macUpdateReadiness.prewarm.mockRejectedValueOnce(new Error('Gatekeeper rejected'));
    service = new UpdateService(clearCache);
    service.start();

    autoUpdater.emit('update-downloaded', { version: '0.2.8' });
    nativeAutoUpdater.emit('update-downloaded');

    await vi.waitFor(() => expect(service.current().status).toBe('error'));

    expect(service.current().status).not.toBe('downloaded');
    expect(logger.log).toHaveBeenCalledWith('update', '失败：Gatekeeper rejected');
  });

  it('显式安装先展示说明，再按标准语义安装并重启', async () => {
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });

    const installing = service.install();

    expect(service.current()).toMatchObject({
      status: 'installing',
      latestVersion: '0.2.8',
    });
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000);
    await installing;

    expect(nativeHelper.stop).toHaveBeenCalledOnce();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('安装中的重复点击不会启动第二个系统安装器', async () => {
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });

    const first = service.install();
    const second = service.install();
    await vi.advanceTimersByTimeAsync(3_000);
    await Promise.all([first, second]);

    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('没有已下载更新时 install 不触发 helper 收尾或系统安装器', async () => {
    await service.install();
    await vi.advanceTimersByTimeAsync(12_000);

    expect(service.current().status).toBe('idle');
    expect(nativeHelper.stop).not.toHaveBeenCalled();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('启用自动重开，并为失败留下可诊断的原始日志', () => {
    expect(autoUpdater.autoRunAppAfterInstall).toBe(true);

    autoUpdater.emit('error', new Error('App Still Running Error'));

    expect(logger.log).toHaveBeenCalledWith('update', '失败：App Still Running Error');
    expect(service.current().status).toBe('error');
    expect(service.current().message).toContain('退出 Pressay');
  });
});

describe('下载缓存', () => {
  it('每次检查前先删失败或过期的旧下载，而不是只在启动时删一次', async () => {
    // The start() method no longer performs cleanup: Cleanup is part of the "check" process, and the first scheduled check naturally includes it.
    expect(clearCache).not.toHaveBeenCalled();

    await service.check();

    expect(clearCache).toHaveBeenCalledTimes(1);

    await service.check();

    expect(clearCache).toHaveBeenCalledTimes(2);
  });

  it('已下载待安装仍检查，但成功下载缓存留给安装器', async () => {
    autoUpdater.emit('update-downloaded', { version: '0.2.8' });

    await service.check();

    expect(clearCache).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('下载进行中的检查不清缓存——删掉它就是删半截下载', async () => {
    autoUpdater.emit('download-progress', { percent: 40 });

    expect(service.current().status).toBe('downloading');

    await service.check();

    expect(clearCache).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('缓存目录按 updater 的规则推算：app-update.yml 的目录名，macOS 在 ~/Library/Caches、Windows 在 %LOCALAPPDATA%', () => {
    expect(
      updaterCacheDirectory({
        platform: 'darwin',
        home: '/Users/u',
        resourcesPath: '/nonexistent',
      }),
    ).toBe(path.join('/Users/u', 'Library', 'Caches', '@pressaydesktop-updater'));
    expect(
      updaterCacheDirectory({
        platform: 'win32',
        home: 'C:\\Users\\u',
        localAppData: 'C:\\Users\\u\\AppData\\Local',
        resourcesPath: '/nonexistent',
      }),
    ).toMatch(/@pressaydesktop-updater$/u);
  });
});
