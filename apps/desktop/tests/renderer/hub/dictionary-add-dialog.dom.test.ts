// @vitest-environment jsdom

import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DictionaryAddDialog } from '../../../src/renderer/hub/pages/dictionary/dictionary-add-dialog.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

const onAdded = vi.fn();
const add = vi.fn();
function Harness() {
  const [open, setOpen] = useState(false);
  return createElement(
    'div',
    null,
    createElement('button', { onClick: () => setOpen(true) }, '新词'),
    open ? createElement(DictionaryAddDialog, { onClose: () => setOpen(false), onAdded }) : null,
  );
}
let root: Root;
let host: HTMLDivElement;
// Popup is rendered on the body using React Aria: the entry button is in the host node, and the popup content is in the body.
const buttons = () => [...document.body.querySelectorAll('button')];
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) => buttons().find((item) => item.textContent === name)!;
const click = async (name: string) =>
  act(async () => {
    await userEvent.click(button(name));
  });
/** React Aria returns the focus to the control that opened the pop-up in the next frame after the pop-up is unloaded. */
const nextFrame = async () =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  add.mockResolvedValue({ status: 'written', entries: [] });
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    dictionary: { add },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(Harness));
  });
  await click('新词');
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

it('pressay-rf-2026-09-15-2 新词弹窗只提供手动添加，输入聚焦，无导入入口', () => {
  expect(dialog()?.querySelector('h2')?.textContent).toBe('添加到词典');
  const input = dialog()!.querySelector('input')!;

  expect(input.placeholder).toBe('添加新词');
  expect(document.activeElement).toBe(input);
  const footer = dialog()!.querySelector('footer')!;

  expect([...footer.querySelectorAll('button')].map((item) => item.textContent)).toEqual([
    '取消',
    '添加词条',
  ]);
  expect(dialog()?.textContent).not.toContain('CSV');
  expect(button('添加词条').disabled).toBe(true);
});

it('手动加词被拒时保留输入，修正后 Enter 提交并返回新词入口', async () => {
  const input = dialog()!.querySelector('input')!;
  add.mockResolvedValueOnce({ status: 'invalid', reason: 'digits-only', entries: [] });
  await act(async () => {
    await userEvent.type(input, '123{Enter}');
  });

  expect(input.value).toBe('123');
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('不能只包含数字');

  await act(async () => {
    await userEvent.clear(input);
    await userEvent.type(input, '飞轮{Enter}');
  });

  expect(add).toHaveBeenLastCalledWith('飞轮');
  expect(onAdded).toHaveBeenCalledWith([]);
  expect(dialog()).toBeNull();

  await nextFrame();

  expect(document.activeElement).toBe(button('新词'));
});

it('超长反馈显示 100 且保留完整草稿，缩短至上限后可以提交', async () => {
  const input = dialog()!.querySelector('input')!;
  add.mockResolvedValueOnce({ status: 'invalid', reason: 'too-long', entries: [] });
  await act(async () => {
    await userEvent.type(input, `${'a'.repeat(101)}{Enter}`);
  });

  expect(input.value).toBe('a'.repeat(101));
  expect(add).toHaveBeenLastCalledWith('a'.repeat(101));
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('100');

  await act(async () => {
    await userEvent.keyboard('{Backspace}{Enter}');
  });

  expect(add).toHaveBeenLastCalledWith('a'.repeat(100));
  expect(onAdded).toHaveBeenCalledWith([]);
  expect(dialog()).toBeNull();
});

it('取消保留焦点且不添加，保存失败保留草稿以便重试', async () => {
  add.mockRejectedValueOnce(new Error('disk full'));
  await act(async () => {
    await userEvent.type(dialog()!.querySelector('input')!, '飞轮{Enter}');
  });

  expect(dialog()?.querySelector('input')?.value).toBe('飞轮');
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('未能保存词条');
  await click('取消');
  await nextFrame();

  expect(document.activeElement).toBe(button('新词'));
  expect(onAdded).not.toHaveBeenCalled();
});

it('输入法确认不会提前提交词条', async () => {
  const input = dialog()!.querySelector('input')!;
  await act(async () => {
    await userEvent.type(input, '飞轮');
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });

  expect(add).not.toHaveBeenCalled();
});
