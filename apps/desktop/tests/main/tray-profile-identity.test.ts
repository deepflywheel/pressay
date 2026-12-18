import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The resident menu bar slots belong to the OS entry.
 *
 * Previously, the tray loaded the same trayTemplate.png without conditions. The only distinguishing factor was the tooltip.
 * During parallel development, the Dev and production icons on the menu bar are exactly the same.
 * And the tooltip requires the user to be suspicious before hovering over it—two slots with the same icon won't arouse suspicion.
 */
const trayInstance = {
  setToolTip: vi.fn(),
  setTitle: vi.fn(),
  on: vi.fn(),
  popUpContextMenu: vi.fn(),
  destroy: vi.fn(),
};

vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0' },
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: { createFromPath: vi.fn(() => ({ setTemplateImage: vi.fn() })) },
  Tray: vi.fn(function Tray() {
    return trayInstance;
  }),
}));

const profile = {
  kind: 'development',
  displayName: 'Pressay Dev',
  visualLabel: 'DEV' as string | null,
};

vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => profile,
  isHostNeutralRuntime: () => false,
}));

vi.mock('../../src/main/windows/window-manager.js', () => ({ windowManager: {} }));
vi.mock('../../src/main/audio/audio-inputs.js', () => ({ listAudioInputs: () => [] }));
vi.mock('../../src/main/notifications/desktop-notifications.js', () => ({
  desktopNotifications: {},
}));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: { snapshot: () => ({ signedIn: false }) },
}));
vi.mock('../../src/main/storage/device-store.js', () => ({ deviceStore: { get: () => ({}) } }));
vi.mock('../../src/main/settings/settings-view.js', () => ({
  resolveInterfaceLocale: () => 'zh-CN',
}));
vi.mock('../../src/main/updates/update-service.js', () => ({
  updateService: { snapshot: () => ({ status: 'idle' }) },
}));
vi.mock('../../src/main/shell/tray-status.js', () => ({
  buildTrayMenuState: () => ({ passiveStatus: null, update: null }),
}));

describe('托盘槽位的 Profile 身份标识', () => {
  beforeEach(() => {
    vi.resetModules();
    trayInstance.setTitle.mockClear();
    trayInstance.setToolTip.mockClear();
  });

  it.each([
    ['darwin', 'trayTemplate.png', true],
    ['win32', 'trayWindows.png', false],
  ] as const)('%s 托盘载入 %s，模板渲染设为 %s', async (platform, file, template) => {
    const { setupTray, destroyTray } = await import('../../src/main/shell/tray.js');
    const { nativeImage } = await import('electron');
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: platform });
      setupTray();
      const load = vi.mocked(nativeImage.createFromPath);
      expect(path.basename(load.mock.lastCall![0])).toBe(file);
      expect(load.mock.results.at(-1)?.value.setTemplateImage).toHaveBeenCalledWith(template);
    } finally {
      Object.defineProperty(process, 'platform', original);
      destroyTray();
    }
  });

  it('非生产 Profile 在槽位上带文字标识，不只靠 tooltip', async () => {
    profile.visualLabel = 'DEV';
    const { setupTray, destroyTray } = await import('../../src/main/shell/tray.js');
    setupTray();

    expect(trayInstance.setTitle).toHaveBeenCalledWith(expect.stringContaining('DEV'));
    destroyTray();
  });

  it('production 不显示任何非生产标识', async () => {
    profile.visualLabel = null;
    const { setupTray, destroyTray } = await import('../../src/main/shell/tray.js');
    setupTray();

    expect(trayInstance.setTitle).not.toHaveBeenCalled();
    // Tooltip is still set: it carries the display name, without carrying the Profile distinction.
    expect(trayInstance.setToolTip).toHaveBeenCalled();
    destroyTray();
  });
});
