// @vitest-environment jsdom

import { act, createElement, useEffect, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import { ShortcutRecorder } from '../../../src/renderer/shared/shortcut-recorder.js';
import userEvent from '@testing-library/user-event';

import type { DesktopBridge, ShortcutValidation } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

let root: Root;
let host: HTMLDivElement;
const startCapture = vi.fn(async () => undefined);
const stopCapture = vi.fn(async () => undefined);
const validateBinding = vi.fn<DesktopBridge['keyboard']['validateBinding']>(async () => ({
  valid: true,
}));
const keyListeners = new Set<(keys: string[]) => void>();
const capturedListeners = new Set<(binding: string[]) => void>();

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  validateBinding.mockReset().mockResolvedValue({ valid: true });
  keyListeners.clear();
  capturedListeners.clear();
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    keyboard: {
      startCapture,
      validateBinding,
      stopCapture,
      onKeysChanged: (listener: (keys: string[]) => void) => {
        keyListeners.add(listener);
        return () => keyListeners.delete(listener);
      },
      onCaptured: (listener: (binding: string[]) => void) => {
        capturedListeners.add(listener);
        return () => capturedListeners.delete(listener);
      },
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

const emitKeys = async (keys: string[]) =>
  act(async () => {
    for (const listener of [...keyListeners]) listener(keys);
  });
const emitCaptured = async (binding: string[]) =>
  act(async () => {
    for (const listener of [...capturedListeners]) listener(binding);
    await Promise.resolve();
  });

/**
 * The root component of the guide window subscribes to the global key stream. It rerenders every time the key changes and passes the inline callback to the recording pop-up.
 * The callback identity change cannot be interrupted during the ongoing recording: This will cause the main process to exit the recording mode and clear the keys that have been pressed.
 */
it('宿主随每次按键重渲染并传入内联回调时，录制不被重启，按键与结果照常呈现', async () => {
  const saved = vi.fn(async (_binding: string[]) => undefined);
  function HostLikeOnboarding(): ReactNode {
    const [, setPressed] = useState<string[]>([]);
    useEffect(() => {
      const listener = (keys: string[]) => setPressed(keys);
      keyListeners.add(listener);
      return () => {
        keyListeners.delete(listener);
      };
    }, []);
    return createElement(ShortcutRecorder, {
      open: true,
      onClose: () => undefined,
      onCapture: async (binding) => {
        await saved([...binding]);
      },
    });
  }

  await act(async () => {
    root.render(createElement(HostLikeOnboarding));
  });

  expect(startCapture).toHaveBeenCalledTimes(1);

  await emitKeys(['LeftOption']);
  await emitKeys(['LeftOption', 'Space']);

  expect(startCapture).toHaveBeenCalledTimes(1);
  expect(stopCapture).not.toHaveBeenCalled();
  expect(document.body.querySelectorAll('.kbd[data-active="true"]')).toHaveLength(2);

  await emitKeys([]);
  await emitCaptured(['LeftOption', 'Space']);

  expect(saved).not.toHaveBeenCalled();
  expect(button('保存').disabled).toBe(false);
  expect(document.body.querySelector('[role="status"]')?.textContent).toBe('');

  await click('保存');

  expect(saved).toHaveBeenCalledWith(['LeftOption', 'Space']);
  expect(stopCapture).not.toHaveBeenCalled();
});

it('录制中的大键帽按修饰键在前排列，按实际尺寸占位而不是变换放大', async () => {
  await act(async () => {
    root.render(
      createElement(ShortcutRecorder, {
        open: true,
        onClose: () => undefined,
        onCapture: () => undefined,
      }),
    );
  });

  // Letter pressed first: Demonstrates that the modifier key remains in front.
  await emitKeys(['A', 'LeftAlt', 'LeftShift']);
  const recording = [...document.body.querySelectorAll<HTMLElement>('.kbd[data-active="true"]')];

  expect(recording.map((key) => key.textContent)).toEqual(['左 Alt', '左 ⇧', 'A']);
  for (const key of recording) {
    // transform: The zooming does not change the layout placeholders. Adjacent keycaps will press each other after zooming.
    expect(key.className).not.toMatch(/\bscale-/u);
    expect(key.dataset['size']).toBe('large');
  }
});

const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    (node) => node.textContent === label,
  )!;
const click = async (label: string) =>
  act(async () => {
    await userEvent.click(button(label));
  });

async function renderRecorder(
  field: 'voiceShortcut' | 'translationShortcut' | 'commandShortcut' = 'voiceShortcut',
) {
  const save = vi.fn<() => Promise<void>>(async () => undefined);
  const close = vi.fn();
  function Host(): ReactNode {
    const [open, setOpen] = useState(true);
    return createElement(ShortcutRecorder, {
      open,
      field,
      onCapture: save,
      onClose: () => {
        close();
        setOpen(false);
      },
    });
  }
  await act(async () => {
    root.render(createElement(Host));
  });
  return { save, close };
}

it.each(['取消', 'Escape', '关闭'] as const)(
  '候选通过校验后%s关闭仍不保存，并结束捕获',
  async (method) => {
    const { save } = await renderRecorder();

    expect(button('保存').disabled).toBe(true);

    await emitCaptured(['LeftOption', 'Space']);

    expect(button('保存').disabled).toBe(false);
    if (method === 'Escape')
      await act(async () => {
        await userEvent.keyboard('{Escape}');
      });
    else if (method === '关闭')
      await act(async () => {
        await userEvent.click(document.body.querySelector('[aria-label="关闭"]')!);
      });
    else await click(method);

    expect(save).not.toHaveBeenCalled();
    expect(stopCapture).toHaveBeenCalledTimes(1);
  },
);

it('[pressay-rf-2026-11-03] 显示具体模式与冲突原因，修正后重新校验才允许保存', async () => {
  const { save, close } = await renderRecorder('translationShortcut');

  expect(document.body.querySelector('h2')?.textContent).toBe('翻译快捷键');
  validateBinding.mockResolvedValueOnce({
    valid: false,
    reason: 'conflict',
    conflictField: 'commandShortcut',
  });
  await emitCaptured(['Fn', 'Space']);

  expect(document.body.textContent).toContain('已用于指令模式');
  expect(button('保存').disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();

  await emitKeys(['Fn', 'LeftShift']);

  expect(document.body.textContent).not.toContain('已用于');
  await emitCaptured(['Fn', 'LeftShift']);
  await click('保存');

  expect(validateBinding).toHaveBeenLastCalledWith('translationShortcut', ['Fn', 'LeftShift']);
  expect(save).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each([
  ['en-US', 'The system doesn’t support this key. Choose another.'],
  ['zh-CN', '系统不支持这个按键，请换一个。'],
  ['zh-TW', '系統不支援這個按鍵，請換一個。'],
] as const)('不受支持的键使用 %s 界面文案', async (locale, message) => {
  vi.spyOn(window.pressay!.settings, 'get').mockResolvedValue(
    defaultSettingsView('darwin', locale),
  );
  validateBinding.mockResolvedValueOnce({ valid: false, reason: 'unsupported' });
  const { save } = await renderRecorder();

  await emitCaptured(['LeftAlt']);

  expect(document.body.querySelector('#shortcut-status')?.textContent).toBe(message);
  expect(save).not.toHaveBeenCalled();
});

it('旧候选校验迟到或弹窗关闭后返回时不覆盖新状态', async () => {
  let resolveOld!: (value: ShortcutValidation) => void;
  validateBinding.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
  );
  await renderRecorder();
  await emitCaptured(['Fn', 'A']);

  expect(button('保存').disabled).toBe(true);
  await emitKeys(['Fn', 'B']);
  await emitCaptured(['Fn', 'B']);
  await act(async () => {
    resolveOld({ valid: false, reason: 'occupied' });
  });

  expect(button('保存').disabled).toBe(false);
  expect(document.body.textContent).not.toContain('占用');
  await click('取消');
});

it('保存前重验发现占用时不写入，保存请求失败后保留候选可重试', async () => {
  const { save } = await renderRecorder();
  await emitCaptured(['Fn', 'A']);
  validateBinding.mockResolvedValueOnce({ valid: false, reason: 'occupied' });
  await click('保存');

  expect(save).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('其他应用已使用这个组合');
  await emitCaptured(['Fn', 'B']);
  save.mockRejectedValueOnce(new Error('write failed'));
  await click('保存');

  expect(document.body.textContent).toContain('未能保存快捷键，请重试');
  expect(button('保存').disabled).toBe(false);

  await click('保存');

  expect(save).toHaveBeenCalledTimes(2);
});

it('保存中忽略录入并禁止取消和重复提交', async () => {
  const { save, close } = await renderRecorder();
  let finish!: () => void;
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await emitCaptured(['Fn', 'A']);
  await click('保存');

  expect(button('取消').disabled).toBe(true);
  await emitCaptured(['Fn', 'B']);
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });

  expect(close).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(1);

  await act(async () => {
    finish();
  });

  expect(close).toHaveBeenCalledTimes(1);
});

it('真实键流中的 Tab、Enter 和 Shift+Tab 不覆盖候选，仍可用键盘保存', async () => {
  const { save } = await renderRecorder();
  await emitCaptured(['Fn', 'A']);
  await emitKeys(['Tab']);
  await emitCaptured(['Tab']);

  expect(button('保存').disabled).toBe(false);
  await emitKeys(['LeftShift']);
  await emitKeys(['LeftShift', 'Tab']);
  await emitCaptured(['LeftShift', 'Tab']);

  expect(button('保存').disabled).toBe(false);
  await emitKeys(['Return']);
  await emitCaptured(['Return']);

  expect(button('保存').disabled).toBe(false);
  act(() => button('保存').focus());
  await act(async () => {
    await userEvent.keyboard('{Enter}');
  });

  expect(save).toHaveBeenCalledWith(['Fn', 'A']);
});

it('按钮焦点下真实 Space 键流不覆盖候选，可用空格激活保存', async () => {
  const { save } = await renderRecorder();
  await emitCaptured(['Fn', 'A']);
  act(() => button('保存').focus());
  await emitKeys(['Space']);
  await emitCaptured(['Space']);

  expect(button('保存').disabled).toBe(false);

  await act(async () => {
    await userEvent.keyboard(' ');
  });

  expect(save).toHaveBeenCalledWith(['Fn', 'A']);
});

it('关闭再打开后，旧弹窗的校验不得改变新弹窗候选', async () => {
  let resolveOld!: (value: ShortcutValidation) => void;
  validateBinding.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
  );
  const props = { onClose: () => undefined, onCapture: () => undefined };
  await act(async () => {
    root.render(createElement(ShortcutRecorder, { ...props, open: true }));
  });
  await emitCaptured(['Fn', 'A']);
  await act(async () => {
    root.render(createElement(ShortcutRecorder, { ...props, open: false }));
  });
  await act(async () => {
    root.render(createElement(ShortcutRecorder, { ...props, open: true }));
  });

  expect(button('保存').disabled).toBe(true);
  await emitCaptured(['Fn', 'B']);
  await act(async () => {
    resolveOld({ valid: false, reason: 'occupied' });
  });

  expect(button('保存').disabled).toBe(false);
  expect(document.body.textContent).not.toContain('占用');
});

it.each(['en-US', 'zh-CN', 'zh-TW'] as const)(
  'Windows excludes Fn from the %s guidance for unmodified letters',
  async (locale) => {
    vi.spyOn(window.pressay.app, 'getPlatform').mockReturnValue('win32');
    vi.spyOn(window.pressay.settings, 'get').mockResolvedValue(
      defaultSettingsView('win32', locale),
    );
    validateBinding.mockResolvedValueOnce({ valid: false, reason: 'anchor' });
    await renderRecorder();
    await emitCaptured(['A']);
    const message = document.body.querySelector('#shortcut-status')?.textContent;
    expect(message).toMatch(/modifier|修饰键|修飾鍵/u);
    expect(message).not.toContain('Fn');
  },
);
