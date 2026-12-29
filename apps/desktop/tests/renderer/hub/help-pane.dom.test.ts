// @vitest-environment jsdom

import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import type { DisplayLocale } from '@pressay/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { UpdateState } from '../../../src/shared/desktop-status.js';
import { AboutPane } from '../../../src/renderer/hub/settings/about-pane.js';
import { HelpPane } from '../../../src/renderer/hub/settings/help-pane.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

vi.mock('../../../src/renderer/hub/community/wechat.png?inline', () => ({
  default: 'data:image/png;base64,iVBORw0KGgo=',
}));
let root: Root | undefined;
let host: HTMLDivElement | undefined;
const idle: UpdateState = {
  status: 'idle',
  currentVersion: '1.0.0',
  latestVersion: null,
  percent: 0,
  message: null,
};
const openExternal = vi.fn();
const install = vi.fn();
const openOnboarding = vi.fn();
const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount(Pane: ComponentType, locale: DisplayLocale): Promise<HTMLDivElement> {
  const settings = defaultSettingsView('darwin', locale);
  const bridge = {
    app: { openExternal, getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    updates: {
      install,
      get: async () => ({
        status: 'idle',
        currentVersion: '1.0.0',
        latestVersion: null,
        percent: 0,
        message: null,
      }),
      onChanged: () => () => undefined,
    },
    windows: { openOnboarding },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  host = container;
  root = mounted;
  await act(async () => {
    mounted.render(createElement(Pane));
  });
  await flush();
  await flush();
  return container;
}

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  Reflect.deleteProperty(window, 'pressay');
  vi.restoreAllMocks();
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

it.each([
  ['zh-CN', '联系我们', '发邮件给我们'],
  ['zh-TW', '聯絡我們', '寄信給我們'],
  ['en-US', 'Contact us', 'Email us'],
] as const)('%s opens the contact dialog without navigating away', async (locale, label, email) => {
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
  const container = await mount(HelpPane, locale);
  const buttons = [...container.querySelectorAll('button')];
  const contact = buttons.find((item) => item.textContent === label)!;

  expect(contact).toBeDefined();
  expect(buttons.at(-1)).toBe(contact);
  expect(buttons).toHaveLength(3);
  const helpCenter = buttons[1]!;
  expect(contact.className).toBe(helpCenter.className);
  expect(helpCenter.querySelector('svg')).not.toBeNull();
  expect(contact.querySelector('svg')).not.toBeNull();

  await act(async () => {
    await userEvent.click(contact);
  });

  expect(opened).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
  const dialog = document.querySelector<HTMLElement>('[data-testid="contact-dialog"]')!;
  const find = (text: string) =>
    [...dialog.querySelectorAll('button')].find((button) => button.textContent?.includes(text))!;
  if (locale === 'en-US') {
    expect(dialog.querySelectorAll('img')).toHaveLength(0);
    await act(async () => userEvent.click(find('Join us on Discord')));
    expect(openExternal).toHaveBeenCalledWith('https://discord.gg/XN75wjqueK');
    await act(async () => userEvent.click(find('Join on your phone')));
  }
  expect(dialog.querySelectorAll('img')).toHaveLength(2);
  const copy = find(
    locale === 'en-US' ? 'Copy QR code' : locale === 'zh-CN' ? '复制二维码' : '複製 QR Code',
  );
  expect(copy).toBeDefined();
  await act(async () => userEvent.click(copy));
  expect(copy.textContent).toBe(
    locale === 'en-US'
      ? 'Couldn’t copy. Try again.'
      : locale === 'zh-CN'
        ? '未能复制，请重试。'
        : '未能複製，請重試。',
  );
  const write = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(public data: Record<string, Blob>) {}
    },
  );
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
  try {
    await act(async () => userEvent.click(copy));
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]![0][0].data['image/png'].size).toBe(8);
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
    vi.unstubAllGlobals();
  }
  await act(async () => userEvent.click(dialog.querySelector('button img')!));
  expect(openExternal).toHaveBeenLastCalledWith('https://discord.gg/XN75wjqueK');
  await act(async () => userEvent.click(find(email)));
  expect(openExternal).toHaveBeenLastCalledWith('mailto:pressay@deepflywheel.com');
  await act(async () => userEvent.keyboard('{Escape}'));
  expect(document.body.contains(dialog)).toBe(false);
  expect(container.contains(contact)).toBe(true);
  expect(openOnboarding).not.toHaveBeenCalled();
});

it.each([
  ['zh-CN', '版本说明', 'https://pressay.ai/zh-hans/updates/'],
  ['zh-TW', '版本說明', 'https://pressay.ai/zh-hant/updates/'],
  ['en-US', 'Release Notes', 'https://pressay.ai/en/updates/'],
] as const)(
  '%s：关于页的版本说明紧随检查更新，打开当前界面语言的版本说明页',
  async (locale, label, url) => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
    const container = await mount(() => createElement(AboutPane, { updates: idle }), locale);
    const buttons = [...container.querySelectorAll('button')];
    expect(buttons).toHaveLength(4);
    const releaseNotes = buttons[1]!;
    expect(releaseNotes.textContent).toBe(label);
    expect(releaseNotes.className).toBe(buttons[2]!.className);
    expect(releaseNotes.querySelector('svg')).not.toBeNull();

    await act(async () => {
      await userEvent.click(releaseNotes);
    });

    expect(opened).toHaveBeenCalledExactlyOnceWith(url);
    expect(openOnboarding).not.toHaveBeenCalled();
  },
);

it.each(['checking', 'available', 'downloading', 'installing'] as const)(
  'disables the About action while %s',
  async (status) => {
    const container = await mount(
      () => createElement(AboutPane, { updates: { ...idle, status, percent: 68 } }),
      'zh-CN',
    );
    const button = container.querySelector('button')!;
    expect(button.disabled).toBe(true);
    if (status === 'downloading') expect(button.textContent).toContain('68%');
  },
);

it('installs a prepared update directly without starting another check', async () => {
  const container = await mount(
    () =>
      createElement(AboutPane, {
        updates: { ...idle, status: 'downloaded', latestVersion: '1.8.0' },
      }),
    'zh-CN',
  );
  expect(container.textContent).toContain('v1.0.0 · 新版本 v1.8.0 已准备好');
  const button = container.querySelector('button')!;
  expect(button.textContent).toBe('重启并更新');
  await act(async () => userEvent.click(button));
  expect(install).toHaveBeenCalledOnce();
});

it.each([
  ['zh-CN', '已是最新版本', '检查更新'],
  ['zh-TW', '已是最新版本', '檢查更新'],
  ['en-US', 'Up to date', 'Check for updates'],
] as const)('keeps the manual check available when current in %s', async (locale, hint, label) => {
  const container = await mount(
    () => createElement(AboutPane, { updates: { ...idle, status: 'up-to-date' } }),
    locale,
  );
  expect(container.textContent).toContain(hint);
  const button = container.querySelector('button')!;
  expect(button.textContent).toBe(label);
  expect(button.disabled).toBe(false);
});
