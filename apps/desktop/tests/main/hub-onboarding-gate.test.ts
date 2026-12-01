import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Bootstrap gate in front of the main window.
 *
 * Actions such as startup, Dock, tray icon, menu selection, deep linking, and notifications all trigger `openHub`. The gate is located at this entry point.
 * When the guidance is not completed, they will all fall into the guidance window; adding a new entrance will not cause any omissions.
 */

vi.mock('electron', () => ({
  app: { getAppPath: () => '/tmp/pressay', getVersion: () => '0.0.0-test' },
  nativeTheme: { shouldUseDarkColors: false },
  screen: { getAllDisplays: () => [] },
  BrowserWindow: class {},
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { log: vi.fn(), event: vi.fn() },
}));
vi.mock('../../src/main/system/host-gateway.js', () => ({
  hostGateway: { openExternal: vi.fn() },
}));

const { windowManager } = await import('../../src/main/windows/window-manager.js');

type Opener = { create: (...args: unknown[]) => unknown };

describe('主窗口的引导闸门', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    windowManager.gateHubBehindOnboarding(() => false);
  });

  it('引导没走完时，任何打开主窗口的请求都只打开引导窗、不建主窗口', () => {
    const onboarding = { once: vi.fn() };
    const create = vi
      .spyOn(windowManager as unknown as Opener, 'create')
      .mockReturnValue(onboarding);
    windowManager.gateHubBehindOnboarding(() => true);

    for (const route of ['/home', '/settings', '/history', '/dictionary']) {
      expect(windowManager.openHub(route)).toBe(onboarding);
    }

    expect(create.mock.calls.map(([key]) => key)).toEqual(Array(4).fill('onboarding'));
  });

  it('引导走完后照常打开主窗口', () => {
    const hub = { once: vi.fn() };
    const create = vi.spyOn(windowManager as unknown as Opener, 'create').mockReturnValue(hub);

    expect(windowManager.openHub('/history')).toBe(hub);
    expect(create).toHaveBeenCalledExactlyOnceWith('hub', expect.any(Object));
  });
});

/** Entrance to recall and destination: Only the latter switches the page of the currently open main window. */
describe('主窗口的唤回', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    windowManager.gateHubBehindOnboarding(() => false);
  });

  function existingHub() {
    const hub = { webContents: { send: vi.fn() }, show: vi.fn(), focus: vi.fn() };
    vi.spyOn(windowManager, 'get').mockReturnValue(hub as never);
    return hub;
  }

  it('不带去处时停在原页面，只把窗口带到前台', () => {
    const hub = existingHub();

    expect(windowManager.openHub()).toBe(hub);
    expect(hub.webContents.send).not.toHaveBeenCalled();
    expect(hub.focus).toHaveBeenCalled();
  });

  it('带去处时切到该页面', () => {
    const hub = existingHub();

    windowManager.openHub('/history');

    expect(hub.webContents.send).toHaveBeenCalledWith('windows:hub-route-requested', '/history');
  });

  it('新建的主窗口落在首页', () => {
    let readyToShow = (): void => {};
    const hub = {
      once: vi.fn((_event: string, listener: () => void) => {
        readyToShow = listener;
      }),
      webContents: { send: vi.fn() },
      show: vi.fn(),
      focus: vi.fn(),
    };
    vi.spyOn(windowManager as unknown as Opener, 'create').mockReturnValue(hub);

    windowManager.openHub();
    readyToShow();

    expect(hub.webContents.send).toHaveBeenCalledWith('windows:hub-route-requested', '/home');
  });
});
