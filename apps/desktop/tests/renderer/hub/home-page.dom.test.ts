// @vitest-environment jsdom

import { OUTPUT_LANGUAGE_SCHEMA } from '@pressay/contracts';

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { GeneralPane } from '../../../src/renderer/hub/settings/general-pane.js';
import { HomePage } from '../../../src/renderer/hub/pages/home-page.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { AuthState, DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

let root: Root;
let host: HTMLDivElement;
let settings = defaultSettingsView('darwin', 'zh-CN');
let auth: AuthState;
let publishAuth: (state: AuthState) => void;
const openOnboarding = vi.fn(async () => undefined);
const onOpenPrivacy = vi.fn();
const startCapture = vi.fn(async () => undefined);
const stopCapture = vi.fn(async () => undefined);
const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  settings = defaultSettingsView('darwin', 'zh-CN');
  auth = {
    user: {
      id: '6e2e0000-0000-4000-8000-000000000003',
      email: 'dev@df.test',
      createdAt: '2026-01-01T00:00:00Z',
    },
    signedIn: true,
    preferences: null,
    quota: null,
    entitlement: null,
    stats: {
      totalRuns: 1,
      totalWords: 90,
      averageWordsPerMinute: 90,
      secondsSaved: 60,
      totalDurationMs: 60_000,
    },
  };
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    permissions: {
      get: async () => ({ accessibility: true, microphone: 'granted', keyMonitorRunning: true }),
      onChanged: () => () => undefined,
    },
    auth: {
      getState: async () => auth,
      onStateChanged: (listener: typeof publishAuth) => {
        publishAuth = listener;
        return () => undefined;
      },
    },
    windows: { openOnboarding },
    speech: { getProviders: async () => null },
    keyboard: {
      startCapture,
      stopCapture,
      onKeysChanged: () => () => undefined,
      onCaptured: () => () => undefined,
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [] },
  });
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

async function render(): Promise<void> {
  await act(async () => {
    root.render(createElement(HomePage, { onOpenPrivacy }));
  });
  await flush();
}

it.each([
  [
    'zh-CN',
    '按下说话，不必打字',
    ['累计字数', '节省时间', '平均口述速度', '总口述时间'],
    ['口述模式', '翻译模式', '指令模式'],
  ],
  [
    'en-US',
    'Press, say, don’t type',
    ['Total words', 'Time saved', 'Average dictation speed', 'Total dictation time'],
    ['Dictation Mode', 'Translation Mode', 'Command Mode'],
  ],
  [
    'zh-TW',
    '按下說話，不必打字',
    ['累計字數', '節省時間', '平均口述速度', '總口述時間'],
    ['口述模式', '翻譯模式', '指令模式'],
  ],
] as const)(
  'pressay-rf-2026-09-15-4 %s 页首只有大标题，四项洞察与三种简短用法按序显示',
  async (locale, title, labels, modes) => {
    settings = defaultSettingsView('darwin', locale);
    auth = { ...auth, stats: { ...auth.stats!, totalWords: 22_000 } };
    await render();
    const intro = host.querySelector('[data-testid="home-intro"]')!;
    const insights = host.querySelector('[data-testid="home-insights"]')!;
    const guide = host.querySelector('[data-testid="home-mode-guide"]')!;

    expect(host.querySelectorAll('h1')).toHaveLength(1);
    expect(intro.querySelector('h1')?.textContent).toBe(title);
    expect(intro.textContent).toBe(title);
    expect(intro.children).toHaveLength(1);
    const cards = insights.querySelectorAll('section');

    expect(cards).toHaveLength(4);
    expect(cards[0]?.firstElementChild?.textContent).toBe(
      locale === 'en-US' ? '22Kwords' : '22K字',
    );
    expect(cards[2]?.firstElementChild?.textContent).toBe(
      { 'zh-CN': '90每分钟字数', 'zh-TW': '90每分鐘字數', 'en-US': '90WPM' }[locale],
    );
    labels.forEach((label, index) => expect(cards[index]?.textContent).toContain(label));

    expect(intro.compareDocumentPosition(insights) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(insights.compareDocumentPosition(guide) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([...guide.querySelectorAll('h3')].map((heading) => heading.textContent)).toEqual(modes);
    expect(
      [...guide.querySelectorAll('section')].map((section) => section.querySelectorAll('p').length),
    ).toEqual([1, 1, 1]);
    // The pattern description corresponds one-to-one with the entrance, and the instruction description covers both creation and modification, without the premise of selection.
    expect(guide.querySelector('[data-testid="home-mode-dictation"] p')?.textContent).toBe(
      {
        'zh-CN': '自然说话，\nPressay 帮你整理成文。',
        'en-US': 'Say it naturally.\nPressay polishes your words.',
        'zh-TW': '自然說話，\nPressay 幫你整理成文。',
      }[locale],
    );
    expect(guide.querySelector('[data-testid="home-mode-translation"] p')?.textContent).toBe(
      {
        'zh-CN': '用熟悉的语言说，\nPressay 帮你翻译成文。',
        'en-US': 'Say it in a familiar language.\nPressay translates.',
        'zh-TW': '用熟悉的語言說，\nPressay 幫你翻譯成文。',
      }[locale],
    );
    expect(guide.querySelector('[data-testid="home-mode-command"] p')?.textContent).toBe(
      {
        'zh-CN': '说出你的要求，\nPressay 帮你写好或改好。',
        'en-US': 'Say what you need.\nPressay writes or edits.',
        'zh-TW': '說出你的要求，\nPressay 幫你寫好或改好。',
      }[locale],
    );
    if (locale === 'zh-CN') {
      expect(
        [...guide.querySelectorAll('section p')].map((paragraph) => paragraph.textContent),
      ).toEqual([
        '自然说话，\nPressay 帮你整理成文。',
        '用熟悉的语言说，\nPressay 帮你翻译成文。',
        '说出你的要求，\nPressay 帮你写好或改好。',
      ]);
    }

    expect(guide.querySelectorAll('button')).toHaveLength(4);
    expect(guide.querySelectorAll('[data-testid="home-mode-grid"] button')).toHaveLength(3);
    expect(
      guide.querySelector(
        '[aria-label="翻译目标语言"], [aria-label="翻譯目標語言"], [aria-label="Translation language"]',
      ),
    ).toBeNull();
    expect(insights.querySelector('button')).toBeNull();
  },
);

it('使用引导打开原生引导，隐私示意图可直接进入隐私设置', async () => {
  await render();
  const click = async (label: string) => {
    const button = Array.from(document.body.querySelectorAll('button')).find(
      (item) => item.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => {
      await userEvent.click(button!);
    });
  };
  await click('使用引导');
  expect(openOnboarding).toHaveBeenCalledOnce();
  await click('口述与隐私');
  const privacy = document.querySelector('[data-testid="home-privacy"]');
  expect(privacy?.textContent).toContain('语音识别服务商');
  expect(privacy?.textContent).toContain('历史记录');
  expect(privacy?.textContent).toMatch(
    /普通口述.*局部快照.*Amazon Bedrock.*未获得有效结果.*阿里云百炼/u,
  );
  await click('查看隐私设置');
  expect(onOpenPrivacy).toHaveBeenCalledOnce();
});

it('首次口述前零值带单位、速度仅显示横线，断网后四项均只显示横线，重连后恢复', async () => {
  auth = {
    ...auth,
    stats: {
      totalRuns: 0,
      totalWords: 0,
      secondsSaved: 0,
      averageWordsPerMinute: 0,
      totalDurationMs: 0,
    },
  };
  await render();
  expect(host.querySelector('h1')?.textContent).toBe('试试第一句口述');
  const values = () =>
    Array.from(
      host.querySelectorAll('[data-testid="home-insights"] section'),
      (card) => card.firstElementChild?.textContent,
    );
  const initialValues = ['0字', '0分钟', '—', '0分钟'];
  expect(values()).toEqual(initialValues);
  const online = vi.spyOn(navigator, 'onLine', 'get');
  try {
    online.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(host.querySelector('h1')?.textContent).toBe('暂时无法连接');
    expect(values()).toEqual(['—', '—', '—', '—']);
    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(host.querySelector('h1')?.textContent).toBe('试试第一句口述');
    expect(values()).toEqual(initialValues);
  } finally {
    online.mockRestore();
  }
});

it('四项统计跟随账户回执，平均速度显示整数 WPM，退出后清空全部数值', async () => {
  settings = defaultSettingsView('darwin', 'en-US');
  await render();
  const [words, saved, speed, duration] = host.querySelectorAll(
    '[data-testid="home-insights"] section',
  );
  const intro = host.querySelector('[data-testid="home-intro"]')!;

  expect(speed?.textContent).toBe('90WPMAverage dictation speed');

  await act(async () => {
    publishAuth({
      ...auth,
      stats: {
        totalRuns: 4,
        totalWords: 16_494,
        averageWordsPerMinute: 270.4,
        secondsSaved: 18_332,
        totalDurationMs: 3_660_000,
      },
    });
  });

  expect(words?.textContent).toBe('16.4KwordsTotal words');
  expect(saved?.textContent).toBe('5hr6minTime saved');
  expect(speed?.textContent).toBe('270WPMAverage dictation speed');
  expect(duration?.textContent).toBe('1hr1minTotal dictation time');
  expect(intro.textContent).toBe('Press, say, don’t type');
  await act(async () => {
    publishAuth({ ...auth, signedIn: false, user: null, stats: null });
  });
  for (const card of [words, saved, speed, duration]) {
    expect(card?.firstElementChild?.textContent).toBe('—');
  }
});

it('旧响应缺少时长时仅显示横线，收到零值后时长显示 0 分钟、速度仅显示横线', async () => {
  settings = defaultSettingsView('darwin', 'en-US');
  auth = {
    ...auth,
    stats: { totalRuns: 1, totalWords: 90, averageWordsPerMinute: 90, secondsSaved: 60 },
  };
  await render();
  const [words, saved, speed, duration] = host.querySelectorAll(
    '[data-testid="home-insights"] section',
  );

  expect(words?.textContent).toBe('90wordsTotal words');
  expect(saved?.textContent).toBe('1minTime saved');
  expect(speed?.textContent).toBe('90WPMAverage dictation speed');
  expect(duration?.textContent).toBe('—Total dictation time');

  await act(async () => {
    publishAuth({
      ...auth,
      stats: {
        totalRuns: 0,
        totalWords: 0,
        averageWordsPerMinute: 0,
        secondsSaved: 0,
        totalDurationMs: 0,
      },
    });
  });

  expect(duration?.textContent).toBe('0minTotal dictation time');
  expect(speed?.textContent).toBe('—Average dictation speed');
});

it.each([
  ['en-US', 'Right Alt'],
  ['zh-CN', '右 Alt'],
  ['zh-TW', '右 Alt'],
] as const)('Windows 默认快捷键的文字与读屏名随界面语言：%s 显示 %s', async (locale, label) => {
  settings = defaultSettingsView('win32', locale);
  await render();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="home-shortcut-edit"]')!;

  expect(button.textContent).toBe(label);
  expect(button.getAttribute('aria-label')).toContain(label);
  if (locale === 'en-US') expect(button.getAttribute('aria-label')).not.toMatch(/\p{Script=Han}/u);
});

it('已保存的组合即便字母在前，首页文字也按修饰键在前展示', async () => {
  const base = defaultSettingsView('win32', 'en-US');
  settings = { ...base, device: { ...base.device, voiceShortcut: ['A', 'LeftAlt'] } };
  await render();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="home-shortcut-edit"]')!;

  expect(button.textContent).toBe('Left Alt + A');
});

it.each(['dictation', 'translation', 'command'] as const)(
  '[pressay-rf-2026-11-03] %s 快捷键可用键盘编辑，Esc 关闭并回到对应入口',
  async (mode) => {
    settings = {
      ...settings,
      device: {
        ...settings.device,
        voiceShortcut: ['F19'],
        translationShortcut: ['F18'],
        commandShortcut: ['F17'],
      },
    };
    await render();
    const button = [
      ...host.querySelectorAll<HTMLButtonElement>(`[data-testid="home-mode-${mode}"] button`),
    ].at(-1)!;

    expect(button.querySelectorAll('kbd, .kbd').length).toBeGreaterThan(0);
    expect(button.textContent).toContain(
      { dictation: 'F19', translation: 'F18', command: 'F17' }[mode],
    );
    act(() => button.focus());
    await act(async () => {
      await userEvent.keyboard('{Enter}');
    });
    // Record pop-ups and bind them to the body using React Aria; the focus returns to the entrance frame after the pop-up is closed.
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(startCapture).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe(
      { dictation: '口述快捷键', translation: '翻译快捷键', command: '指令快捷键' }[mode],
    );
    expect(document.body.querySelector('[role="dialog"]')?.textContent).not.toMatch(/F19|F18|F17/);

    await act(async () => {
      await userEvent.keyboard('{Escape}');
    });

    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(stopCapture).toHaveBeenCalledOnce();

    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    expect(document.activeElement).toBe(button);
  },
);

it('[pressay-rf-2026-11-03-3] 翻译选择器显示 109 项，旧英语目标对应美式选项', async () => {
  settings = {
    ...settings,
    preferences: {
      ...settings.preferences,
      translationLanguages: [OUTPUT_LANGUAGE_SCHEMA.parse('en')],
    },
  };
  await act(async () => {
    root.render(createElement(GeneralPane));
  });
  await flush();
  const user = userEvent.setup();
  await act(async () => {
    await user.click(host.querySelector('[aria-label="翻译目标语言"]')!);
  });
  await flush();
  await act(async () => {
    await user.click(
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) =>
        button.textContent?.includes('添加另一种语言'),
      )!,
    );
  });
  const dialog = document.querySelector('[role="dialog"]')!;

  expect(dialog.querySelector('input[type="search"]')?.getAttribute('placeholder')).toContain(
    '109',
  );
  const choices = dialog.querySelectorAll('input[type="checkbox"]');

  expect(choices).toHaveLength(109);
  for (const legacy of ['en', 'es', 'fr', 'zh']) {
    expect(dialog.querySelector(`input[value="${legacy}"]`)).toBeNull();
  }
  const chosen = dialog.querySelector('input[value="en-US"]') as HTMLInputElement;

  expect(chosen.checked).toBe(true);
});

it('设置中新选语言移到数组首位，只向账户偏好提交列表', async () => {
  settings = {
    ...settings,
    preferences: { ...settings.preferences, translationLanguages: ['en-US'] },
  };
  const update = vi.fn(async () => settings);
  window.pressay.settings.update = update;
  await act(async () => {
    root.render(createElement(GeneralPane));
  });
  await flush();
  await act(async () => userEvent.click(host.querySelector('[aria-label="翻译目标语言"]')!));
  await act(async () =>
    userEvent.click(
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) =>
        button.textContent?.includes('添加另一种语言'),
      )!,
    ),
  );
  const japanese = document.querySelector<HTMLInputElement>('[role="dialog"] input[value="ja"]')!;
  await act(async () => userEvent.click(japanese));

  expect(update).toHaveBeenCalledExactlyOnceWith({
    preferences: { translationLanguages: ['ja', 'en-US'] },
  });
});
