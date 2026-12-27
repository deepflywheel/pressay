import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import type { DictionaryEntry } from '@pressay/contracts';
import type { HistoryEntry } from '@pressay/local-storage';

import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  hostGatewayCalls,
  writeHelperScenario,
  writeSignedInState,
} from './runtime.js';

/**
 * Full-page walkthrough of Hub.
 *
 * Capture the top, middle, and bottom of the scrollable real data scenario page by page, while ensuring that the scrollable area is accessible.
 * No horizontal overflow, no rendering errors. Three structural lines are present. Screenshots should be placed in the local artifacts directory for manual review before release.
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const screenshotDir = path.resolve(appRoot, '../../artifacts/desktop/hub-scroll-screens');

interface ScrollMetric {
  readonly page: string;
  readonly scheme: 'light' | 'dark';
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly captures: readonly string[];
}

let app: ElectronApplication;
let userDataDir: string;

const SAMPLE_TEXTS = [
  '把明天的产品评审改到下午三点，参会人里再加上设计和客户端同学。',
  '这周先把桌面端的核心路径收紧，历史记录和词典都要能在首屏看懂。',
  'Pressay 应该像一个安静的工具，需要的时候出现，不需要的时候尽量不占注意力。',
  '帮我整理一封简短的项目进度邮件，说明已经完成布局调整、视觉检查和回归测试。',
  '新版本重点优化了语音输入后的编辑体验，保留原始转录，也能查看每一次成稿和翻译。',
  '请记住 ExamplePublisher、ExampleNotes、ExampleReader 和 ExampleStudio 这些产品名称。',
] as const;

/** Host application name of the historical row; the host identity can be obtained on the desktop, so null is not written here. */
const APP_NAMES = ['Notion', '飞书', 'Slack', '邮件'] as const;

/**
 * Clamps must be annotated according to the contract type: both historical lines and entries are closed enumerations + strict / line-by-line discard.
 * Values outside the defined range (`cleared` has actually occurred) will not cause an error.
 * Just those lines were silently omitted, resulting in "a few pages missing", and it can only be seen after running the entire E2E.
 * Type errors will return to `tsc` in four seconds.
 */
function historyEntries(count = 27): readonly HistoryEntry[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, index) => {
    const text = SAMPLE_TEXTS[index % SAMPLE_TEXTS.length] ?? SAMPLE_TEXTS[0];
    const createdAt = new Date(
      now - index * 5 * 3_600_000 - Math.floor(index / 7) * 18 * 3_600_000,
    ).toISOString();
    const refined = index % 4 === 0 ? `${text}\n\n补充：结论需要明确负责人和完成时间。` : text;
    return {
      id: `scroll-history-${String(index).padStart(2, '0')}`,
      status: index % 11 === 0 ? 'closed' : 'inserted',
      destination: 'direct',
      text: refined,
      appName: APP_NAMES[index % APP_NAMES.length] ?? null,
      detectedLanguage: 'zh-CN',
      durationMs: 8_000 + index * 730,
      wordCount: refined.length,
      createdAt,
    };
  });
}

function dictionaryEntries(): readonly DictionaryEntry[] {
  const words = [
    'Pressay',
    'ExamplePublisher',
    'ExampleNotes',
    'ExampleReader',
    'ExampleStudio',
    'ExampleRecorder',
    '飞轮效应',
    '语音输入',
    '词典',
    '逐句顺稿',
    '内容卡片',
    '控制面',
    '顾北辰',
    '周予安',
    '林知夏',
    'AIGC',
    'RAG',
    'TypeScript',
    'Electron',
    'Playwright',
    'Tailwind CSS',
    'PostgreSQL',
    'Supabase',
    'Vercel',
    'Notion',
    'Figma',
    'Slack',
    '飞书',
    '微信读书',
    '小宇宙',
  ] as const;
  return words.map((word, index) => {
    const createdAt = new Date(Date.now() - index * 60_000).toISOString();
    return {
      id: `scroll-dictionary-${String(index).padStart(2, '0')}`,
      word,
      source: 'manual',
      createdAt,
      modifiedAt: createdAt,
      heardAs: [],
      frequencyUsed: 0,
      lastUsedAt: null,
      pinned: false,
      deletedAt: null,
      revision: null,
    };
  });
}

async function launch(historyCount = 27): Promise<Page> {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-scroll-e2e-'));
  writeHelperScenario(userDataDir, { accessibility: true, microphone: 'granted' });
  // History and Dictionary belong to the account directory.
  const accountDir = writeSignedInState(userDataDir, {
    token: 'e2e-scroll-token-0123456789abcdef0123456789abcdef',
    user: {
      id: '6e2e0000-0000-4000-8000-000000000002',
      email: 'design-review@pressay.test',
      createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
    },
    preferences: { displayName: '小吴', locale: 'zh-CN', historyRetention: 'forever' },
  });
  writeFileSync(
    path.join(accountDir, 'history.jsonl'),
    `${historyEntries(historyCount)
      .toReversed()
      .map((entry) => JSON.stringify(entry))
      .join('\n')}\n`,
  );
  writeFileSync(
    path.join(accountDir, 'dictionary.json'),
    JSON.stringify({ revision: 0, entries: dictionaryEntries() }),
  );

  app = await electron.launch({
    executablePath: e2eExecutablePath,
    args: [e2eAppEntry, '--no-sandbox'],
    env: e2eEnvironment(userDataDir),
  });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const hub = app.windows().find((candidate) => candidate.url().includes('hub.html'));
    if (hub) {
      await hub.waitForLoadState('domcontentloaded');
      await hub.getByText('首页', { exact: true }).waitFor({ timeout: 15_000 });
      return hub;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Hub 窗口没有出现');
}

async function setScheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await app.evaluate(({ nativeTheme }, target) => {
    nativeTheme.themeSource = target;
  }, scheme);
  await page.emulateMedia({ colorScheme: scheme });
  await page.waitForTimeout(180);
}

async function captureScrollPositions(
  page: Page,
  scroll: Locator,
  name: string,
  scheme: 'light' | 'dark',
): Promise<ScrollMetric> {
  const dimensions = await scroll.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(dimensions.scrollWidth, `${name} 不应出现横向滚动`).toBeLessThanOrEqual(
    dimensions.clientWidth + 1,
  );

  const maxScroll = Math.max(0, dimensions.scrollHeight - dimensions.clientHeight);
  const positions =
    maxScroll > 4
      ? ([
          ['top', 0],
          ['middle', Math.round(maxScroll / 2)],
          ['bottom', maxScroll],
        ] as const)
      : ([['full', 0]] as const);
  const captures: string[] = [];

  for (const [position, top] of positions) {
    await scroll.evaluate((element, nextTop) => {
      element.scrollTop = nextTop;
    }, top);
    await page.waitForTimeout(120);
    const actualTop = await scroll.evaluate((element) => element.scrollTop);
    // The target position is calculated from the rounded scrollHeight/clientHeight, while scrollTop is determined by the browser.
    // The clamping reaches the true upper limit of the score, with a natural difference of less than 1px between the two. Getting tighter than this will only result in any one of them being...
    // Any significant changes are treated as false failures, but this test case aims to verify that the user can navigate to the desired location.
    expect(Math.abs(actualTop - top), `${name} ${position} 滚动位置`).toBeLessThanOrEqual(1);
    const filename = `${name}-${scheme}-${position}.png`;
    await page.screenshot({ path: path.join(screenshotDir, filename) });
    captures.push(filename);
  }

  return { page: name, scheme, ...dimensions, captures };
}

test.afterEach(async () => {
  await cleanupE2eResources({ app, userDataDirectory: userDataDir });
});

test('逐页滚动检查 Hub 与全部设置分区', async () => {
  test.setTimeout(180_000);
  mkdirSync(screenshotDir, { recursive: true });
  const hub = await launch();
  const pageErrors: string[] = [];
  hub.on('pageerror', (error) => pageErrors.push(error.message));
  const metrics: ScrollMetric[] = [];

  const mainPages = [
    { label: '首页', name: 'home', heading: '按下说话，不必打字' },
    { label: '历史记录', name: 'history', heading: '历史记录' },
    { label: '词典', name: 'dictionary', heading: '词典' },
  ] as const;
  const settingsPages = [
    { label: '账户', name: 'account', heading: '账户' },
    { label: '设置', name: 'general', heading: '设置' },
    { label: '帮助', name: 'help', heading: '帮助' },
    { label: '关于', name: 'about', heading: '关于' },
  ] as const;

  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(hub, scheme);

    for (const page of mainPages) {
      await hub.getByText(page.label, { exact: true }).click();
      await expect(hub.getByRole('heading', { name: page.heading })).toBeVisible();
      await hub.waitForTimeout(150);
      if (page.name === 'history') {
        await expect(hub.getByRole('heading', { name: '今天', exact: true })).toBeVisible();
      }
      metrics.push(
        await captureScrollPositions(
          hub,
          hub.getByTestId(page.name === 'home' ? 'hub-main' : 'data-scroll'),
          page.name,
          scheme,
        ),
      );
    }

    await hub.getByRole('button', { name: '账户菜单', exact: true }).click();
    await hub.getByRole('menuitem', { name: '账户', exact: true }).click();
    const dialog = hub.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('navigation').getByRole('button')).toHaveText(
      settingsPages.map((page) => page.label),
    );
    for (const page of settingsPages) {
      await dialog.getByRole('button', { name: page.label, exact: true }).click();
      await expect(dialog.getByRole('heading', { name: page.heading, exact: true })).toBeVisible();
      await hub.waitForTimeout(150);
      metrics.push(
        await captureScrollPositions(
          hub,
          hub.getByTestId('settings-content-scroll'),
          `settings-${page.name}`,
          scheme,
        ),
      );
    }
    await hub.getByRole('button', { name: '关闭' }).click();
    await expect(dialog).toBeHidden();
  }

  writeFileSync(path.join(screenshotDir, 'scroll-metrics.json'), JSON.stringify(metrics, null, 2));

  expect(pageErrors, 'Hub 不应出现未捕获的渲染异常').toEqual([]);
});

test('设置弹窗锁住键盘焦点，关闭后回到原入口', async () => {
  const hub = await launch();
  const opener = hub.getByRole('button', { name: '账户菜单', exact: true });
  await opener.click();
  await hub.getByRole('menuitem', { name: '账户', exact: true }).click();

  const dialog = hub.getByTestId('settings-dialog');

  await expect(dialog).toBeVisible();
  expect(
    await hub.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="settings-dialog"]')),
    ),
  ).toBe(true);

  // After walking a full circle, the focus must not fall behind the Hub; a visible focus ring is required in keyboard mode.
  for (let index = 0; index < 24; index += 1) {
    await hub.keyboard.press('Tab');
    expect(
      await hub.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-testid="settings-dialog"]')),
      ),
    ).toBe(true);
  }
  const focusStyle = await hub.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const style = getComputedStyle(active);
    // The HeroUI component uses React Aria to set the `data-focus-visible` attribute when the keyboard is focused, enabling the focus ring to be displayed.
    // (Controls like switches and radio buttons are marked on labels that contain hidden input boxes); other elements have a global 2px solid outline.
    return {
      visible:
        Boolean(active.closest('[data-focus-visible="true"]')) ||
        (style.outlineStyle === 'solid' && style.outlineWidth === '2px'),
    };
  });

  expect(focusStyle).toEqual({ visible: true });

  await hub.keyboard.press('Escape');

  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  /*
   * The destructive confirmation box must also focus on the security options as the initial focus and return to the trigger control after cancellation.
   * Clear without a separate button: It is borne by the reserved duration (history local boundary) – the same ability has two entrances.
   * This confirmation box is only triggered because the duration is being shortened. In other words, the reason for displaying this box is the reduction in duration itself.
   */
  await hub.getByText('历史记录', { exact: true }).click();
  // The confirmation box only appears when "there is indeed something to delete" (changeRetention of history-page).
  // The historical entries are retrieved asynchronously. If they are not available, the dropdown is changed without notification, following the path used in the silent application.
  // The confirmation dialog never appears, yet the product is actually not damaged.
  await expect(hub.getByTestId('history-row').first()).toBeVisible();
  // Retention duration for HeroUI Select: The trigger's accessible name includes the line header; click on the list and then select "Never".
  // After selection, the focus returns to the trigger, and when the confirmation box closes, the focus is reverted to it.
  const retention = hub.getByRole('button', { name: /保存历史/u });
  await retention.click();
  await hub.getByRole('option', { name: '从不', exact: true }).click();
  const confirm = hub.getByRole('dialog', { name: '缩短保存时长？' });

  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole('button', { name: '取消' })).toBeFocused();
  for (let index = 0; index < 6; index += 1) {
    await hub.keyboard.press('Tab');
    expect(await confirm.evaluate((element) => element.contains(document.activeElement))).toBe(
      true,
    );
  }
  await hub.keyboard.press('Escape');

  await expect(confirm).toBeHidden();
  await expect(retention).toBeFocused();
});

test('从帮助切换到关于后，点击版本说明打开当前界面语言的公开产品更新页', async () => {
  const hub = await launch();
  await hub.getByRole('button', { name: '账户菜单', exact: true }).click();
  await hub.getByRole('menuitem', { name: '帮助', exact: true }).click();

  const dialog = hub.getByTestId('settings-dialog');

  await expect(dialog.getByRole('heading', { name: '帮助', exact: true })).toBeVisible();
  // The end of the external link line contains only an upward-pointing arrow.
  await expect(
    dialog.getByRole('button', { name: '帮助中心', exact: true }).locator('svg'),
  ).toHaveCount(1);
  const releaseNotes = dialog.getByRole('button', { name: '版本说明', exact: true });
  await expect(releaseNotes).toHaveCount(0);
  await dialog.getByRole('button', { name: '关于', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: '关于', exact: true })).toBeVisible();

  await expect(releaseNotes.locator('svg')).toHaveCount(1);
  await releaseNotes.click();

  // With interface language prefix, no root path: The root path is the language gateway, which will try again based on the browser language.
  // Users of the simplified interface may therefore be left on the English site (the localization rules).
  // shared/i18n.ts, localizedWebUrl). The interface language for E2E is zh-CN, hence it is /zh-hans/.
  await expect
    .poll(() => hostGatewayCalls(userDataDir))
    .toContainEqual({
      kind: 'open-external',
      url: 'https://pressay.ai/zh-hans/updates/',
    });

  await expect(dialog).toBeVisible();
});

test('永久保留的历史可以渐进加载到最后一条', async () => {
  const hub = await launch(125);
  await hub.getByText('历史记录', { exact: true }).click();

  await expect(hub.getByTestId('history-row')).toHaveCount(100);
  const more = hub.getByRole('button', { name: '加载更早记录' });

  await expect(more).toBeVisible();

  await more.click();

  await expect(hub.getByTestId('history-row')).toHaveCount(125);
  await expect(more).toHaveCount(0);
});

test('悬停浮出的行内动作不压住正文', async () => {
  const hub = await launch(8);
  await hub.getByText('历史记录', { exact: true }).click();

  // Pick the longest line: The short sentence can't even reach the right side, and it's impossible to tell whether it can be pressed down.
  const rows = hub.getByTestId('history-row');

  await expect(rows.first()).toBeVisible();
  const lengths = await rows.evaluateAll((elements) =>
    elements.map((element) => element.textContent?.length ?? 0),
  );
  const longest = lengths.indexOf(Math.max(...lengths));
  const row = rows.nth(longest);

  // The action at the end of the line is usually transparent, but it becomes visible when the line is hovered over; toBeVisible does not depend on transparency, so it is calculated directly.
  const actions = row.getByTestId('history-actions');
  const opacity = () => actions.evaluate((element) => getComputedStyle(element).opacity);
  await hub.mouse.move(0, 0);
  await expect.poll(opacity).toBe('0');
  await row.hover();
  await expect.poll(opacity).toBe('1');
  const copy = row.getByRole('button', { name: '复制' });

  await expect(copy).toBeVisible();
  mkdirSync(screenshotDir, { recursive: true });
  await hub.screenshot({ path: path.join(screenshotDir, 'history-row-actions.png') });

  /*
   * The emphasis is on layout assurance rather than aesthetics: the action column is a separate column within the grid and must be positioned entirely to the right of the main text column.
   * The previous action was absolute positioning, floating above the text, making it difficult to read long sentences.
   * As long as this invariant holds, overlap cannot occur again, regardless of the text length.
   */
  const geometry = await row.evaluate((element) => {
    const paragraph = element.querySelector('p');
    // The first column is a container for time and pattern, and the action group is in the last column of the grid. Take it by position, not by the first div.
    const actions = element.querySelector(':scope > div:last-child');
    if (!paragraph || !actions) throw new Error('行结构缺少正文或动作组');
    return {
      textRight: paragraph.getBoundingClientRect().right,
      actionsLeft: actions.getBoundingClientRect().left,
    };
  });

  expect(
    geometry.actionsLeft,
    `动作左边缘 ${String(geometry.actionsLeft)} 必须落在正文右边缘 ${String(geometry.textRight)} 之后`,
  ).toBeGreaterThanOrEqual(geometry.textRight);

  // This fixture has no feedback capability grant. Every row must still expose the action.
  await expect(rows).toHaveCount(8);
  for (const item of await rows.all()) {
    await expect(item.getByRole('button', { name: '反馈', exact: true })).toHaveCount(1);
  }
  const quote = await row.locator('[data-user-content]').first().innerText();
  await row.getByRole('button', { name: '反馈', exact: true }).click();
  const composer = hub.getByTestId('history-feedback-composer');
  await expect(composer).toBeVisible();
  await expect(hub.getByTestId('history-feedback-entry').locator('[data-user-content]')).toHaveText(
    quote,
  );
  await hub.getByRole('button', { name: '取消', exact: true }).click();
  await expect(composer).toBeHidden();
});
