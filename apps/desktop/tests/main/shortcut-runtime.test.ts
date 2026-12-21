import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SHORTCUT_HOLD_HINT_MS } from '../../src/shared/shortcuts.js';

const device = {
  voiceShortcut: ['Fn'],
  translationShortcut: ['Fn', 'LeftShift'],
  commandShortcut: ['Fn', 'Space'],
};
const deviceStore = Object.assign(new EventEmitter(), { get: () => device });
const nativeHelper = Object.assign(new EventEmitter(), { configureKeyMonitor: vi.fn() });
const voiceRunController = {
  observingShortcutDemo: true,
  arm: vi.fn(),
  tap: vi.fn(),
  holdHint: vi.fn(),
  holdRelease: vi.fn(),
  discard: vi.fn(),
  handleGlobalEscape: vi.fn(() => true),
};
vi.mock('../../src/main/storage/device-store.js', () => ({ deviceStore }));
vi.mock('../../src/main/system/native-helper.js', () => ({ nativeHelper }));
vi.mock('../../src/main/voice/voice-run-controller.js', () => ({ voiceRunController }));

const { shortcutEngine, startShortcutRuntime } =
  await import('../../src/main/shortcuts/shortcut-runtime.js');
const keys = (...pressed: string[]) => nativeHelper.emit('keys', pressed);

beforeEach(() => {
  vi.useFakeTimers();
  voiceRunController.observingShortcutDemo = true;
  startShortcutRuntime();
  vi.clearAllMocks();
});
afterEach(() => {
  shortcutEngine.stopCapture();
  shortcutEngine.invalidate();
  vi.useRealTimers();
});

it.each([
  { mode: 'dictation', first: 'Fn', binding: device.voiceShortcut },
  { mode: 'translation', first: 'Fn', binding: device.translationShortcut },
  { mode: 'command', first: 'Space', binding: device.commandShortcut },
])(
  '演示 $mode 时按住首键跨到练习页，原手势不预录也不触发，全部松开后才允许新点按',
  ({ mode, first, binding }) => {
    keys(first);
    vi.advanceTimersByTime(SHORTCUT_HOLD_HINT_MS);
    voiceRunController.observingShortcutDemo = false;
    deviceStore.emit('changed', { ...device, onboardingStep: 6 });
    keys(...binding);
    keys();
    expect(nativeHelper.configureKeyMonitor).not.toHaveBeenCalled();
    expect(voiceRunController.arm).not.toHaveBeenCalled();
    expect(voiceRunController.tap).not.toHaveBeenCalled();
    expect(voiceRunController.holdHint).not.toHaveBeenCalled();
    expect(voiceRunController.holdRelease).not.toHaveBeenCalled();

    keys(...binding);
    keys();
    expect(voiceRunController.arm).toHaveBeenCalledExactlyOnceWith(undefined, mode, undefined);
    expect(voiceRunController.tap).toHaveBeenCalledExactlyOnceWith(undefined, mode);
  },
);

it('组合键首键在演示注册前按下，注册后失焦再补齐仍不启动语音', () => {
  voiceRunController.observingShortcutDemo = false;
  keys('Space');
  voiceRunController.observingShortcutDemo = true;
  shortcutEngine.observeHeldKeys();
  voiceRunController.observingShortcutDemo = false;
  keys('Space', 'Fn');
  keys();
  expect(voiceRunController.arm).not.toHaveBeenCalled();
  expect(voiceRunController.tap).not.toHaveBeenCalled();
});

it('前台演示仍能录制新绑定，退出录制后 Esc 仍可取消在途任务', () => {
  const captured = vi.fn();
  shortcutEngine.once('captured', captured);
  shortcutEngine.startCapture();
  keys('Fn');
  keys('Fn', 'LeftShift');
  keys();
  shortcutEngine.stopCapture();
  expect(captured).toHaveBeenCalledExactlyOnceWith(device.translationShortcut);
  keys('Escape');
  keys();
  expect(voiceRunController.handleGlobalEscape).toHaveBeenCalledOnce();
  expect(voiceRunController.arm).not.toHaveBeenCalled();
});

it('快捷键变化与原生助手重启均重配监听，未变化的设置不重复配置', () => {
  const original = device.voiceShortcut;
  try {
    device.voiceShortcut = ['F19'];
    deviceStore.emit('changed', device);
    deviceStore.emit('changed', device);
    expect(nativeHelper.configureKeyMonitor).toHaveBeenCalledExactlyOnceWith([
      ['F19'],
      device.translationShortcut,
      device.commandShortcut,
    ]);
    nativeHelper.emit('restarted');
    expect(nativeHelper.configureKeyMonitor).toHaveBeenCalledTimes(2);
  } finally {
    device.voiceShortcut = original;
  }
});
