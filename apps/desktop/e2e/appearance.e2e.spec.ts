import { mkdirSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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

import {
  e2eAppEntry,
  cleanupE2eResources,
  e2eEnvironment,
  e2eExecutablePath,
  trackServerConnections,
  visualSnapshotStylePath,
  writeDeviceState,
  writeHelperScenario,
  writeSignedInState,
} from './runtime.js';
import { onboardingExamples } from './onboarding-examples.js';
import { enterExtensionTeaching, verifyOnboardingFooter } from './onboarding-footer.js';

/**
 * There are two outputs for the appearance regression: the repository baseline is automatically released for access control, and the local artifacts directory screenshots are provided for further review.
 * The animation is frozen by default in Playwright; the window-breaking animation waits explicitly until the final state before taking a screenshot.
 * A small amount of anti-aliasing differences is tolerable, but layout, color, and cutting will fail.
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const screenshotDir = path.resolve(appRoot, '../../artifacts/desktop/appearance-screens');

let app: ElectronApplication;
let userDataDir: string;
let offlineServer: Server;
let closeServerConnections: () => void;

type TestLocale = 'en-US' | 'zh-CN' | 'zh-TW';

async function launch(options: { signedIn: boolean; locale?: TestLocale }): Promise<void> {
  const locale = options.locale ?? 'zh-CN';
  // The appearance remains fixed at the local cache state; virtual sessions must not be sent to the development service that is currently running.
  // Otherwise, the PATCH triggered by the language setting will receive a 401 response, causing the session to be logged out before the screenshot is taken.
  offlineServer = createServer((request, response) => {
    if (request.url === '/api/v1/feature-flags') {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ flags: { desktopOnboardingSurvey: true } }));
      return;
    }
    response.writeHead(503, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        code: 'upstream_unavailable',
        message: 'Appearance fixture is offline',
      }),
    );
  });
  closeServerConnections = trackServerConnections(offlineServer);
  await new Promise<void>((resolve) => offlineServer.listen(0, '127.0.0.1', resolve));
  const { port } = offlineServer.address() as AddressInfo;
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-e2e-'));
  writeDeviceState(userDataDir, { localeOverride: locale });
  if (options.signedIn) {
    // Completed guidance, otherwise the startup will be classified under onboarding instead of hub.
    writeSignedInState(userDataDir, {
      token: 'e2e-appearance-token-0123456789abcdef0123456789abcdef',
      user: {
        id: '6e2e0000-0000-4000-8000-000000000003',
        email: 'dev@df.test',
        createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
      },
      preferences: { displayName: 'E2E', locale },
      device: { localeOverride: locale },
    });
    writeHelperScenario(userDataDir, { accessibility: true, microphone: 'granted' });
  }
  app = await electron.launch({
    executablePath: e2eExecutablePath,
    args: [
      e2eAppEntry,
      // NSArgumentDomain Only applies to this process; Automatic will change the scroll bar position due to changes in the guest pointer device.
      '-AppleShowScrollBars',
      'WhenScrolling',
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    env: e2eEnvironment(userDataDir, { PRESSAY_API_BASE_URL: `http://127.0.0.1:${String(port)}` }),
  });
  await expect
    .poll(() =>
      app.evaluate(({ systemPreferences }) =>
        systemPreferences.getUserDefault('AppleShowScrollBars', 'string'),
      ),
    )
    .toBe('WhenScrolling');
}

test.afterEach(async () => {
  await cleanupE2eResources({
    app,
    userDataDirectory: userDataDir,
    servers: [offlineServer],
    closeServerConnections: [closeServerConnections],
  });
});

async function setScheme(
  page: Page,
  scheme: 'light' | 'dark',
  relatedPages: readonly Page[] = [],
): Promise<void> {
  await app.evaluate(({ nativeTheme }, target) => {
    nativeTheme.themeSource = target;
  }, scheme);
  await Promise.all(
    [page, ...relatedPages].map((target) => target.emulateMedia({ colorScheme: scheme })),
  );
  await page.waitForTimeout(150);
}

/** Guide the window once with the "Press → Release" key flow according to the current binding, and the shape should be consistent with that of the native helper. */
async function pressVoiceShortcut(
  onboarding: Page,
  mode: 'dictation' | 'translation' | 'command' = 'dictation',
): Promise<void> {
  const binding = await onboarding.evaluate(async (mode) => {
    const device = (await window.pressay.settings.get()).device;
    return (
      (mode === 'translation'
        ? device.translationShortcut
        : mode === 'command'
          ? device.commandShortcut
          : device.voiceShortcut) ?? []
    );
  }, mode);
  for (const keys of [binding, []]) {
    await app.evaluate(({ BrowserWindow }, pressed) => {
      const target = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().includes('onboarding.html'),
      );
      target?.webContents.send('keyboard:keys-changed', pressed);
    }, keys);
  }
}

async function windowByUrl(entry: string): Promise<Page> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const page = app.windows().find((candidate) => candidate.url().includes(`${entry}.html`));
    if (page) {
      await page.waitForLoadState('domcontentloaded');
      if (['login', 'hub', 'onboarding'].includes(entry)) {
        // The DOM being loaded does not mean the rendering is complete; hidden/windowed windows may not have capturable frames.
        const nativeWindow = await app.browserWindow(page);
        try {
          await expect.poll(() => nativeWindow.evaluate((window) => window.isVisible())).toBe(true);
        } finally {
          await nativeWindow.dispose();
        }
        await page.bringToFront();
        await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
      }
      return page;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`窗口没有出现：${entry}`);
}

async function shoot(
  page: Page,
  name: string,
  options: { target?: Locator; compare?: boolean } = {},
): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, `${name}.png`) });
  if (options.compare === false) return;
  await expect(options.target ?? page).toHaveScreenshot(`${name}.png`, {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixelRatio: 0.005,
    // Repository baseline is set in CSS pixels, not bound to Retina scale factor; immediately adjacent to page.screenshot
    // Keep the device pixel version in the local artifacts directory for manual zoom review.
    scale: 'css',
    stylePath: visualSnapshotStylePath,
    threshold: 0.18,
  });
}

async function fixVisualViewport(
  page: Page,
  viewport: { width: number; height: number },
): Promise<void> {
  // The timing of the hidden title bar of BrowserWindow differs when Tart starts without a graphical interface, occasionally causing the same issue.
  // The 1040×720 outer frame is exposed as a 1040×684 content viewport. The visual baseline is directly fixed to render the viewport.
  // Whether the native frame completes the layout first becomes the input for the screenshot.
  await page.setViewportSize(viewport);
  await expect.poll(() => page.viewportSize()).toEqual(viewport);
}

async function openSettings(hub: Page, locale: TestLocale): Promise<void> {
  const labels = {
    'zh-CN': ['账户菜单', '设置'],
    'zh-TW': ['帳戶選單', '設定'],
    'en-US': ['Account menu', 'Settings'],
  } as const satisfies Record<TestLocale, readonly [string, string]>;
  const [account, settings] = labels[locale];
  await hub.getByRole('button', { name: account, exact: true }).click();
  await hub.getByRole('menuitem', { name: settings, exact: true }).click();
  await expect(hub.getByTestId('settings-content-scroll')).toBeVisible();
}

async function scrollSettingsToEnd(page: Page): Promise<void> {
  // After the device enumeration and font readiness, fix the scrolling position; only scroll to the title to maintain the scrolling position before localization.
  await expect(page.getByText(/Fake Default/u)).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const scroll = page.getByTestId('settings-content-scroll');
  await expect
    .poll(() =>
      scroll.evaluate((element) =>
        element instanceof HTMLElement ? element.offsetWidth - element.clientWidth : -1,
      ),
    )
    .toBe(0);
  await scroll.evaluate((element) =>
    element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }),
  );
  await expect
    .poll(() =>
      scroll.evaluate((element) =>
        Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
      ),
    )
    .toBeLessThanOrEqual(1);
}

/** Fixed paragraph height or scroll coordinates; verify that the user can actually read and click on the privacy group with the current font and in the window. */
async function verifySettingsLayout(page: Page, title: string): Promise<Locator> {
  await scrollSettingsToEnd(page);
  const scroll = page.getByTestId('settings-content-scroll');
  const privacy = scroll.getByTestId('settings-privacy');
  await expect(privacy.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const live = privacy.getByRole('region', { name: title, exact: true });
  await expect(live.getByText('Soniox', { exact: true })).toBeVisible();
  await expect(live.getByRole('link', { name: /Soniox/u })).toHaveCount(1);
  await expect(live.getByRole('radio')).toHaveCount(0);
  await expect(privacy.getByText('ElevenLabs', { exact: true })).toBeVisible();
  await expect(privacy.getByRole('link').last()).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() => privacy.evaluate((section) => section.scrollWidth <= section.clientWidth + 1))
    .toBe(true);
  await expect(privacy.getByRole('combobox')).toHaveCount(0);
  await live.scrollIntoViewIfNeeded();
  await expect(live.getByRole('link', { name: /Soniox/u })).toBeInViewport({ ratio: 1 });
  return live;
}

test('登录窗口浅深两色', async () => {
  await launch({ signedIn: false });
  const page = await windowByUrl('login');
  await fixVisualViewport(page, { width: 1040, height: 720 });

  await expect(page.getByRole('heading', { name: '登录 Pressay' })).toBeVisible();
  await expect(page.getByTestId('runtime-profile-badge')).toHaveText('E2E');

  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(page, scheme);
    await shoot(page, `login-${scheme}`);
  }
});

test('pressay-rf-2026-09-15-4 首页品牌主张、使用收益与简短用法在首屏可见', async () => {
  await launch({ signedIn: true });
  const hub = await windowByUrl('hub');
  await fixVisualViewport(hub, { width: 1200, height: 720 });
  await hub.waitForSelector('text=首页', { timeout: 15_000 });

  await expect(hub.getByTestId('home-shortcut-edit')).toBeVisible();
  await expect(hub.getByRole('heading', { level: 1 })).toHaveText('按下说话，不必打字');
  await expect(hub.getByTestId('home-intro').locator('p')).toHaveCount(0);
  // Show insights and benefits, with instructions carrying three distinct modes and their respective shortcuts.
  await expect(hub.getByTestId('home-insights').locator('section')).toHaveCount(4);
  await expect(hub.getByTestId('home-activity')).toHaveCount(0);
  await expect(hub.getByTestId('home-mode-guide').getByTestId('home-shortcut-edit')).toBeVisible();
  await expect(hub.getByTestId('home-mode-grid').getByRole('button')).toHaveCount(3);
  await expect(hub.getByTestId('home-mode-guide').getByRole('button')).toHaveCount(4);
  await expect(hub.getByRole('button', { name: '使用引导', exact: true })).toBeInViewport({
    ratio: 1,
  });
  await expect(hub.getByRole('button', { name: '口述与隐私', exact: true })).toBeInViewport({
    ratio: 1,
  });
  const modeRows = ['dictation', 'translation', 'command'].map((mode) =>
    hub.getByTestId(`home-mode-${mode}`),
  );
  const modeBoxes = await Promise.all(modeRows.map((row) => row.boundingBox()));
  expect(new Set(modeBoxes.map((box) => box!.x)).size).toBe(1);
  for (const [i, row] of modeRows.entries()) {
    const box = modeBoxes[i]!;
    const button = (await row.getByRole('button').boundingBox())!;
    if (i > 0) expect(box.y).toBeGreaterThanOrEqual(modeBoxes[i - 1]!.y + modeBoxes[i - 1]!.height);
    expect(button.y).toBeGreaterThanOrEqual(box.y);
    expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height);
  }
  await expect(hub.getByTestId('home-speed-gauge')).toHaveCount(0);

  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(hub, scheme);
    await shoot(hub, `hub-home-focused-${scheme}`);
  }

  // Wide windows show all four insights on one line above the shortcut list.
  const wide = await hub
    .getByTestId('home-insights')
    .locator('section')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));

  expect(new Set(wide).size).toBe(1);

  // Minimal window retreat of two rows and two columns.
  await fixVisualViewport(hub, { width: 900, height: 620 });
  await setScheme(hub, 'light');

  await expect(hub.getByTestId('home-insights')).toBeVisible();

  const cards = await hub
    .getByTestId('home-insights')
    .locator('section')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));

  expect(cards[0]).toBe(cards[1]);
  expect(cards[2]).toBe(cards[3]);
  expect(cards[2]).toBeGreaterThan(cards[0]!);
  await expect(hub.getByRole('heading', { name: '口述模式', exact: true })).toBeInViewport();
  await expect(hub.getByRole('heading', { name: '翻译模式', exact: true })).toBeInViewport();
  await expect(hub.getByRole('heading', { name: '指令模式', exact: true })).toBeInViewport();
  await expect(hub.getByTestId('home-intro')).toBeInViewport({ ratio: 1 });
  await expect(hub.getByTestId('home-mode-guide')).toBeInViewport({ ratio: 1 });

  const narrowModeTops = await Promise.all(
    modeRows.map((row) => row.evaluate((node) => node.getBoundingClientRect().top)),
  );

  expect(narrowModeTops[1]).toBeGreaterThan(narrowModeTops[0]!);
  expect(narrowModeTops[2]).toBeGreaterThan(narrowModeTops[1]!);
  for (const row of modeRows) await expect(row.getByRole('button')).toBeInViewport({ ratio: 1 });
  await expect(hub.getByTestId('hub-main')).toHaveJSProperty(
    'scrollWidth',
    await hub.getByTestId('hub-main').evaluate((node) => node.clientWidth),
  );
  await shoot(hub, 'hub-home-focused-narrow-light', { compare: false });
});

test('pressay-rf-2026-09-15-2 词典搜索从图标展开，输入、清空和收起都不让标签和网格跳动', async () => {
  await launch({ signedIn: true, locale: 'en-US' });
  const hub = await windowByUrl('hub');
  await hub.getByRole('button', { name: 'Dictionary', exact: true }).click();
  await hub.getByRole('button', { name: 'Add Entry', exact: true }).click();
  const modal = hub.getByRole('dialog');
  await modal.getByPlaceholder('Add a new word').fill('Pressay');
  await modal.getByRole('button', { name: 'Add Entry', exact: true }).click();
  await expect(modal).toHaveCount(0);
  const toolbar = hub.getByTestId('dictionary-toolbar');
  const tabs = toolbar.getByRole('tablist');
  const grid = hub.getByTestId('dictionary-grid');

  await expect(toolbar.getByRole('tab')).toHaveText(['All', 'Auto-added', 'Manually-added']);
  await expect(toolbar).not.toContainText('terms');
  const search = toolbar.getByTestId('dictionary-search');
  await expect(grid.getByTestId('dictionary-cell')).toHaveCount(1);
  // A single SearchField expands on focus without a separate button or a second tab stop.
  await expect(toolbar.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(hub, scheme);
    for (const width of [1040, 900]) {
      await fixVisualViewport(hub, { width, height: width === 900 ? 620 : 720 });
      await toolbar.getByRole('tab').first().focus();
      await expect(search).toHaveCSS('width', '36px');
      const before = await Promise.all([
        toolbar.boundingBox(),
        tabs.boundingBox(),
        grid.boundingBox(),
      ]);
      const input = toolbar.getByRole('searchbox', { name: 'Search', exact: true });
      await expect(input).toHaveAttribute('placeholder', 'Search');
      await expect(input).toBeInViewport({ ratio: 1 });
      await input.click();
      await expect(search).toHaveCSS('width', '226px');
      await input.fill('press');
      await expect(grid.getByTestId('dictionary-cell')).toHaveCount(1);
      // Esc only clears the query (default for HeroUI SearchField). The box remains in place, and the focus remains on the box.
      await hub.keyboard.press('Escape');
      await expect(input).toHaveValue('');
      await expect(input).toBeFocused();
      await expect(search).toHaveCSS('width', '226px');
      expect(
        await Promise.all([toolbar.boundingBox(), tabs.boundingBox(), grid.boundingBox()]),
      ).toEqual(before);
      await toolbar.getByRole('tab').first().focus();
      await expect(search).toHaveCSS('width', '36px');
      expect(
        await Promise.all([toolbar.boundingBox(), tabs.boundingBox(), grid.boundingBox()]),
      ).toEqual(before);
    }
  }
});

test('繁体中文词典输入提示跟随语言，且不会改写输入值', async () => {
  await launch({ signedIn: true, locale: 'zh-TW' });
  const hub = await windowByUrl('hub');
  // The navigation item is button, and the page header is heading. Using the role to select will avoid conflicts with the same-named page header.
  // For Chinese-language tags, they become a “dictionary” only after the i18n process is completed. Playwright’s automatic processing already covers this step.
  await hub.getByRole('button', { name: '詞典' }).click();
  // The add-in input box is placed after "New Words" in the upper right corner (rearranged according to competitors' layouts: b290c1ba8). If not clicked, it simply does not appear in the DOM.
  await hub.getByRole('button', { name: '新增詞條', exact: true }).click();

  const input = hub.getByPlaceholder('新增詞彙');

  await expect(input).toBeVisible();

  await input.fill('DeepFlywheel');

  await expect(input).toHaveValue('DeepFlywheel');
});

const audioLabels = {
  'zh-CN': {
    cues: '交互提示音',
    mute: '录音时静音系统声音',
    hint: '录音期间暂时关闭系统输出，结束后自动恢复。',
  },
  'zh-TW': {
    cues: '互動提示音',
    mute: '錄音時將系統設為靜音',
    hint: '錄音期間暫時關閉系統音訊輸出，結束後自動恢復。',
  },
  'en-US': {
    cues: 'Sound cues',
    mute: 'Mute system audio while recording',
    hint: 'Pressay mutes system audio during recording and restores it automatically when you stop.',
  },
};

function audioSection(hub: Page, locale: TestLocale): Locator {
  return hub
    .getByTestId('settings-content-scroll')
    .locator('section')
    .filter({ has: hub.getByText(audioLabels[locale].cues, { exact: true }) });
}

async function verifyAudioSettings(hub: Page, locale: TestLocale): Promise<void> {
  const audio = audioSection(hub, locale);
  const { cues, mute, hint } = audioLabels[locale];
  const sounds = audio.getByRole('switch', { name: cues, exact: true });
  const autoMute = audio.getByRole('switch', { name: mute, exact: true });
  await expect(audio.getByText(mute, { exact: true })).toBeVisible();
  await expect(audio.getByText(hint, { exact: true })).toBeVisible();
  await expect(autoMute).toHaveAccessibleDescription(hint);
  await expect(sounds).toBeChecked();
  await expect(autoMute).toBeChecked();

  for (const [control, other] of [
    [autoMute, sounds],
    [sounds, autoMute],
  ] as const) {
    await control.press('Space');
    await expect(control).not.toBeChecked();
    await expect(other).toBeChecked();
    await control.press('Space');
    await expect(control).toBeChecked();
  }
}

for (const { locale, title } of [
  { locale: 'zh-CN', title: '实时语音识别' },
  { locale: 'zh-TW', title: '即時語音辨識' },
  { locale: 'en-US', title: 'Live speech recognition' },
] as const) {
  test(`${locale} 音频开关的名称和说明跟随语言，两个开关独立生效，语音识别服务布局稳定`, async () => {
    await launch({ signedIn: true, locale });
    const hub = await windowByUrl('hub');
    await fixVisualViewport(hub, { width: 1040, height: 720 });
    await openSettings(hub, locale);
    await verifyAudioSettings(hub, locale);
    for (const viewport of [
      { width: 1040, height: 720 },
      { width: 900, height: 620 },
    ]) {
      await fixVisualViewport(hub, viewport);
      for (const scheme of ['light', 'dark'] as const) {
        await setScheme(hub, scheme);
        await verifySettingsLayout(hub, title);
      }
    }
    await shoot(hub, `hub-settings-provider-${locale}`, { compare: false });
  });
}

test('Hub 三页、设置弹窗与胶囊浅深两色', async () => {
  test.setTimeout(120_000);
  await launch({ signedIn: true });
  const hub = await windowByUrl('hub');
  await fixVisualViewport(hub, { width: 1040, height: 720 });
  await hub.waitForSelector('text=首页', { timeout: 15_000 });

  await expect(hub.getByTestId('runtime-profile-badge')).toHaveText('E2E');

  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(hub, scheme);

    await hub.getByText('首页', { exact: true }).click();
    await hub.waitForTimeout(250);
    await shoot(hub, `hub-home-${scheme}`, { compare: false });

    await hub.getByText('历史记录', { exact: true }).click();
    await hub.waitForTimeout(250);
    await shoot(hub, `hub-history-${scheme}`);

    await hub.getByText('词典', { exact: true }).click();
    await hub.waitForTimeout(250);
    await expect(hub.getByRole('button', { name: '添加词条', exact: true })).toBeVisible();
    await shoot(hub, `hub-dictionary-${scheme}`, { compare: false });

    await openSettings(hub, 'zh-CN');
    await hub.waitForTimeout(350);
    const audio = audioSection(hub, 'zh-CN');
    const { mute } = audioLabels['zh-CN'];
    const autoMute = audio.getByRole('switch', { name: mute, exact: true });
    const autoMuteControl = audio
      .locator('[data-slot="switch"]')
      // `has` searches inside each matched switch root, so a locator chained from `audio` can never match.
      .filter({ has: hub.getByRole('switch', { name: mute, exact: true }) })
      .locator('[data-slot="switch-control"]');
    await expect(autoMute).toBeChecked();
    await autoMuteControl.click();
    await expect(autoMute).not.toBeChecked();
    await autoMuteControl.click();
    await expect(autoMute).toBeChecked();
    await hub.mouse.move(1, 1);
    await audio.scrollIntoViewIfNeeded();
    await shoot(hub, `settings-audio-${scheme}`, { target: audio });
    const provider = await verifySettingsLayout(hub, '实时语音识别');
    await shoot(hub, `settings-provider-control-${scheme}`, { target: provider });
    await hub.keyboard.press('Escape');
    await hub.waitForTimeout(200);
  }

  // The capsule appears only during the run: The appearance returns to the recording state injected through the diagnostic channel.
  // The production main process never sends this event.
  const capsule = await windowByUrl('capsule');
  // The waveform is driven by requestAnimationFrame, and the CSS animation in the screenshot freezes and does not cover it.
  // After fixing the input clock, start the recording mode. Capture the same frame for both themes to still verify the real-time waveform rendering.
  await capsule.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await capsule.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  await app.evaluate(({ BrowserWindow }) => {
    const target = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes('capsule.html'),
    );
    target?.webContents.send('capsule:diagnostic-state-requested', {
      runState: {
        phase: 'sustained',
        mode: 'dictation',
        confirmed: true,
        runId: 'appearance-run',
        failureKind: null,
      },
      capturing: true,
      level: 0.6,
      elapsedMs: 12_000,
    });
  });
  await capsule.waitForSelector('[data-testid="capsule-transcribe-control"]', { timeout: 10_000 });

  await expect(capsule.getByTestId('capsule-transcribe-control')).toHaveAttribute(
    'data-presentation',
    'recording',
  );
  await expect(capsule.getByTestId('capsule-waveform').locator('span').first()).toHaveCSS(
    'opacity',
    '1',
  );
  await capsule.clock.runFor(16);
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(capsule, scheme);
    await shoot(capsule, `capsule-${scheme}`);
  }
});

// The first setup is a separate example, and re-recording its visual baseline does not require rewriting the snapshots of the Hub and the capsule.
for (const locale of ['zh-CN', 'en-US', 'zh-TW'] as const) {
  test(`pressay-rf-2026-09-15-3 ${locale} 固定练习页首操作，同一坐标连续跳过六例`, async () => {
    test.setTimeout(90_000);
    await launch({ signedIn: true, locale });
    const hub = await windowByUrl('hub');
    for (const viewport of [
      { width: 1040, height: 720 },
      { width: 940, height: 660 },
    ]) {
      await hub.evaluate(() => window.pressay.settings.update({ device: { onboardingStep: 0 } }));
      await hub.evaluate(() => window.pressay.windows.openOnboarding());
      const onboarding = await windowByUrl('onboarding');
      await fixVisualViewport(onboarding, viewport);
      await onboarding.emulateMedia({ reducedMotion: 'reduce' });
      await verifyOnboardingFooter(onboarding, (mode) => pressVoiceShortcut(onboarding, mode));
      // The industry questionnaire is the last page: The active action at the bottom "start speaking" completes the guidance.
      await onboarding
        .locator('[data-onboarding-step="survey-industry"] .onboarding-footer .button--primary')
        .click();
      await expect
        .poll(() => app.windows().some((page) => page.url().includes('onboarding.html')))
        .toBe(false);
    }
  });
}

test('pressay-rf-2026-09-15-3 首次设置六个工作场景、选择与指令分步提示，浅深两色和窄窗口', async () => {
  test.setTimeout(90_000);
  await launch({ signedIn: true });
  const hub = await windowByUrl('hub');
  // Guide window.
  await hub.evaluate(() => window.pressay.windows.openOnboarding());
  const onboarding = await windowByUrl('onboarding');
  await fixVisualViewport(onboarding, { width: 1040, height: 720 });

  await expect(onboarding.getByTestId('runtime-profile-badge')).toHaveText('E2E');
  await expect(onboarding.getByTestId('provider-continue')).toBeEnabled();
  await expect(
    onboarding.getByRole('link', { name: 'Soniox · 隐私政策', exact: true }),
  ).toBeVisible();
  const flow = onboarding.getByRole('button', { name: '查看数据流向' });
  await expect(onboarding.getByText('口述音频不经过 Pressay 服务器')).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(onboarding, scheme);
    await shoot(onboarding, `onboarding-provider-${scheme}`);
  }
  await flow.click();
  const details = onboarding.getByRole('dialog', { name: '口述数据流向' });
  await expect(details.getByText(/ElevenLabs/u)).toBeVisible();
  await onboarding.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(flow).toBeFocused();
  await onboarding.getByTestId('provider-continue').click();
  await expect(onboarding.getByTestId('permissions-continue')).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(onboarding, scheme);
    await shoot(onboarding, `onboarding-${scheme}`);
  }

  // Second half of the process: The actual runtime results are covered by another full-link E2E test; the appearance returns to a fixed final state.
  // Establish a stable automatic visual criterion for both success and conclusion pages in two different colors.
  await onboarding.getByRole('button', { name: '继续', exact: true }).click();
  await onboarding.getByRole('button', { name: '是的，继续', exact: true }).click();
  await onboarding.getByRole('button', { name: '确认并继续', exact: true }).click();

  await expect(onboarding.getByTestId('onboarding-dictation-intro')).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(onboarding, scheme);
    await shoot(onboarding, `onboarding-dictation-intro-${scheme}`);
  }
  await onboarding.getByRole('button', { name: '继续', exact: true }).click();

  await expect(onboarding.getByRole('button', { name: '是的，继续', exact: true })).toBeDisabled();
  await pressVoiceShortcut(onboarding);
  await onboarding.getByRole('button', { name: '是的，继续', exact: true }).click();
  for (const example of onboardingExamples) {
    if (example.id === 'translate' || example.id === 'rewrite') {
      await enterExtensionTeaching(
        onboarding,
        example.id === 'translate' ? 'translation' : 'command',
        (mode) => pressVoiceShortcut(onboarding, mode),
        async (step) => {
          for (const scheme of ['light', 'dark'] as const) {
            await setScheme(onboarding, scheme);
            await shoot(onboarding, `onboarding-${step}-${scheme}`);
          }
        },
      );
    }
    await expect(
      onboarding.getByRole('heading', { name: example.title, exact: true }),
    ).toBeVisible();
    const field = onboarding.getByTestId('onboarding-practice-field');
    await expect(field).toHaveValue(example.original);
    await expect(onboarding.getByTestId('onboarding-practice-host')).toContainText(example.app);
    const icon = onboarding.getByTestId('practice-app-icon');
    await expect(icon).toHaveAttribute('src', `./app-icons/${example.icon}.webp`);
    await expect
      .poll(() => icon.evaluate((node) => (node as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    for (const scheme of ['light', 'dark'] as const) {
      await setScheme(onboarding, scheme);
      await shoot(onboarding, `onboarding-${example.id.replaceAll('_', '-')}-${scheme}`, {
        compare: ['fillers', 'translate', 'create'].includes(example.id),
      });
    }
    if (example.mode === 'command' && example.original) {
      await expect(
        onboarding
          .getByTestId('onboarding-practice-guide')
          .getByText(example.spoken, { exact: true }),
      ).toHaveCount(0);
      const fieldBounds = await field.boundingBox();
      const headerBounds = await onboarding.getByTestId('practice-app-header').boundingBox();
      await field.selectText();
      await expect(onboarding.getByTestId('practice-selection')).toHaveCount(0);
      await expect(
        onboarding
          .getByTestId('onboarding-practice-guide')
          .getByText(example.spoken, { exact: true }),
      ).toBeVisible();
      expect(await field.boundingBox()).toEqual(fieldBounds);
      expect(await onboarding.getByTestId('practice-app-header').boundingBox()).toEqual(
        headerBounds,
      );
      expect(
        await field.evaluate((node) => {
          const input = node as HTMLTextAreaElement;
          return input.value.slice(input.selectionStart, input.selectionEnd);
        }),
      ).toBe(example.original);
      if (example.id === 'rewrite') {
        await test.step('机器截图去掉选中字形，保留文本、字体度量、布局与选区背景', async () => {
          const readState = () =>
            field.evaluate((node) => {
              const input = node as HTMLTextAreaElement;
              const style = getComputedStyle(input);
              return {
                value: input.value,
                selection: [input.selectionStart, input.selectionEnd],
                bounds: input.getBoundingClientRect().toJSON(),
                font: style.font,
                letterSpacing: style.letterSpacing,
                selectionBackground: getComputedStyle(input, '::selection').backgroundColor,
              };
            });
          const before = await readState();
          const mask = await onboarding.addStyleTag({ path: visualSnapshotStylePath });
          try {
            expect(
              await field.evaluate((node) => ({
                fill: getComputedStyle(node).webkitTextFillColor,
                selectionColor: getComputedStyle(node, '::selection').color,
                selectionFill: getComputedStyle(node, '::selection').webkitTextFillColor,
              })),
            ).toEqual({
              fill: 'rgba(0, 0, 0, 0)',
              selectionColor: 'rgba(0, 0, 0, 0)',
              selectionFill: 'rgba(0, 0, 0, 0)',
            });
            expect(await readState()).toEqual(before);
          } finally {
            await mask.evaluate((node) => (node as HTMLStyleElement).remove());
          }
        });
      }
      for (const scheme of ['light', 'dark'] as const) {
        await setScheme(onboarding, scheme);
        await shoot(
          onboarding,
          `onboarding-${example.id.replaceAll('_', '-')}-selected-${scheme}`,
          {
            compare: example.id !== 'rewrite',
          },
        );
      }
      if (example.id === 'rewrite') {
        await fixVisualViewport(onboarding, { width: 900, height: 620 });
        await onboarding.emulateMedia({ reducedMotion: 'reduce' });
        await expect(onboarding.getByTestId('onboarding-back')).toBeInViewport({ ratio: 1 });
        await expect(onboarding.getByTestId('onboarding-skip-practice')).toBeInViewport({
          ratio: 1,
        });
        await expect(field).toBeInViewport({ ratio: 1 });
        const action = (await onboarding.getByTestId('onboarding-skip-practice').boundingBox())!;
        const host = (await onboarding.getByTestId('onboarding-practice-host').boundingBox())!;
        expect(action.y + action.height).toBeLessThanOrEqual(host.y);
        expect(
          await onboarding.locator('main').evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
        await shoot(onboarding, 'onboarding-command-narrow-reduced-motion', { compare: false });
        await fixVisualViewport(onboarding, { width: 1040, height: 720 });
      }
    }
    const skip = onboarding.getByTestId('onboarding-skip-practice');
    await expect(skip).toBeVisible();
    const actionBounds = await skip.boundingBox();
    await app.evaluate(
      ({ BrowserWindow }, result) => {
        const target = BrowserWindow.getAllWindows().find((candidate) =>
          candidate.webContents.getURL().includes('onboarding.html'),
        );
        target?.webContents.send('onboarding:practice-result', result);
      },
      {
        practiceId: await onboarding.locator('[data-practice-id]').getAttribute('data-practice-id'),
        inputMode: example.mode,
        mode: example.mode === 'translation' ? 'dictation' : example.mode,
        delivery:
          example.mode === 'command'
            ? example.id === 'rewrite'
              ? 'replace'
              : 'insert'
            : undefined,
        destination: example.readOnly ? 'notice' : 'field',
        runId: `appearance-${example.id}`,
        selection: example.original || null,
        transcript: example.spoken,
        refinedText: example.result,
        detectedLanguage: 'zh',
        durationMs: 2_400,
      },
    );
    await expect(field).toHaveValue(example.readOnly ? example.original : example.result);
    const next = onboarding.getByTestId('onboarding-continue-practice');
    await expect(next).toBeEnabled();
    await expect(skip).toHaveCount(0);
    expect(await next.boundingBox()).toEqual(actionBounds);
    if (example.id === 'fillers') {
      for (const scheme of ['light', 'dark'] as const) {
        await setScheme(onboarding, scheme);
        await shoot(onboarding, `onboarding-dictation-result-${scheme}`);
      }
    }
    await onboarding.getByRole('button', { name: '继续', exact: true }).click();
  }
  // After six examples, proceed to the questionnaire. The options are randomly sorted each time the guidance window is opened, without leaving pixel-based baselines. The layout is determined by the slots in the onboarding-footer.
  await expect(onboarding.locator('[data-onboarding-step="survey-source"]')).toBeVisible();
});
