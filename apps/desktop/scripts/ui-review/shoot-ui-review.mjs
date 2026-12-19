import { ensurePlaywrightBrowsers } from '../../../../scripts/development/cache/playwright-cache.mjs';
ensurePlaywrightBrowsers(import.meta.url, ['chromium']);
/** Visual inspection and example screenshots of the actual renderer; does not replace Electron, recording, or native access to the door lock. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { chromium, expect } from '@playwright/test';
import { installBridge, previewDefaults, webAssetsOrigin } from './shoot-web-assets.mjs';
import { ONBOARDING_STEP_KEYS } from '../../src/shared/onboarding-flow.ts';
import { onboardingExamples } from '../../e2e/onboarding-examples.ts';

if (process.argv.includes('--shortcuts-only')) {
  await import('./shoot-shortcut-review.mjs');
  process.exit(0);
}

const { verifyCompletionAlignment } = await import('../../e2e/onboarding-footer.ts');
const onboardingOnly = process.argv.includes('--onboarding-only');
const homeOnly = process.argv.includes('--home-only');
const outputArgument = process.argv
  .find((argument) => argument.startsWith('--output='))
  ?.slice('--output='.length);
const output = outputArgument
  ? path.resolve(outputArgument)
  : path.join(
      desktopArtifacts,
      `ui-review-${new Date().toISOString().slice(0, 10)}`,
      ...(onboardingOnly ? ['onboarding'] : []),
    );
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const images = [];
const errors = [];
const labels = {
  'zh-CN': {
    history: '历史记录',
    dictionary: '词典',
    settings: '设置',
    details: '详情',
    all: '全部',
    command: '指令',
    add: '添加词条',
    menu: '账户菜单',
  },
  'zh-TW': {
    history: '歷史記錄',
    dictionary: '詞典',
    settings: '設定',
    details: '詳情',
    all: '全部',
    command: '指令',
    add: '新增詞條',
    menu: '帳戶選單',
  },
  'en-US': {
    history: 'History',
    dictionary: 'Dictionary',
    settings: 'Settings',
    details: 'Details',
    all: 'All',
    command: 'Command',
    add: 'Add Entry',
    menu: 'Account menu',
  },
};
// Fixed receipts are injected into visual inspection only; these texts will not enter the product practice pipeline.
const previewResults = {
  'en-US': {
    fillers: 'Let’s move our morning meeting to nine thirty.',
    correction: 'Hi Sara,\n\nMy new phone number is 415-555-0132.\n\nThanks,\nJack',
    structure: '1. Book airport parking\n2. Check in online\n3. Pack a carry-on for two nights',
    translate: '这是产品信息，价格是 9 美元，尺寸是 30，我们提供免费退货。',
    rewrite:
      '💡 Keep your ideas moving.\n\nI speak. Pressay turns my thoughts into messages, emails, and docs. ✨\n\nLess typing. More creating. 🎙️\n\n#Pressay #VoiceInput #Productivity',
  },
  'zh-TW': {
    fillers: '我們晨會改到九點半吧。',
    correction: '你好曉明：\n\n我換手機號碼了，新號碼是 0912345678。\n\n謝謝！\nJack',
    structure: '1. 預訂機場停車位\n2. 線上報到\n3. 收拾登機箱，準備兩晚的行李',
    translate:
      'Here is the product information: the price is $9, the size is 30, and we offer free returns.',
    rewrite:
      '💡 好想法，別讓打字打斷。\n\n開口說，Pressay 幫我把想法整理成訊息、郵件和文件。✨\n\n少一點敲字，多一點表達。🎙️\n\n#Pressay #語音輸入 #高效工作',
  },
};
async function shoot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
  images.push(name);
}
async function verifyModeLayout(page) {
  // Measure the three shortcut rows independently of the surrounding guide.
  const rows = ['dictation', 'translation', 'command'].map((mode) =>
    page.getByTestId(`home-mode-${mode}`),
  );
  const bounds = await Promise.all(rows.map((row) => row.boundingBox()));
  assert.ok(bounds.every(Boolean));
  assert.equal(new Set(bounds.map((box) => box.x)).size, 1, 'Mode rows must align on the left');
  assert.ok(
    bounds.every((box, index) => !index || box.y >= bounds[index - 1].y + bounds[index - 1].height),
    'Mode rows must stack without overlapping',
  );
  assert.ok(
    Math.max(...bounds.map((box) => box.width)) - Math.min(...bounds.map((box) => box.width)) <= 1,
  );
  const ends = await Promise.all(
    rows.map((row) =>
      row.getByRole('button').evaluate((node) => node.getBoundingClientRect().right),
    ),
  );
  assert.equal(new Set(ends).size, 1, 'Shortcut buttons must align on the right');
  await expect(page.getByTestId('home-mode-grid').getByRole('button')).toHaveCount(3);
  await expect(page.getByTestId('home-mode-guide').getByRole('button')).toHaveCount(4);
  for (const row of rows) {
    const description = row.locator('p');
    const layout = await description.evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight),
    }));
    if (page.viewportSize().width >= 1040) {
      assert.ok(
        layout.height > 0 && layout.height <= 2 * layout.lineHeight,
        'Mode descriptions must fit on one or two lines at regular widths',
      );
    }
    await expect(row.getByRole('button')).toBeInViewport({ ratio: 1 });
    assert.ok(
      await row.getByRole('button').evaluate((node) => node.scrollWidth <= node.clientWidth),
      'Shortcut button must contain all keys',
    );
    assert.ok(
      await row.evaluate((node) => node.scrollWidth <= node.clientWidth),
      'Mode content must not overflow',
    );
  }
  assert.ok(
    await page.getByTestId('hub-main').evaluate((node) => node.scrollWidth <= node.clientWidth),
    'No horizontal page overflow',
  );
}
async function openPage(locale, scheme, entry, onboardingStep, overrides = {}) {
  const page = await browser.newPage({
    viewport: { width: 1040, height: 720 },
    colorScheme: scheme,
    reducedMotion: 'reduce',
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript(installBridge, {
    ...previewDefaults,
    locale,
    onboardingStep,
    surveyEnabled: true,
    ...overrides,
    preferences: {
      ...previewDefaults.preferences,
      ...(onboardingStep >= ONBOARDING_STEP_KEYS.indexOf('practice-translate')
        ? { translationLanguages: [locale === 'en-US' ? 'zh-CN' : 'en-US'] }
        : {}),
    },
  });
  await page.addInitScript(() => {
    const listeners = new Set();
    window.pressay.voice.onStateChanged = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    window.__pressayPreviewRun = (state) => listeners.forEach((listener) => listener(state));
  });
  if (overrides.microphoneFailure)
    await page.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.__pressayRestoreMicrophone = () => {
        navigator.mediaDevices.getUserMedia = original;
      };
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('Preview microphone failure', 'NotAllowedError');
      };
    });
  await page.goto(`${webAssetsOrigin}/${entry}.html`, { waitUntil: 'networkidle' });
  return page;
}
try {
  for (const locale of ['zh-CN', 'en-US', 'zh-TW']) {
    const l = labels[locale];
    for (const scheme of ['light', 'dark']) {
      const prefix = `${locale}-${scheme}`;
      if (!onboardingOnly) {
        const page = await openPage(locale, scheme, 'hub');
        await expect(page.getByTestId('home-mode-guide')).toBeVisible();
        await expect(page.getByTestId('home-intro').getByRole('heading', { level: 1 })).toHaveText(
          {
            'zh-CN': '按下说话，不必打字',
            'en-US': 'Press, say, don’t type',
            'zh-TW': '按下說話，不必打字',
          }[locale],
        );
        await expect(page.getByTestId('home-intro').locator('p')).toHaveCount(0);
        for (const width of [1200, 1040, 900]) {
          await page.setViewportSize({ width, height: width === 900 ? 620 : 720 });
          await expect(page.getByTestId('home-insights').locator('section')).toHaveCount(4);
          const tops = await page
            .getByTestId('home-insights')
            .locator('section')
            .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
          assert.equal(
            tops[0],
            tops[1],
            `${prefix}: words and time saved must share the first row at ${width}px`,
          );
          assert.equal(
            tops[2],
            tops[3],
            `${prefix}: speed and total time must share the second row at ${width}px`,
          );
          if (width >= 1040)
            assert.equal(tops[2], tops[0], `${prefix}: statistics must use one row at ${width}px`);
          else
            assert.ok(tops[2] > tops[0], `${prefix}: statistics must use two rows at ${width}px`);
          const titleLayout = await page
            .getByTestId('home-intro')
            .locator('h1')
            .evaluate((node) => {
              const style = getComputedStyle(node);
              return {
                fontSize: style.fontSize,
                fontWeight: style.fontWeight,
                height: node.getBoundingClientRect().height,
                lineHeight: Number.parseFloat(style.lineHeight),
                width: node.clientWidth,
                scrollWidth: node.scrollWidth,
              };
            });
          const homeWidth = await page.locator('.home-page').evaluate((node) => node.clientWidth);
          const expectedSize = Math.min(41, Math.max(32, homeWidth * 0.048));
          assert.ok(
            Math.abs(parseFloat(titleLayout.fontSize) - expectedSize) < 0.1,
            'The title should scale within its container',
          );
          assert.equal(titleLayout.fontWeight, '600');
          assert.ok(
            Math.abs(titleLayout.height - titleLayout.lineHeight) < 0.02,
            `${prefix}: title must fit on one line at ${width}px`,
          );
          assert.ok(
            titleLayout.scrollWidth <= titleLayout.width,
            `${prefix}: title must not overflow`,
          );
          await expect(page.getByTestId('home-intro')).toBeInViewport({ ratio: 1 });
          await expect(page.getByTestId('home-insights')).toBeInViewport({ ratio: 1 });
          await expect(page.getByTestId('home-mode-guide')).toBeInViewport({ ratio: 1 });
          await verifyModeLayout(page);
          await shoot(page, `${prefix}-home-${width}`);
        }
        // Verify three rows and long custom shortcuts at adjacent viewport widths.
        for (const width of [1047, 1048]) {
          await page.setViewportSize({ width, height: 720 });
          await verifyModeLayout(page);
        }
        const longKeys = await openPage(locale, scheme, 'hub', undefined, {
          device: {
            ...previewDefaults.device,
            voiceShortcut: ['LeftControl', 'LeftOption', 'LeftShift', 'F19'],
            translationShortcut: ['RightControl', 'RightOption', 'RightShift', 'F18'],
            commandShortcut: ['LeftControl', 'RightOption', 'RightShift', 'Space'],
          },
        });
        await expect(longKeys.getByTestId('home-shortcut-edit')).toContainText('F19');
        for (const width of [1200, 1048, 1047, 900]) {
          await longKeys.setViewportSize({ width, height: width === 900 ? 620 : 720 });
          await verifyModeLayout(longKeys);
          await shoot(longKeys, `${prefix}-home-long-shortcuts-${width}`);
        }
        await longKeys.close();
        if (homeOnly) {
          await page.close();
          continue;
        }
        await page.setViewportSize({ width: 1040, height: 720 });
        await page.getByRole('button', { name: l.history, exact: true }).click();
        await expect(page.getByRole('tab', { name: l.all, exact: true })).toHaveAttribute(
          'aria-selected',
          'true',
        );
        await shoot(page, `${prefix}-history`);
        await page.getByRole('tab', { name: l.command, exact: true }).click();
        await expect(page.getByTestId('history-row')).toHaveCount(2);
        // Closing command details must restore focus to the inline action.
        const commandRow = page.getByTestId('history-row').first();
        await commandRow.hover();
        const detail = commandRow.getByRole('button', { name: l.details, exact: true });
        await detail.click();
        await expect(page.getByRole('dialog')).toContainText('翻译成英文。');
        await expect(page.getByRole('dialog')).toContainText('Thanks for the draft.');
        await shoot(page, `${prefix}-command-details`);
        await page.keyboard.press('Escape');
        await expect(detail).toBeFocused();
        await page.getByRole('button', { name: l.dictionary, exact: true }).click();
        await shoot(page, `${prefix}-dictionary`);
        await page.getByRole('button', { name: l.add, exact: true }).click();
        await shoot(page, `${prefix}-dictionary-add`);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: l.menu, exact: true }).click();
        await page.getByRole('menuitem', { name: l.settings, exact: true }).click();
        await expect(page.getByTestId('settings-dialog')).toBeVisible();
        await shoot(page, `${prefix}-settings`);
        await page.close();
      }
      for (const [index, key] of ONBOARDING_STEP_KEYS.entries()) {
        if (key.startsWith('practice-')) continue;
        const page = await openPage(locale, scheme, 'onboarding', index);
        await expect(page.locator(`[data-onboarding-step="${key}"]`)).toBeVisible();
        if (key === 'provider') {
          await expect(page.getByRole('radio')).toHaveCount(2);
          await page.locator('[data-slot="radio-content"]').last().click();
          await expect(page.getByRole('radio').last()).toBeChecked();
          await expect(page.getByTestId('provider-continue')).toBeEnabled();
        }
        if (key === 'microphone')
          await expect(page.locator('.onboarding-footer .button--primary')).toBeEnabled();
        await shoot(page, `${prefix}-${key}`);
        if (key === 'microphone') {
          const failure = await openPage(locale, scheme, 'onboarding', index, {
            microphoneFailure: true,
          });
          await expect(failure.getByRole('alert')).toBeVisible();
          await shoot(failure, `${prefix}-microphone-error`);
          await failure.evaluate(() => window.__pressayRestoreMicrophone());
          await failure.locator('.onboarding-footer .button--primary').click();
          await expect(failure.getByRole('alert')).toHaveCount(0);
          await expect(failure.locator('.onboarding-footer .button--primary')).toBeEnabled();
          await shoot(failure, `${prefix}-microphone-recovered`);
          await failure.close();
        }
        await page.close();
      }
      for (const example of onboardingExamples) {
        // Ensure the practice location takes the shared step key to avoid misalignment of numerical indices after adding or removing pages.
        const practice = await openPage(
          locale,
          scheme,
          'onboarding',
          ONBOARDING_STEP_KEYS.indexOf(`practice-${example.id}`),
        );
        await expect(
          practice.locator(`[data-onboarding-step="practice-${example.id}"]`),
        ).toBeVisible();
        const field = practice.getByTestId('onboarding-practice-field');
        await expect(practice.getByTestId('onboarding-practice-host')).toContainText(example.app);
        const icon = practice.getByTestId('practice-app-icon');
        await expect(icon).toHaveAttribute('src', `./app-icons/${example.icon}.webp`);
        await expect.poll(() => icon.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
        await shoot(practice, `${prefix}-onboarding-${example.id}`);
        if (example.mode === 'command' && example.original) {
          await expect(practice.getByTestId('practice-selection')).toHaveCount(0);
          const fieldBounds = await field.boundingBox();
          const headerBounds = await practice.getByTestId('practice-app-header').boundingBox();
          await field.selectText();
          await expect(practice.getByTestId('practice-selection')).toHaveCount(0);
          await expect(
            practice.getByTestId('onboarding-practice-guide').locator('blockquote'),
          ).toBeVisible();
          assert.deepEqual(
            await field.boundingBox(),
            fieldBounds,
            `${prefix}: selecting text must not move the field`,
          );
          assert.deepEqual(
            await practice.getByTestId('practice-app-header').boundingBox(),
            headerBounds,
            `${prefix}: selecting text must not move the app header`,
          );
          assert.equal(
            await field.evaluate((node) =>
              node.value.slice(node.selectionStart, node.selectionEnd),
            ),
            await field.inputValue(),
          );
          await shoot(practice, `${prefix}-onboarding-${example.id}-selected`);
        }
        if (example.id === 'rewrite') {
          await practice.setViewportSize({ width: 900, height: 620 });
          await shoot(practice, `${prefix}-onboarding-command-narrow`);
          await practice.setViewportSize({ width: 1040, height: 720 });
        }
        await practice.evaluate(() => window.__pressayPreviewHint());
        await expect(practice.getByTestId('onboarding-practice-hint')).toBeVisible();
        await expect(practice.locator('.onboarding-footer .button--primary')).toBeDisabled();
        await shoot(practice, `${prefix}-onboarding-${example.id}-long-press-hint`);
        const original = await field.inputValue();
        const guide = practice.getByTestId('onboarding-practice-guide');
        const guideText = await guide.innerText();
        const guideBounds = await guide.boundingBox();
        const fieldBounds = await field.boundingBox();
        const assertStableGuide = async () => {
          await expect(guide).toHaveText(guideText, { useInnerText: true });
          assert.deepEqual(
            await guide.boundingBox(),
            guideBounds,
            `${prefix}-${example.id}: guidance must not move during a run`,
          );
          assert.deepEqual(
            await field.boundingBox(),
            fieldBounds,
            `${prefix}-${example.id}: the result field must not move during a run`,
          );
        };
        for (const phase of ['preparing', 'sustained', 'refining']) {
          await practice.evaluate((state) => window.__pressayPreviewRun(state), {
            phase,
            mode: example.mode,
            confirmed: phase !== 'preparing',
            runId: 'ui-review',
            failureKind: null,
          });
          await expect(practice.getByTestId('onboarding-practice-pill')).toHaveCount(0);
          await assertStableGuide();
          if (phase !== 'preparing')
            await expect(practice.getByTestId('onboarding-practice-hint')).toHaveCount(0);
          if (phase !== 'preparing' && ['fillers', 'rewrite'].includes(example.id)) {
            await shoot(practice, `${prefix}-onboarding-${example.id}-${phase}`);
          }
        }
        const refinedText = previewResults[locale]?.[example.id] ?? example.result;
        await practice.evaluate((result) => window.__pressayPreviewResult(result), {
          inputMode: example.mode,
          runId: 'ui-review',
          delivery:
            example.mode === 'command'
              ? example.id === 'rewrite'
                ? 'replace'
                : 'insert'
              : undefined,
          destination: example.readOnly ? 'notice' : 'field',
          mode: example.mode === 'translation' ? 'dictation' : example.mode,
          selection: example.mode === 'command' ? original : null,
          transcript: 'A different, freely spoken request.',
          refinedText,
          durationMs: 4200,
          detectedLanguage: locale === 'en-US' ? 'en' : 'zh',
        });
        await expect(field).toHaveValue(example.readOnly ? original : refinedText);
        await expect(practice.locator('.onboarding-footer .button--primary')).toBeEnabled();
        await field.evaluate((node) => {
          node.setSelectionRange(0, 0);
          document.dispatchEvent(new Event('selectionchange'));
        });
        for (const phase of ['succeeded', 'idle']) {
          await practice.evaluate((state) => window.__pressayPreviewRun(state), {
            phase,
            mode: example.mode,
            confirmed: true,
            runId: phase === 'idle' ? null : 'ui-review',
            failureKind: null,
          });
          await expect(practice.getByTestId('onboarding-practice-pill')).toHaveCount(0);
          await assertStableGuide();
        }
        assert.ok(
          await field.evaluate((node) => node.getBoundingClientRect().height >= 80),
          `${prefix}: result must remain readable`,
        );
        await shoot(practice, `${prefix}-onboarding-${example.id}-result`);
        if (example.id === 'rewrite') {
          await practice.setViewportSize({ width: 900, height: 620 });
          await expect(practice.getByTestId('onboarding-practice-host')).toBeInViewport({
            ratio: 1,
          });
          await shoot(practice, `${prefix}-onboarding-command-result-narrow`);
        }
        await practice.close();
      }
      const login = await openPage(locale, scheme, 'login', undefined, { signedIn: false });
      await shoot(login, `${prefix}-login`);
      await login.close();
      const update = await openPage(locale, scheme, 'hub', undefined, {
        lastSeenProductUpdateRevision: null,
      });
      await expect(update.getByRole('dialog')).toBeVisible();
      await shoot(update, `${prefix}-upgrade-three-modes`);
      await update.close();
      for (const width of [1040, 900]) {
        const done = await openPage(
          locale,
          scheme,
          'onboarding',
          ONBOARDING_STEP_KEYS.indexOf('survey-source'),
        );
        await done.setViewportSize({ width, height: width === 900 ? 620 : 720 });
        await verifyCompletionAlignment(done);
        await shoot(done, `${prefix}-onboarding-done-${width}`);
        await done.close();
      }
      console.log(`已检查 ${prefix}`);
    }
  }
  assert.deepEqual(errors, [], 'Renderer errors must be resolved before screenshots are accepted');
  const scope = homeOnly
    ? '首页、窗口宽度变化与自定义长快捷键'
    : onboardingOnly
      ? '首次引导、练习结果、登录与产品更新'
      : '首页、历史记录、词典、设置、首次引导、练习结果、登录与产品更新';
  writeFileSync(
    path.join(output, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>Pressay 界面预览</title><style>body{margin:32px;background:#f5f5f5;color:#18181b;font:15px system-ui}article{margin-bottom:40px}img{display:block;max-width:1040px;width:100%;border:1px solid #ccc;border-radius:12px}a{color:inherit}</style><h1>Pressay 界面预览</h1><p>本次检查涵盖${scope}，包括三种语言和明暗主题。截图使用真实渲染页面和固定测试数据。Electron 平台与原生功能需单独验证。</p>${images.map((name) => `<article><h2>${name}</h2><a href="${name}.png"><img src="${name}.png" loading="lazy" alt="${name}"></a></article>`).join('')}`,
  );
  console.log(`已生成 ${images.length} 张界面截图：${output}`);
} finally {
  await browser.close();
}
