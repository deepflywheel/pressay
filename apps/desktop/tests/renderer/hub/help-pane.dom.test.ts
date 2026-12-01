// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import type { DisplayLocale } from '@pressay/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HelpPane } from '../../../src/renderer/hub/settings/help-pane.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

/**
 * Set up the help section": Use the guide, help center, version description, and contact us.
 * The last three items involve opening the website pages in the current interface language in a browser; the "Contact Us" option opens the contact page of the website.
 */
let root: Root | undefined;
let host: HTMLDivElement | undefined;
const openOnboarding = vi.fn();
const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount(locale: DisplayLocale): Promise<HTMLDivElement> {
  const settings = defaultSettingsView('darwin', locale);
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    windows: { openOnboarding },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  host = container;
  root = mounted;
  await act(async () => {
    mounted.render(createElement(HelpPane));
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
  ['zh-CN', '联系我们', 'https://pressay.ai/zh-hans/contact/'],
  ['zh-TW', '聯絡我們', 'https://pressay.ai/zh-hant/contact/'],
  ['en-US', 'Contact us', 'https://pressay.ai/en/contact/'],
] as const)(
  '%s：「联系我们」排在版本说明之后，与帮助中心同形，打开当前界面语言的官网联系页',
  async (locale, label, url) => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
    const container = await mount(locale);
    const buttons = [...container.querySelectorAll('button')];
    const contact = buttons.find((item) => item.textContent === label)!;

    expect(contact).toBeDefined();
    // Last line; the same link line as the help center and version description (same type and external link icon).
    expect(buttons.at(-1)).toBe(contact);
    expect(buttons).toHaveLength(4);
    const [helpCenter, releaseNotes] = buttons.slice(1, 3) as [
      HTMLButtonElement,
      HTMLButtonElement,
    ];
    for (const row of [helpCenter, releaseNotes]) {
      expect(contact.className).toBe(row.className);
      expect(row.querySelector('svg')).not.toBeNull();
    }

    expect(contact.querySelector('svg')).not.toBeNull();

    await act(async () => {
      await userEvent.click(contact);
    });

    expect(opened).toHaveBeenCalledExactlyOnceWith(url);
    expect(openOnboarding).not.toHaveBeenCalled();
  },
);
