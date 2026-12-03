import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nativeHelper = vi.hoisted(() => ({
  isRunning: true,
  permissions: vi.fn(),
  requestMicrophone: vi.fn(),
  openPrivacySettings: vi.fn(),
  restart: vi.fn(),
  startKeyMonitor: vi.fn(),
  stopKeyMonitor: vi.fn(),
}));
const systemPermission = vi.hoisted(() => ({
  accessibility: vi.fn((helperReported: boolean) => helperReported),
  requestAccessibility: vi.fn(),
  microphone: vi.fn(
    (helperReported: 'granted' | 'denied' | 'restricted' | 'not-determined') => helperReported,
  ),
  requestMicrophone: vi.fn(),
  resetStaleAccessibility: vi.fn(),
}));

vi.mock('../../src/main/system/native-helper.js', () => ({ nativeHelper }));
vi.mock('../../src/main/system/system-permission.js', () => ({ systemPermission }));

const { PermissionMonitor } = await import('../../src/main/system/permission-monitor.js');

const grantedStopped = {
  accessibility: true,
  microphone: 'granted' as const,
  keyMonitorRunning: false,
};
const grantedRunning = { ...grantedStopped, keyMonitorRunning: true };
const denied = {
  accessibility: false,
  microphone: 'granted' as const,
  keyMonitorRunning: false,
};

let monitor: InstanceType<typeof PermissionMonitor>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  nativeHelper.isRunning = true;
  nativeHelper.startKeyMonitor.mockResolvedValue(true);
  nativeHelper.stopKeyMonitor.mockResolvedValue(undefined);
  nativeHelper.restart.mockResolvedValue(undefined);
  systemPermission.accessibility.mockImplementation((helperReported: boolean) => helperReported);
  systemPermission.microphone.mockImplementation((helperReported) => helperReported);
  systemPermission.requestMicrophone.mockResolvedValue(true);
  systemPermission.resetStaleAccessibility.mockResolvedValue(undefined);
  monitor = new PermissionMonitor();
});

afterEach(() => {
  monitor.stop();
  vi.useRealTimers();
});

describe('PermissionMonitor', () => {
  it('首次真实快照有授权时先启动按键监听，再返回可用状态', async () => {
    nativeHelper.permissions
      .mockResolvedValueOnce(grantedStopped)
      .mockResolvedValueOnce(grantedRunning);

    await expect(monitor.start()).resolves.toEqual(grantedRunning);

    expect(nativeHelper.startKeyMonitor).toHaveBeenCalledOnce();
  });

  it('macOS 以主应用身份为授权事实源，不让独立 helper 误报未授权', async () => {
    systemPermission.accessibility.mockReturnValue(true);
    nativeHelper.permissions.mockResolvedValueOnce(denied).mockResolvedValueOnce({
      ...denied,
      keyMonitorRunning: true,
    });

    await expect(monitor.start()).resolves.toEqual(grantedRunning);

    expect(systemPermission.accessibility).toHaveBeenCalledWith(false);
    expect(nativeHelper.startKeyMonitor).toHaveBeenCalledOnce();
  });

  it('重新检测只读主应用权限，不再反复重启 helper', async () => {
    nativeHelper.permissions.mockResolvedValue(denied);
    await monitor.start();

    await expect(monitor.refreshAccessibility()).resolves.toEqual(denied);

    expect(nativeHelper.restart).not.toHaveBeenCalled();
  });

  it('旧安装修复只清 TCC 记录，等 helper ready 后再重新申请', async () => {
    nativeHelper.permissions.mockResolvedValue(denied);
    await monitor.start();

    await expect(monitor.repairAccessibility()).resolves.toEqual(denied);

    expect(nativeHelper.stopKeyMonitor).toHaveBeenCalledOnce();
    expect(systemPermission.resetStaleAccessibility).toHaveBeenCalledOnce();
    expect(nativeHelper.restart).toHaveBeenCalledOnce();
    expect(systemPermission.requestAccessibility).toHaveBeenCalledOnce();
    expect(nativeHelper.openPrivacySettings).toHaveBeenCalledWith('accessibility');
  });

  it('修复前重新检查刚生效的系统授权，避免清除有效授权', async () => {
    nativeHelper.permissions.mockResolvedValueOnce(denied).mockResolvedValueOnce(grantedRunning);
    await monitor.start();

    await expect(monitor.repairAccessibility()).resolves.toEqual(grantedRunning);

    expect(systemPermission.resetStaleAccessibility).not.toHaveBeenCalled();
    expect(nativeHelper.restart).not.toHaveBeenCalled();
  });

  it('并发轮询共用同一个请求，避免权限与重启请求互相踩掉', async () => {
    let resolvePermissions: ((state: typeof denied) => void) | undefined;
    nativeHelper.permissions.mockReturnValueOnce(
      new Promise<typeof denied>((resolve) => {
        resolvePermissions = resolve;
      }),
    );

    const starting = monitor.start();
    const refreshing = monitor.refreshAccessibility();
    resolvePermissions?.(denied);

    await expect(Promise.all([starting, refreshing])).resolves.toEqual([denied, denied]);
    expect(nativeHelper.permissions).toHaveBeenCalledOnce();
  });

  it('打开系统设置仍走统一原生入口', async () => {
    nativeHelper.openPrivacySettings.mockResolvedValue(undefined);

    await monitor.openSettings('accessibility');

    expect(nativeHelper.openPrivacySettings).toHaveBeenCalledWith('accessibility');
  });

  it('运行中撤销辅助功能会主动拆掉 event tap', async () => {
    nativeHelper.permissions
      .mockResolvedValueOnce(grantedRunning)
      .mockResolvedValueOnce({ ...grantedRunning, accessibility: false });
    systemPermission.accessibility.mockReturnValueOnce(true).mockReturnValueOnce(false);

    await monitor.start();
    await monitor.refreshAccessibility();

    expect(nativeHelper.stopKeyMonitor).toHaveBeenCalledOnce();
  });

  it('启动时发现未授权却残留旧 tap 也会主动拆除', async () => {
    nativeHelper.permissions.mockResolvedValue({ ...denied, keyMonitorRunning: true });

    await expect(monitor.start()).resolves.toEqual(denied);

    expect(nativeHelper.stopKeyMonitor).toHaveBeenCalledOnce();
  });
});
