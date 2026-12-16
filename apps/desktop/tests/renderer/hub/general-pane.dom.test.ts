// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { GeneralPane } from '../../../src/renderer/hub/settings/general-pane.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type {
  AuthState,
  DesktopBridge,
  DesktopSettingsView,
} from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

/**
 * "Follow System" indicates the system language that will be displayed after selection (the localization rules).
 * Not currently active explicit selection: When explicitly selecting Traditional Chinese and the system is in Simplified Chinese, this item must be set to "Simplified Chinese".
 */
let root: Root;
let host: HTMLDivElement;
let settings: DesktopSettingsView;

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const auth: AuthState = {
    user: null,
    signedIn: false,
    preferences: null,
    quota: null,
    stats: null,
    entitlement: null,
  };
  const bridge = {
    app: { getPlatform: () => 'darwin', openExternal: async () => undefined },
    settings: {
      get: async () => settings,
      onChanged: () => () => undefined,
      update: async () => settings,
    },
    auth: {
      getState: async () => auth,
      onStateChanged: () => () => undefined,
      updateSpeechProvider: async () => undefined,
    },
    speech: { getProviders: async () => null },
    keyboard: {
      startCapture: async () => undefined,
      stopCapture: async () => undefined,
      onKeysChanged: () => () => undefined,
      onCaptured: () => () => undefined,
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [] },
  });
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

it('显式选了繁体、系统是简体：「跟随系统」标注简体中文，而不是当前选中的繁体', async () => {
  const base = defaultSettingsView('darwin', 'zh-TW');
  settings = {
    ...base,
    device: { ...base.device, localeOverride: 'zh-TW' },
    locale: 'zh-TW',
    systemLocale: 'zh-CN',
  };
  await act(async () => {
    root.render(createElement(GeneralPane));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  // The interface language is HeroUI Select: The trigger indicates the current selection, and the "Follow System" item is only visible in the expanded list.
  // The pop-up selector and recording box are also part of the Select trigger box, distinguished by the data-picker-trigger.
  const trigger = host.querySelector<HTMLButtonElement>(
    '.select:not([data-picker-trigger]) [data-slot="select-trigger"]',
  )!;

  expect(trigger.textContent).toBe('繁體中文');
  await act(async () => {
    await userEvent.click(trigger);
  });
  const followSystem = document.body.querySelector<HTMLElement>(
    '[role="option"][data-key="system"]',
  );

  expect(followSystem?.textContent).toBe('跟隨系統（简体中文）');
  expect(
    document.body.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-key'),
  ).toBe('zh-TW');
});

it('切回「跟随系统」只清本机覆盖，不向账户写语言；本机没选时选中项回落到账户语言（L3）', async () => {
  const base = defaultSettingsView('darwin', 'zh-TW');
  const updates: unknown[] = [];
  settings = {
    ...base,
    device: { ...base.device, localeOverride: 'en-US' },
    preferences: { ...base.preferences, locale: 'zh-TW' },
    locale: 'en-US',
    systemLocale: 'zh-CN',
  };
  (window as unknown as { pressay: DesktopBridge }).pressay.settings.update = async (patch) => {
    updates.push(patch);
    return settings;
  };
  await act(async () => {
    root.render(createElement(GeneralPane));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const trigger = host.querySelector<HTMLButtonElement>(
    '.select:not([data-picker-trigger]) [data-slot="select-trigger"]',
  )!;

  expect(trigger.textContent).toBe('English');
  await act(async () => {
    await userEvent.click(trigger);
  });
  await act(async () => {
    await userEvent.click(
      document.body.querySelector<HTMLElement>('[role="option"][data-key="system"]')!,
    );
  });

  expect(updates).toEqual([{ device: { localeOverride: null } }]);

  // Local coverage cleared, account still in traditional Chinese: Select "Account Language" instead of "Follow System".
  settings = { ...settings, device: { ...settings.device, localeOverride: null }, locale: 'zh-TW' };
  await act(async () => {
    root.render(createElement(GeneralPane, { key: 'reload', onOpenHistory: () => undefined }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(
    host.querySelector('.select:not([data-picker-trigger]) [data-slot="select-trigger"]')!
      .textContent,
  ).toBe('繁體中文');
});

it('弹出选择器、录制框与相邻下拉同一个 HeroUI Select 触发框：按下打开各自的弹窗，不展开列表', async () => {
  settings = defaultSettingsView('darwin', 'zh-CN');
  await act(async () => {
    root.render(createElement(GeneralPane));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  // Three mode shortcuts, interface languages, common spoken languages, punctuation, translation targets, microphones, a total of eight entries with the same format and width.
  const selects = [...host.querySelectorAll<HTMLElement>('.select')];

  expect(selects).toHaveLength(8);
  for (const select of selects) {
    expect(select.classList.contains('select--secondary')).toBe(true);
    expect(select.style.width).toBe('228px');
    expect(select.querySelector('[data-slot="select-trigger"]')).not.toBeNull();
  }
  const pickers = selects.filter((select) => select.hasAttribute('data-picker-trigger'));

  expect(pickers).toHaveLength(6);
  for (const picker of pickers) {
    expect(
      picker.querySelector('[data-slot="select-trigger"]')!.getAttribute('aria-haspopup'),
    ).toBe('dialog');
  }
  // Three recording boxes lack downward arrows, while the other three pop-up selectors end with the same downward arrow as in HeroUI.
  expect(
    pickers.map(
      (picker) =>
        picker.querySelector(
          '[data-slot="select-default-indicator"], [data-slot="select-indicator"]',
        ) !== null,
    ),
  ).toEqual([false, false, false, true, true, true]);
  // The value is the actual current setting, not displayed as a placeholder.
  expect(pickers[3]!.querySelector('[data-slot="select-value"]')!.className).toContain(
    'text-field-foreground',
  );

  // Mouse click: Opens the pop-up for common oral communication, without expanding any lists.
  await act(async () => {
    await userEvent.click(pickers[3]!.querySelector('[data-slot="select-trigger"]')!);
  });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;

  expect(dialog.querySelector('h2')?.textContent).toBe('常用口述语言');
  expect(document.body.querySelector('[role="listbox"]')).toBeNull();

  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });

  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // The keyboard opens the existing language radio button pop-up, and no pop-up remains after cancellation.
  const target = pickers[4]!.querySelector<HTMLButtonElement>('[data-slot="select-trigger"]')!;
  act(() => target.focus());
  await act(async () => {
    await userEvent.keyboard('{Enter}');
  });

  expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe('翻译目标语言');
  expect(document.body.querySelector('[role="listbox"]')).toBeNull();

  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });

  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // Keyboard press: Enter to open the recording pop-up.
  const recorder = pickers[0]!.querySelector<HTMLButtonElement>('[data-slot="select-trigger"]')!;
  act(() => recorder.focus());
  await act(async () => {
    await userEvent.keyboard('{Enter}');
  });

  expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe('口述快捷键');
  expect(document.body.querySelector('[role="listbox"]')).toBeNull();
});

for (const [locale, summary, defaultSummary] of [
  ['zh-CN', '中文、English', '默认：中文、English'],
  ['zh-TW', '中文、English', '預設：中文、English'],
  ['en-US', '中文, English', 'Default: 中文, English'],
] as const) {
  for (const useDefaults of [true, false]) {
    it(`${locale} 常用口述语言${useDefaults ? '默认' : '已选'}摘要保留语言名之间的分隔`, async () => {
      const base = defaultSettingsView('darwin', locale);
      settings = {
        ...base,
        locale,
        device: { ...base.device, localeOverride: locale },
        preferences: { ...base.preferences, spokenLanguages: useDefaults ? [] : ['zh', 'en'] },
      };
      await act(async () => {
        root.render(createElement(GeneralPane));
      });
      const values = [...host.querySelectorAll('[data-picker-trigger] [data-slot="select-value"]')];

      expect(values.map((value) => value.textContent)).toContain(
        useDefaults ? defaultSummary : summary,
      );
    });
  }
}

it('shows all punctuation styles and saves only the chosen account preference', async () => {
  settings = defaultSettingsView('darwin', 'zh-CN');
  const updates: unknown[] = [];
  (window as unknown as { pressay: DesktopBridge }).pressay.settings.update = async (patch) => {
    updates.push(patch);
    return settings;
  };
  await act(async () => {
    root.render(createElement(GeneralPane, { onOpenHistory: () => undefined }));
  });
  const trigger = [
    ...host.querySelectorAll<HTMLButtonElement>('[data-slot="select-trigger"]'),
  ].find((item) => item.textContent === '智能')!;
  await act(async () => {
    await userEvent.click(trigger);
  });
  const options = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((item) => item.dataset['key'])).toEqual(['smart', 'omitFinalPeriod', 'full']);
  expect(options[0]!.getAttribute('aria-selected')).toBe('true');
  expect(options[1]!.textContent).toContain('保留问号和感叹号');
  await act(async () => {
    await userEvent.click(options[1]!);
  });
  expect(updates).toEqual([{ preferences: { punctuationStyle: 'omitFinalPeriod' } }]);
});
