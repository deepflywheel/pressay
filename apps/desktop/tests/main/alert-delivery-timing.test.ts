import { performance } from 'node:perf_hooks';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, nativeTheme: {}, screen: {} }));
vi.mock('../../src/main/system/host-gateway.js', () => ({ hostGateway: {} }));
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger: {} }));

const { windowManager } = await import('../../src/main/windows/window-manager.js');
const manager = windowManager as unknown as {
  alertPresentation: { instanceId: string } | null;
  alertOnScreen: boolean;
  alertSizeMeasured: boolean;
  alertVisibleAt: { instanceId: string; at: number } | null;
  applySurfacePresentation(): void;
  positionAlert(): void;
  raiseAlertWithinFamily(): void;
  alertRevealReady(): boolean;
  scheduleSurfaceWindowLevelReconciliation(): void;
  notifyAlertSurfaceVisibility(): void;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('通知须量好尺寸且窗口可见才冻结交付时间，重复显示不重计', async () => {
  vi.useFakeTimers();
  let visible = false;
  const alert = {
    isVisible: () => visible,
    showInactive: () => {
      visible = true;
    },
    setAlwaysOnTop: vi.fn(),
  };
  vi.spyOn(windowManager, 'get').mockImplementation((key) =>
    key === 'alert' ? (alert as never) : null,
  );
  vi.spyOn(manager, 'positionAlert').mockImplementation(() => undefined);
  vi.spyOn(manager, 'raiseAlertWithinFamily').mockImplementation(() => undefined);
  vi.spyOn(manager, 'alertRevealReady').mockReturnValue(true);
  vi.spyOn(manager, 'scheduleSurfaceWindowLevelReconciliation').mockImplementation(() => undefined);
  vi.spyOn(manager, 'notifyAlertSurfaceVisibility').mockImplementation(() => undefined);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(400);
  manager.alertVisibleAt = null;
  manager.alertPresentation = { instanceId: 'result-1' };
  manager.alertOnScreen = true;
  manager.alertSizeMeasured = false;
  const received = vi.fn();
  const result = windowManager.whenAlertVisible('result-1').then(received);
  manager.applySurfacePresentation();
  await Promise.resolve();

  expect(received).not.toHaveBeenCalled();
  manager.alertSizeMeasured = true;
  manager.applySurfacePresentation();
  await result;

  expect(received).toHaveBeenCalledExactlyOnceWith(400);
  clock.mockReturnValue(900);
  manager.applySurfacePresentation();

  expect(await windowManager.whenAlertVisible('result-1')).toBe(400);
});

it('通知没有显示回执时不猜测耗时，释放等待者', async () => {
  vi.useFakeTimers();
  const waiting = windowManager.whenAlertVisible('never-shown');
  await vi.advanceTimersByTimeAsync(20_000);

  expect(await waiting).toBeNull();
});
