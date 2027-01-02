import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { screen, windowManager, nativeHelper, runtimeState } = vi.hoisted(() => ({
  screen: {
    getCursorScreenPoint: vi.fn(),
    getDisplayNearestPoint: vi.fn(),
    getPrimaryDisplay: vi.fn(),
    getAllDisplays: vi.fn(),
    screenToDipRect: vi.fn(),
    dipToScreenRect: vi.fn(),
  },
  windowManager: { syncSurfacesToAnchor: vi.fn() },
  nativeHelper: {
    anchorBounds: vi.fn(),
    watchSystemBar: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
  runtimeState: { hostNeutral: false },
}));

vi.mock('electron', () => ({ screen }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  isHostNeutralRuntime: () => runtimeState.hostNeutral,
}));
vi.mock('../../src/main/windows/window-manager.js', () => ({ windowManager }));
vi.mock('../../src/main/system/native-helper.js', () => ({ nativeHelper }));

// Using a real host gateway, covering the entire main process link from mouse selection to window repositioning.
const { hostGateway } = await import('../../src/main/system/host-gateway.js');
const { SurfaceAnchor } = await import('../../src/main/windows/surface-anchor.js');
const PRIMARY = {
  id: 3,
  bounds: { x: 0, y: 0, width: 1512, height: 1015 },
  workArea: { x: 0, y: 25, width: 1512, height: 920 },
};
const SECONDARY = {
  id: 7,
  bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
  workArea: { x: -1920, y: 0, width: 1920, height: 1080 },
};

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe('鼠标跨屏锚定', () => {
  let anchor: InstanceType<typeof SurfaceAnchor>;
  beforeEach(() => {
    vi.useFakeTimers();
    runtimeState.hostNeutral = false;
    screen.getPrimaryDisplay.mockReturnValue(PRIMARY);
    screen.getAllDisplays.mockReturnValue([PRIMARY, SECONDARY]);
    screen.getCursorScreenPoint.mockReturnValue({ x: -600, y: 200 });
    screen.getDisplayNearestPoint.mockReturnValue(SECONDARY);
    screen.dipToScreenRect.mockImplementation((_window, rect) => rect);
    screen.screenToDipRect.mockImplementation((_window, rect) => rect);
    nativeHelper.watchSystemBar.mockResolvedValue({ occupied: true, top: 941 });
    hostGateway.setSurfaceAnchorDisplay(PRIMARY.id);
    hostGateway.setSystemBarTop(undefined);
    anchor = new SurfaceAnchor();
  });

  afterEach(() => {
    anchor.stop();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('启动立即按鼠标选屏，不查询前台应用或口述目标', async () => {
    anchor.start();
    await settle();

    expect(screen.getDisplayNearestPoint).toHaveBeenCalledWith({ x: -600, y: 200 });
    expect(hostGateway.surfaceDisplay().id).toBe(SECONDARY.id);
    expect(nativeHelper.anchorBounds).not.toHaveBeenCalled();
    expect(windowManager.syncSurfacesToAnchor).toHaveBeenCalled();
    expect(nativeHelper.watchSystemBar).toHaveBeenCalledWith(SECONDARY.bounds, expect.any(Number));
  });

  it('每 100ms 跟随跨屏，同屏鼠标移动不触发窗口迁移', async () => {
    nativeHelper.watchSystemBar.mockResolvedValue(null);
    anchor.start();
    await settle();
    windowManager.syncSurfacesToAnchor.mockClear();
    screen.getCursorScreenPoint.mockReturnValue({ x: -10, y: 500 });
    await vi.advanceTimersByTimeAsync(100);

    expect(windowManager.syncSurfacesToAnchor).not.toHaveBeenCalled();
    screen.getDisplayNearestPoint.mockReturnValue(PRIMARY);
    await vi.advanceTimersByTimeAsync(99);

    expect(hostGateway.surfaceDisplay().id).toBe(SECONDARY.id);

    await vi.advanceTimersByTimeAsync(1);

    expect(hostGateway.surfaceDisplay().id).toBe(PRIMARY.id);
    expect(windowManager.syncSurfacesToAnchor).toHaveBeenCalledTimes(1);
    // In the subsequent phase, the freeze screen entrance is not available, and the cross-screen functionality continues to be effective.
    screen.getDisplayNearestPoint.mockReturnValue(SECONDARY);
    await vi.advanceTimersByTimeAsync(100);

    expect(hostGateway.surfaceDisplay().id).toBe(SECONDARY.id);
    expect(nativeHelper.anchorBounds).not.toHaveBeenCalled();
  });

  it('拔掉当前屏幕后按鼠标重新选屏', async () => {
    anchor.start();
    await settle();
    screen.getAllDisplays.mockReturnValue([PRIMARY]);
    screen.getDisplayNearestPoint.mockReturnValue(PRIMARY);
    await vi.advanceTimersByTimeAsync(100);

    expect(hostGateway.surfaceDisplay().id).toBe(PRIMARY.id);
  });

  it('跨屏立即清除旧屏系统栏事实，在新事实到达前用新屏可用区域兜底', () => {
    hostGateway.setSystemBarTop(800);
    hostGateway.setSurfaceAnchorDisplay(SECONDARY.id);

    expect(hostGateway.systemBarTop()).toBe(1080);
  });

  it('系统栏不在场写回 null，表面因此落物理底边', async () => {
    nativeHelper.watchSystemBar.mockResolvedValue({ occupied: false, top: null });
    anchor.start();
    await settle();

    expect(hostGateway.systemBarTop()).toBe(null);
  });

  it('在场但量不出上沿时使用所在屏可用区域下沿', async () => {
    nativeHelper.watchSystemBar.mockResolvedValue({ occupied: true, top: null });
    anchor.start();
    await settle();

    expect(hostGateway.systemBarTop()).toBe(1080);
  });

  it('系统栏翻转走原生推送，不等下一拍鼠标轮询', async () => {
    anchor.start();
    await settle();
    const registered = nativeHelper.on.mock.calls.find(([event]) => event === 'system-bar');

    expect(registered).toBeDefined();
    windowManager.syncSurfacesToAnchor.mockClear();
    (registered![1] as (occupancy: { occupied: boolean; top: number | null }, id: number) => void)(
      {
        occupied: true,
        top: 942,
      },
      nativeHelper.watchSystemBar.mock.calls[0]![1],
    );

    expect(hostGateway.systemBarTop()).toBe(942);
    expect(windowManager.syncSurfacesToAnchor).toHaveBeenCalled();
    anchor.stop();

    expect(nativeHelper.off).toHaveBeenCalledWith('system-bar', registered![1]);
  });

  it.each(['win32', 'darwin'])('rejects late system bar pushes on %s', async (platform) => {
    const original = process.platform;
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      if (platform === 'win32') {
        screen.dipToScreenRect.mockImplementation((_window, rect) => ({
          ...rect,
          x: rect.x * 2,
          width: rect.width * 2,
          height: rect.height * 2,
        }));
        screen.screenToDipRect.mockImplementation((_window, rect) => ({ ...rect, y: rect.y / 2 }));
      }
      anchor.start();
      await settle();
      const listener = nativeHelper.on.mock.calls.find(([event]) => event === 'system-bar')![1];
      const oldId = nativeHelper.watchSystemBar.mock.calls[0]![1];
      if (platform === 'win32') {
        listener({ occupied: true, top: 2000 }, oldId);
        expect(screen.screenToDipRect).toHaveBeenCalledWith(null, {
          x: -3840,
          y: 2000,
          width: 1,
          height: 1,
        });
        expect(hostGateway.systemBarTop()).toBe(1000);
        screen.screenToDipRect.mockImplementation((_window, rect) => rect);
      }
      screen.getDisplayNearestPoint.mockReturnValue(PRIMARY);
      await vi.advanceTimersByTimeAsync(100);
      listener({ occupied: true, top: 777 }, oldId);
      expect(hostGateway.systemBarTop()).toBe(941);
      listener({ occupied: true, top: 900 }, nativeHelper.watchSystemBar.mock.calls[1]![1]);
      expect(hostGateway.systemBarTop()).toBe(900);
    } finally {
      Object.defineProperty(process, 'platform', { value: original });
    }
  });

  it('系统栏查不到时保留同屏上次结论', async () => {
    screen.getDisplayNearestPoint.mockReturnValue(PRIMARY);
    hostGateway.setSystemBarTop(900);
    nativeHelper.watchSystemBar.mockResolvedValue(null);
    anchor.start();
    await settle();

    expect(hostGateway.systemBarTop()).toBe(900);
  });

  it('系统栏请求在途不阻塞鼠标跨屏，也不把旧屏的迟到结论应用到新屏', async () => {
    let release!: (value: { occupied: boolean; top: number }) => void;
    nativeHelper.watchSystemBar.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    anchor.start();
    await settle();
    screen.getDisplayNearestPoint.mockReturnValue(PRIMARY);
    await vi.advanceTimersByTimeAsync(100);

    expect(hostGateway.surfaceDisplay().id).toBe(PRIMARY.id);
    expect(nativeHelper.watchSystemBar).toHaveBeenCalledTimes(1);
    release({ occupied: true, top: 777 });
    await settle();

    expect(hostGateway.systemBarTop()).toBe(945);

    await vi.advanceTimersByTimeAsync(100);

    expect(nativeHelper.watchSystemBar).toHaveBeenLastCalledWith(
      PRIMARY.bounds,
      expect.any(Number),
    );
    expect(hostGateway.systemBarTop()).toBe(941);
  });

  it('宿主中立不读取真实鼠标或系统栏，默认使用主显示器', async () => {
    runtimeState.hostNeutral = true;
    anchor.start();
    await vi.advanceTimersByTimeAsync(300);

    expect(hostGateway.cursorDisplay().id).toBe(PRIMARY.id);
    expect(hostGateway.surfaceDisplay().id).toBe(PRIMARY.id);
    expect(screen.getCursorScreenPoint).not.toHaveBeenCalled();
    expect(nativeHelper.watchSystemBar).not.toHaveBeenCalled();
  });

  it('重复启动不增加轮询，停止后不再追踪鼠标', async () => {
    anchor.start();
    anchor.start();
    await settle();

    expect(screen.getCursorScreenPoint).toHaveBeenCalledTimes(1);
    anchor.stop();
    await vi.advanceTimersByTimeAsync(300);

    expect(screen.getCursorScreenPoint).toHaveBeenCalledTimes(1);
  });
});
