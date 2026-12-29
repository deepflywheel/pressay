// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AccountMenu } from '../../../src/renderer/hub/account-menu.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import type { AuthState, DesktopBridge } from '../../../src/shared/ipc-contract.js';

const email = 'averylongaddresswithanaccountalias+desktopaccountmenu@example.com';
const onOpen = vi.fn();
const signOut = vi.fn();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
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

async function render(plan: 'free' | 'pro' | null = 'free', updateReady = false): Promise<void> {
  const auth: AuthState = {
    user: { id: '6e2e0000-0000-4000-8000-000000000003', email, createdAt: '2026-01-01T00:00:00Z' },
    signedIn: true,
    preferences: null,
    stats: null,
    entitlement: plan ? { source: plan } : null,
    quota: plan
      ? {
          wordsUsedThisPeriod: 12,
          wordsLimitPerPeriod: plan === 'pro' ? null : 5000,
          periodEndsAt: '2026-10-05T00:00:00Z',
          noticeLevel: 'none',
        }
      : null,
  };
  await act(async () => {
    root.render(createElement(AccountMenu, { auth, onOpen, updateReady }));
  });
}

const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="账户菜单"]')!;
const menu = () => document.querySelector('[role="menu"]');
const dialog = () => document.querySelector('[role="dialog"]');
const findAction = (scope: ParentNode, label: string) => {
  const target = [...scope.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === label,
  );
  if (!target) throw new Error('Missing action: ' + label);
  return target;
};
const click = async (element: Element) =>
  act(async () => {
    await userEvent.click(element);
  });

it.each([
  ['账户', 'account'],
  ['设置', 'general'],
  ['帮助', 'help'],
  ['关于 Pressay', 'about'],
] as const)('点击「%s」收起菜单并只打开对应的 %s 分区', async (label, section) => {
  await render();
  await click(trigger());
  expect(menu()?.querySelectorAll('[role="menuitem"]')).toHaveLength(6);
  await click(findAction(menu()!, label));
  expect(menu()).toBeNull();
  expect(dialog()).toBeNull();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(section);
  expect(signOut).not.toHaveBeenCalled();
});

it('macOS 展开账户菜单后，仅设置项提示 ⌘, 且保留独立的无障碍名称', async () => {
  await render();
  await click(trigger());
  const settings = findAction(menu()!, '设置');
  expect(menu()?.querySelectorAll('kbd')).toHaveLength(1);
  const shortcut = settings.querySelector('kbd')!;
  expect(shortcut.textContent).toBe('⌘,');
  expect(shortcut.id).toBeTruthy();
  expect(settings.getAttribute('aria-describedby')?.split(' ')).toContain(shortcut.id);
  expect(settings.getAttribute('aria-label')).toBe('设置');
});

it('Windows 展开账户菜单后，设置项不提示 macOS 快捷键', async () => {
  vi.spyOn(window.pressay.app, 'getPlatform').mockReturnValue('win32');
  await render();
  await click(trigger());
  const settings = findAction(menu()!, '设置');
  const shortcut = settings.querySelector('kbd')!;
  expect(shortcut.textContent).toBe('Ctrl+,');
  expect(shortcut.id).toBeTruthy();
  expect(settings.getAttribute('aria-describedby')?.split(' ')).toContain(shortcut.id);
  expect(settings.getAttribute('aria-label')).toBe('设置');
});

it('展开账户菜单时侧栏入口保留箭头，菜单内账户行不显示行尾箭头', async () => {
  await render();
  await click(trigger());
  expect(trigger().querySelector(':scope > svg')).not.toBeNull();
  expect(findAction(menu()!, '账户').querySelector(':scope > svg')).toBeNull();
});

it.each([
  ['free', 'Free'],
  ['pro', 'Pro'],
  [null, null],
] as const)('长邮箱在入口和菜单保留全名，套餐 %s 仅随有效额度显示', async (plan, badge) => {
  await render(plan);
  expect(trigger().querySelector('[data-plan]')).toBeNull();
  expect(trigger().querySelector('.profile-email[data-no-localize]')?.textContent).toBe(email);
  expect(trigger().querySelector('.avatar__fallback')?.textContent).toBe('A');
  await click(trigger());
  const summary = findAction(menu()!, '账户');
  expect(summary.querySelector('.profile-meta [data-no-localize]')?.textContent).toBe(email);
  const chip = summary.querySelector('[data-plan]');
  expect(chip?.getAttribute('data-plan') ?? null).toBe(plan);
  expect(chip?.textContent ?? null).toBe(badge);
});

it('键盘打开账户菜单，方向键移动后按 Esc 收起并还原焦点', async () => {
  await render();
  const user = userEvent.setup();
  await act(async () => {
    await user.tab();
  });
  expect(document.activeElement).toBe(trigger());
  await act(async () => {
    await user.keyboard('{Enter}');
  });
  expect(trigger().getAttribute('aria-expanded')).toBe('true');
  expect(menu()).not.toBeNull();
  await act(async () => {
    await user.keyboard('{ArrowDown}{Escape}');
  });
  expect(menu()).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  expect(onOpen).not.toHaveBeenCalled();
  expect(signOut).not.toHaveBeenCalled();
});

it('从账户菜单退出须二次确认，取消不退出，确认才通知主进程一次', async () => {
  await render();
  const requestSignOut = async () => {
    await click(trigger());
    await click(findAction(menu()!, '退出登录'));
    expect(menu()).toBeNull();
    expect(dialog()?.querySelector('h2')?.textContent).toBe('要退出 Pressay 吗？');
    expect(signOut).not.toHaveBeenCalled();
  };
  await requestSignOut();
  await click(findAction(dialog()!, '取消'));
  expect(dialog()).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
  await requestSignOut();
  await click(findAction(dialog()!, '退出登录'));
  expect(dialog()).toBeNull();
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(onOpen).not.toHaveBeenCalled();
});

it('marks About only when the update can be installed', async () => {
  await render('free', true);
  await click(trigger());
  const about = findAction(menu()!, '关于 Pressay · 更新已准备好');
  expect(about.querySelector('[role="img"]')).not.toBeNull();
  await click(about);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('about');
});

it('opens Contact between Help and About without entering settings', async () => {
  await render();
  await click(trigger());
  const items = [...menu()!.querySelectorAll('[role="menuitem"]')];
  expect(items.slice(2, 5).map((item) => item.getAttribute('aria-label'))).toEqual([
    '帮助',
    '联系我们',
    '关于 Pressay',
  ]);
  await click(findAction(menu()!, '联系我们'));
  expect(menu()).toBeNull();
  expect(dialog()?.getAttribute('data-testid')).toBe('contact-dialog');
  expect(onOpen).not.toHaveBeenCalled();
});
