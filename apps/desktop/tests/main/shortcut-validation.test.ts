import { DEFAULT_DESKTOP_DEVICE_FILE } from '../../src/main/storage/device-file.js';
import { shortcutBindingSchemaForPlatform } from '../../src/shared/shortcuts.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ development: false }));
vi.mock('../../src/main/storage/device-store.js', () => ({
  deviceStore: { get: () => DEFAULT_DESKTOP_DEVICE_FILE },
  shortcutBindingSchemaForDesktopRuntime: (platform: 'darwin' | 'win32') =>
    shortcutBindingSchemaForPlatform(platform, { allowStandaloneRightOption: state.development }),
}));
const native = vi.hoisted(() => ({ checkKeyBinding: vi.fn() }));
vi.mock('../../src/main/system/native-helper.js', () => ({ nativeHelper: native }));
const { validateShortcut } = await import('../../src/main/shortcuts/shortcut-validation.js');
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  state.development = false;
  native.checkKeyBinding.mockReset().mockResolvedValue({ checked: true, available: true });
});
afterEach(() => Object.defineProperty(process, 'platform', originalPlatform));

it.each([
  [['A'], 'anchor'],
  [['LeftOption'], 'modifier'],
  [['Command', 'Space'], 'reserved'],
  [['LeftAlt', 'A'], 'unsupported'],
  [['NotAKey'], 'invalid'],
] as const)('校验 %j 返回具体原因 %s', async (binding, reason) => {
  expect(await validateShortcut('voiceShortcut', binding)).toEqual({ valid: false, reason });
});

it('[pressay-rf-2026-11-03] 展开左右侧后报告具体冲突模式；公共前缀允许存在，自己的原绑定允许重存', async () => {
  const device = {
    ...DEFAULT_DESKTOP_DEVICE_FILE,
    voiceShortcut: ['Fn'] as ['Fn'],
    translationShortcut: ['Option', 'A'] as ['Option', 'A'],
    commandShortcut: null,
  };

  expect(await validateShortcut('commandShortcut', ['LeftOption', 'A'], device)).toEqual({
    valid: false,
    reason: 'conflict',
    conflictField: 'translationShortcut',
  });
  expect(await validateShortcut('commandShortcut', ['Fn', 'A'], device)).toEqual({ valid: true });
  expect(await validateShortcut('voiceShortcut', ['Fn'], device)).toEqual({ valid: true });
  expect(device.commandShortcut).toBeNull();
});

it('Profile 校验保持正式版与 Development 单键例外的边界', async () => {
  expect(await validateShortcut('voiceShortcut', ['RightOption'])).toEqual({
    valid: false,
    reason: 'modifier',
  });
  state.development = true;

  expect(await validateShortcut('voiceShortcut', ['RightOption'])).toEqual({ valid: true });
});

it('Windows 只把检测到的占用报告为占用，探针失败不伪装成可用', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  native.checkKeyBinding.mockResolvedValueOnce({ checked: true, available: false });

  expect(await validateShortcut('voiceShortcut', ['RightAlt', 'A'])).toEqual({
    valid: false,
    reason: 'occupied',
  });
  native.checkKeyBinding.mockResolvedValueOnce({ checked: false, available: true });

  expect(await validateShortcut('voiceShortcut', ['RightAlt', 'A'])).toEqual({ valid: true });
  native.checkKeyBinding.mockRejectedValueOnce(new Error('helper unavailable'));

  await expect(validateShortcut('voiceShortcut', ['RightAlt', 'A'])).rejects.toThrow(
    'helper unavailable',
  );
});
