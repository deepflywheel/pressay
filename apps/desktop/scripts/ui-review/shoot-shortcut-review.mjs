import { ensurePlaywrightBrowsers } from '../../../../scripts/development/cache/playwright-cache.mjs';
ensurePlaywrightBrowsers(import.meta.url, ['chromium']);
/** Shared real renderer's shortcut interactions and screenshot checks; does not replace the native helper platform access. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { chromium, expect } from '@playwright/test';
import { installBridge, previewDefaults, webAssetsOrigin } from './shoot-web-assets.mjs';

const output = path.join(desktopArtifacts, 'shortcut-review');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch();
const labels = {
  'zh-CN': { title: '口述快捷键', save: '保存', cancel: '取消', conflict: '已用于翻译模式' },
  'zh-TW': { title: '口述快速鍵', save: '儲存', cancel: '取消', conflict: '已用於翻譯模式' },
  'en-US': {
    title: 'Dictation shortcut',
    save: 'Save',
    cancel: 'Cancel',
    conflict: 'Already used for Translation Mode',
  },
};
const errors = [];
try {
  for (const platform of ['darwin', 'win32'])
    for (const locale of Object.keys(labels))
      for (const scheme of ['light', 'dark'])
        for (const width of [1040, 900]) {
          const l = labels[locale];
          const modifier = platform === 'darwin' ? 'RightOption' : 'RightAlt';
          const shift = platform === 'darwin' ? 'LeftShift' : 'RightShift';
          const page = await browser.newPage({
            viewport: { width, height: width === 900 ? 620 : 720 },
            colorScheme: scheme,
            reducedMotion: 'reduce',
          });
          page.on('pageerror', (error) => errors.push(String(error)));
          await page.addInitScript(installBridge, {
            ...previewDefaults,
            locale,
            device: {
              ...previewDefaults.device,
              voiceShortcut: [modifier, 'Return'],
              translationShortcut: [modifier, shift],
              commandShortcut: [modifier, 'Space'],
            },
          });
          await page.addInitScript((platform) => {
            window.pressay.app.getPlatform = () => platform;
            const keys = new Set();
            const captured = new Set();
            const originalUpdate = window.pressay.settings.update;
            window.__shortcutReview = {
              saves: 0,
              captures: 0,
              fail: false,
              keys: (value) => keys.forEach((listener) => listener(value)),
              captured: (value) => captured.forEach((listener) => listener(value)),
            };
            window.pressay.settings.update = async (patch) => {
              if (window.__shortcutReview.fail) throw new Error('write failed');
              window.__shortcutReview.saves++;
              return originalUpdate(patch);
            };
            Object.assign(window.pressay.keyboard, {
              startCapture: async () => {
                window.__shortcutReview.captures++;
              },
              stopCapture: async () => {
                window.__shortcutReview.captures--;
              },
              onKeysChanged: (listener) => {
                keys.add(listener);
                return () => keys.delete(listener);
              },
              onCaptured: (listener) => {
                captured.add(listener);
                return () => captured.delete(listener);
              },
              validateBinding: async (_field, binding) =>
                binding.some((key) => key.endsWith('Shift'))
                  ? { valid: false, reason: 'conflict', conflictField: 'translationShortcut' }
                  : { valid: true },
            });
          }, platform);
          await page.goto(`${webAssetsOrigin}/hub.html`, { waitUntil: 'networkidle' });
          await page.screenshot({
            path: path.join(output, `${platform}-${locale}-${scheme}-${width}-home.png`),
            animations: 'disabled',
          });
          // The button only represents the content of the entire capsule; it cannot form an independent background or click layer.
          for (const mode of ['dictation', 'translation', 'command']) {
            const capsule = page
              .getByTestId(`home-mode-${mode}`)
              .locator('button')
              .filter({ has: page.locator('.kbd') });
            const backgrounds = await capsule.locator('.kbd').evaluateAll((nodes) =>
              nodes.map((node) => ({
                background: getComputedStyle(node).backgroundColor,
                shadow: getComputedStyle(node).boxShadow,
              })),
            );
            assert.ok(
              backgrounds.every(
                (style) => style.background === 'rgba(0, 0, 0, 0)' && style.shadow === 'none',
              ),
              'Inner keys must not have separate surfaces',
            );
            if (locale === 'zh-CN' && scheme === 'light' && width === 900) {
              const bounds = await capsule.boundingBox();
              const key = await capsule.locator('.kbd').first().boundingBox();
              const pencil = await capsule.locator('svg').boundingBox();
              const points = [
                { x: 3, y: bounds.height / 2 },
                { x: key.x - bounds.x + key.width / 2, y: key.y - bounds.y + key.height / 2 },
                {
                  x: pencil.x - bounds.x + pencil.width / 2,
                  y: pencil.y - bounds.y + pencil.height / 2,
                },
                { x: bounds.width - 3, y: bounds.height / 2 },
              ];
              for (const position of points) {
                await capsule.click({ position });
                await expect(page.getByTestId('shortcut-recorder')).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(capsule).toBeFocused();
              }
            }
          }
          await page
            .getByTestId('home-mode-translation')
            .locator('button')
            .filter({ has: page.locator('.kbd') })
            .hover();
          await page.screenshot({
            path: path.join(output, `${platform}-${locale}-${scheme}-${width}-home-hover.png`),
            animations: 'disabled',
          });
          const trigger = page.getByTestId('home-shortcut-edit');
          await trigger.focus();
          await page.keyboard.press('Enter');
          const dialog = page.getByTestId('shortcut-recorder');
          await expect(dialog.getByRole('heading')).toHaveText(l.title);
          await expect(dialog.locator('.modal__icon[data-status="accent"]')).toBeVisible();
          const save = dialog.getByRole('button', { name: l.save, exact: true });
          await expect(save).toBeDisabled();
          const shoot = async (state) => {
            await page.evaluate(() => document.fonts.ready);
            await expect(dialog).toBeInViewport({ ratio: 1 });
            const bounds = await dialog.boundingBox();
            assert.ok(bounds.width <= 384, 'Must use the shared small modal size');
            const cancelBounds = await dialog
              .getByRole('button', { name: l.cancel, exact: true })
              .boundingBox();
            const saveBounds = await save.boundingBox();
            const inputBounds = await dialog.locator('[aria-busy]').boundingBox();
            assert.ok(
              Math.abs(cancelBounds.width - saveBounds.width) <= 1,
              'Footer actions must have equal widths',
            );
            assert.equal(cancelBounds.y, saveBounds.y, 'Footer actions must share one row');
            assert.ok(
              Math.abs(cancelBounds.x - inputBounds.x) <= 1,
              'Cancel must align with the content left edge',
            );
            assert.ok(
              Math.abs(saveBounds.x + saveBounds.width - inputBounds.x - inputBounds.width) <= 1,
              'Save must align with the content right edge',
            );
            assert.ok(
              await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
              'No horizontal overflow',
            );
            await page.screenshot({
              path: path.join(output, `${platform}-${locale}-${scheme}-${width}-${state}.png`),
              animations: 'disabled',
            });
          };
          const status = dialog.getByRole('status');
          await expect(dialog.getByRole('heading')).toHaveCount(1);
          await expect(dialog.locator('p')).toHaveCount(1); // Only the empty reading screen error area is retained, without subtitles or currently bound lines.
          await expect(status).toBeEmpty();
          await shoot('waiting');
          await page.evaluate((binding) => window.__shortcutReview.keys(binding), [modifier, 'A']);
          await expect(dialog.locator('.kbd[data-active="true"]')).toHaveCount(2);
          await expect(save).toBeDisabled();
          await expect(status).toBeEmpty();
          await shoot('pressing');
          await page.evaluate(
            (binding) => window.__shortcutReview.captured(binding),
            [modifier, shift],
          );
          await expect(dialog.getByRole('status')).toContainText(l.conflict);
          await expect(save).toBeDisabled();
          await shoot('invalid');
          await page.evaluate(
            (binding) => window.__shortcutReview.captured(binding),
            [modifier, 'A'],
          );
          await expect(save).toBeEnabled();
          await expect(status).toBeEmpty();
          await expect(status).toHaveClass('sr-only');
          await shoot('ready');
          assert.equal(
            await page.evaluate(() => window.__shortcutReview.saves),
            0,
            'Recording must not persist',
          );
          // Tab can only stop within this pop-up window; Escape abandons the candidate and moves the focus back to the main entry.
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press('Tab');
            assert.ok(await dialog.evaluate((node) => node.contains(document.activeElement)));
          }
          await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
          await expect(trigger).toBeFocused();
          assert.equal(await page.evaluate(() => window.__shortcutReview.saves), 0);
          assert.equal(await page.evaluate(() => window.__shortcutReview.captures), 0);
          // Clicking the mask also abandons the candidate and returns the focus.
          await trigger.click();
          await page.evaluate(
            (binding) => window.__shortcutReview.captured(binding),
            [modifier, 'A'],
          );
          await expect(save).toBeEnabled();
          await page.mouse.click(8, 100);
          await expect(dialog).toHaveCount(0);
          await expect(trigger).toBeFocused();
          assert.equal(await page.evaluate(() => window.__shortcutReview.saves), 0);
          // Only after explicit saving will the window close, and the same entry can continue to be opened.
          await trigger.click();
          await page.evaluate(
            (binding) => window.__shortcutReview.captured(binding),
            [modifier, 'A'],
          );
          await expect(save).toBeEnabled();
          await page.evaluate(() => {
            window.__shortcutReview.fail = true;
          });
          await save.click();
          await expect(dialog).toBeVisible();
          await expect(save).toBeEnabled();
          await shoot('save-failed');
          await page.evaluate(() => {
            window.__shortcutReview.fail = false;
          });
          await save.click();
          await expect(dialog).toHaveCount(0);
          await expect(trigger).toBeFocused();
          assert.equal(await page.evaluate(() => window.__shortcutReview.saves), 1);
          assert.equal(await page.evaluate(() => window.__shortcutReview.captures), 0);
          await page
            .getByRole('button', {
              name: { 'zh-CN': '设置', 'zh-TW': '設定', 'en-US': 'Settings' }[locale],
              exact: true,
            })
            .click();
          await expect(page.getByRole('dialog').locator('.kbd')).not.toHaveCount(0);
          await page.screenshot({
            path: path.join(output, `${platform}-${locale}-${scheme}-${width}-settings.png`),
            animations: 'disabled',
          });
          await page.close();
          console.log(`已检查 ${platform} ${locale} ${scheme} ${width}px`);
        }
  assert.deepEqual(errors, []);
  console.log(`快捷键真实渲染检查通过，截图：${output}`);
} finally {
  await browser.close();
}
