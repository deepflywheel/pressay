import { describe, expect, it } from 'vitest';

import { formatShortcutLabel } from '../../src/shared/shortcut-label.js';

describe('formatShortcutLabel（快捷键键名是界面文案）', () => {
  it('Windows 默认键按界面语言显示侧别', () => {
    expect(formatShortcutLabel('en-US', ['RightAlt'], 'win32')).toBe('Right Alt');
    expect(formatShortcutLabel('zh-CN', ['RightAlt'], 'win32')).toBe('右 Alt');
    expect(formatShortcutLabel('zh-TW', ['RightAlt'], 'win32')).toBe('右 Alt');
  });

  it('组合键逐键本地化，键帽符号与字母不翻译', () => {
    // The modifier keys are arranged in the macOS convention ⌃⌥⇧⌘ before the main keys.
    expect(formatShortcutLabel('en-US', ['LeftCommand', 'RightOption', 'A'], 'darwin')).toBe(
      'Right ⌥ + Left ⌘ + A',
    );
    expect(formatShortcutLabel('zh-CN', ['LeftControl', 'Space'], 'darwin')).toBe('左 ⌃ + 空格');
    expect(formatShortcutLabel('en-US', ['Command', 'Shift', 'A'], 'darwin')).toBe('⇧ + ⌘ + A');
    expect(formatShortcutLabel('zh-TW', ['Fn'], 'darwin')).toBe('Fn');
  });

  it('保存下来的键位即便字母在前，文字也按修饰键在前展示', () => {
    expect(formatShortcutLabel('en-US', ['A', 'LeftAlt'], 'win32')).toBe('Left Alt + A');
  });

  it('数字键盘限定词三语各自书写，繁体不混入简体字形', () => {
    expect(formatShortcutLabel('en-US', ['Keypad0'], 'darwin')).toBe('Keypad 0');
    expect(formatShortcutLabel('zh-CN', ['Keypad0'], 'darwin')).toBe('数字键盘 0');
    expect(formatShortcutLabel('zh-TW', ['Keypad0'], 'darwin')).toBe('數字鍵盤 0');
  });

  it('英文界面的任何键名都不含中文', () => {
    const everyKey = [
      'LeftCommand',
      'RightCommand',
      'LeftWindows',
      'RightWindows',
      'LeftShift',
      'RightShift',
      'LeftOption',
      'RightOption',
      'LeftAlt',
      'RightAlt',
      'LeftControl',
      'RightControl',
      'Keypad5',
      'KeypadClear',
    ] as const;
    for (const key of everyKey)
      expect(formatShortcutLabel('en-US', [key], 'darwin'), key).not.toMatch(/\p{Script=Han}/u);
  });
});

it('按平台显示同一物理修饰键，回车与数字键盘回车不使用 emoji 字符', () => {
  expect(formatShortcutLabel('zh-CN', ['RightControl', 'RightShift', 'Return'], 'darwin')).toBe(
    '右 ⌃ + 右 ⇧ + ↵',
  );
  expect(formatShortcutLabel('zh-CN', ['RightControl', 'RightShift', 'Return'], 'win32')).toBe(
    '右 Ctrl + 右 Shift + Enter',
  );
  expect(formatShortcutLabel('en-US', ['Return', 'Tab', 'Delete'], 'darwin')).toBe('↵ + ⇥ + ⌫');
  expect(formatShortcutLabel('en-US', ['Return', 'Tab', 'Delete'], 'win32')).toBe(
    'Enter + Tab + Backspace',
  );
  expect(formatShortcutLabel('zh-TW', ['KeypadEnter'], 'darwin')).toBe('數字鍵盤 ↵');
  expect(formatShortcutLabel('en-US', ['KeypadEnter'], 'win32')).toBe('Keypad Enter');
  expect(formatShortcutLabel('zh-TW', ['Space'], 'darwin')).toBe('空白');
  expect(formatShortcutLabel('zh-CN', ['RightOption', 'Return'], 'darwin', true)).toBe(
    '右 Option + Return',
  );
});
