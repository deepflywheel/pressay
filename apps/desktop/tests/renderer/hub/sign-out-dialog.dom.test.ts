// @vitest-environment jsdom

import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SignOutDialog } from '../../../src/renderer/hub/settings/sign-out-dialog.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

/**
 * Exit login is located at the bottom of the Hub sidebar. Click to pop up the HeroUI AlertDialog for confirmation:
 * According to the official "Sign out" example, take the accent status icon and primary confirmation, and focus on "Cancel" first; only after confirmation can the user truly exit.
 */
const signOut = vi.fn();
let root: Root;
let host: HTMLDivElement;

function Harness() {
  const [open, setOpen] = useState(false);
  return createElement(
    'div',
    null,
    createElement('button', { onClick: () => setOpen(true) }, '退出登录'),
    createElement(SignOutDialog, { open, onClose: () => setOpen(false) }),
  );
}
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const button = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === name,
  )!;
const open = async () =>
  act(async () => {
    await userEvent.click(button(host, '退出登录'));
  });

beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  signOut.mockResolvedValue(undefined);
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    auth: { signOut },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(Harness));
  });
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

it('照 HeroUI AlertDialog「Sign out」示例：accent 状态图标、宽 400、取消 tertiary 在前、primary 确认在后', async () => {
  await open();
  const current = dialog()!;

  expect(current.querySelector('h2')?.textContent).toBe('要退出 Pressay 吗？');
  expect(current.textContent).toContain('你可以随时重新登录。');
  expect(current.querySelector('.alert-dialog__icon--accent')).not.toBeNull();
  expect(current.querySelector('.alert-dialog__icon--danger')).toBeNull();
  expect(current.className).toContain('sm:max-w-[400px]');
  const actions = [...current.querySelectorAll<HTMLButtonElement>('.alert-dialog__footer button')];

  expect(actions.map((item) => item.textContent)).toEqual(['取消', '退出登录']);
  expect(actions[0]!.classList.contains('button--tertiary')).toBe(true);
  expect(actions[1]!.classList.contains('button--primary')).toBe(true);
  // Exiting will interrupt the ongoing narration: The Enter key should not be pressed casually, and the focus should first be on "Cancel".
  expect(document.activeElement).toBe(actions[0]);
});

it('取消、右上角关闭与 Esc 都不退出；只有确认才调用退出并收起', async () => {
  await open();
  await act(async () => {
    await userEvent.click(button(dialog()!, '取消'));
  });

  expect(dialog()).toBeNull();
  await open();
  await act(async () => {
    await userEvent.click(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!);
  });

  expect(dialog()).toBeNull();
  await open();
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });

  expect(dialog()).toBeNull();
  expect(signOut).not.toHaveBeenCalled();

  await open();
  await act(async () => {
    await userEvent.click(button(dialog()!, '退出登录'));
  });

  expect(signOut).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});
