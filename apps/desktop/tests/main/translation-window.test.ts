import { afterEach, expect, it, vi } from 'vitest';
import { windowManager } from '../../src/main/windows/window-manager.js';
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ kind: 'e2e', displayName: 'Pressay E2E', iconFileName: null }),
  isHostNeutralRuntime: () => true,
}));
vi.mock('../../src/main/windows/panel-activation.js', () => ({ preventWindowActivation: vi.fn() }));
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger: { event: vi.fn() } }));
vi.mock('../../src/main/system/host-gateway.js', () => ({
  hostGateway: {
    surfaceDisplay: () => ({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 830 },
    }),
    systemBarTop: () => 854,
  },
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Window extends EventEmitter {
    visible = false;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), { id: 10, setWindowOpenHandler: vi.fn() });
    loadFile = vi.fn();
    loadURL = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setHiddenInMissionControl = vi.fn();
    setBounds = vi.fn();
    focus = vi.fn();
    isVisible(): boolean {
      return this.visible;
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    showInactive(): void {
      this.visible = true;
    }
    // Simulate the sequence of blur on the native platform first, followed by updating the visible state.
    hide(): void {
      this.emit('blur');
      this.visible = false;
    }
    destroy(): void {
      this.destroyed = true;
      this.emit('closed');
    }
  }
  return {
    BrowserWindow: Window,
    app: {},
    screen: {},
    nativeTheme: { shouldUseDarkColors: false },
  };
});
afterEach(() => windowManager.close('translation'));
it('[pressay-rf-2026-11-03-2] 选择浮层先量后显，始终定位在预定胶囊位置上方', () => {
  windowManager.openTranslationSetup(vi.fn());
  const window = windowManager.get('translation')!;

  expect(window.isVisible()).toBe(false);
  windowManager.resizeTranslationSetup(384, 380);

  expect(window.isVisible()).toBe(true);
  expect(window.setBounds).toHaveBeenCalledWith({ x: 528, y: 426, width: 384, height: 380 });
});
it('主动归还焦点时原生 blur 不得取消成功选择；用户离开时应取消', () => {
  const cancel = vi.fn();
  windowManager.openTranslationSetup(cancel);
  windowManager.resizeTranslationSetup(384, 380);
  windowManager.hideTranslationSetup();

  expect(cancel).not.toHaveBeenCalled();
  windowManager.showTranslationSetup();
  windowManager.get('translation')!.emit('blur');

  expect(cancel).toHaveBeenCalledOnce();
});
