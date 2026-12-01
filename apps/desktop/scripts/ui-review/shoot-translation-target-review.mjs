import { ensurePlaywrightBrowsers } from '../../../../scripts/development/cache/playwright-cache.mjs';
ensurePlaywrightBrowsers(import.meta.url, ['chromium']);
/** Real rendering of translation management and browser drag-and-drop; run dev:web-assets first. */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { chromium, expect } from '@playwright/test';
import { findLanguage } from '@pressay/contracts';
import { installBridge, previewDefaults, webAssetsOrigin } from './shoot-web-assets.mjs';
const output = path.join(desktopArtifacts, 'translation-target-review');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch();
const errors = [];
const english = findLanguage('en-US').native;
const japanese = findLanguage('ja').native;
const labels = {
  'zh-CN': { settings: '设置', target: '翻译目标语言', add: '添加另一种语言', move: '移动' },
  'en-US': {
    settings: 'Settings',
    target: 'Translation language',
    add: 'Add another language',
    move: 'Move',
  },
  'zh-TW': { settings: '設定', target: '翻譯目標語言', add: '新增另一種語言', move: '移動' },
};
try {
  for (const locale of ['zh-CN', 'en-US', 'zh-TW'])
    for (const scheme of ['light', 'dark']) {
      const copy = labels[locale];
      const page = await browser.newPage({
        viewport: { width: 900, height: 620 },
        colorScheme: scheme,
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(5000);
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.addInitScript(installBridge, {
        ...previewDefaults,
        locale,
        preferences: { ...previewDefaults.preferences, translationLanguages: ['en-US', 'ja'] },
      });
      await page.addInitScript(() => {
        const setDragImage = DataTransfer.prototype.setDragImage;
        DataTransfer.prototype.setDragImage = function (element, x, y) {
          const preview =
            element.querySelector('[data-testid="translation-drag-preview"]') ?? element;
          window.__translationDragPreview = {
            text: preview.textContent,
            buttons: preview.querySelectorAll('button').length,
            shadow: getComputedStyle(preview).boxShadow,
            custom: preview.hasAttribute('data-testid'),
          };
          return setDragImage.call(this, element, x, y);
        };
        const api = window.pressay.settings;
        const get = api.get,
          subscribe = api.onChanged;
        // Pass the snapshot like in Electron IPC, and prevent the variable reference of the preview bridge from skipping React updates.
        api.get = async () => structuredClone(await get());
        api.onChanged = (listener) => subscribe((value) => listener(structuredClone(value)));
      });
      await page.goto(`${webAssetsOrigin.replace('127.0.0.1', 'localhost')}/hub.html`, {
        waitUntil: 'networkidle',
      });
      const trigger = page
        .getByTestId('home-mode-translation')
        .getByRole('button', { name: copy.target, exact: true });
      await trigger.click();
      let dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('grid')).toBeVisible();
      await expect(dialog.getByRole('searchbox')).toHaveCount(0);
      await expect(dialog.locator('[inert] [data-testid="capsule-abort"]')).toHaveCount(1);
      await expect(dialog.locator('[inert] [data-testid="capsule-finish"]')).toHaveCount(1);
      await dialog.getByRole('heading').hover();
      const remove = dialog
        .getByRole('row', { name: japanese, exact: true })
        .getByRole('button', { name: new RegExp(japanese) })
        .last();
      expect(await remove.evaluate((node) => getComputedStyle(node).opacity)).toBe('0');
      const compactRow = dialog.getByRole('row', { name: japanese, exact: true });
      const beforeHover = await compactRow.boundingBox();
      await compactRow.hover();
      expect(await remove.evaluate((node) => getComputedStyle(node).opacity)).toBe('1');
      expect((await compactRow.boundingBox()).height).toBeLessThanOrEqual(42);
      expect((await compactRow.boundingBox()).x).toBe(beforeHover.x);
      const restingShadow = await remove.evaluate((node) => getComputedStyle(node).boxShadow);
      await remove.hover();
      const buttonStyle = await remove.evaluate((node) => ({
        shadow: getComputedStyle(node).boxShadow,
        color: getComputedStyle(node).color,
        icon: getComputedStyle(node.querySelector('svg')).color,
      }));
      expect(buttonStyle.shadow).not.toBe(restingShadow);
      expect(buttonStyle.icon).toBe(buttonStyle.color);
      const draggedRow = dialog.getByRole('row', { name: japanese, exact: true });
      const source = await draggedRow.boundingBox();
      const target = await dialog.getByRole('row').first().boundingBox();
      await page.mouse.move(source.x + 24, source.y + 22);
      await page.mouse.down();
      await page.mouse.move(source.x + 28, source.y - 8, { steps: 5 });
      await expect(draggedRow).toHaveAttribute('data-dragging', 'true');
      expect(await draggedRow.evaluate((node) => getComputedStyle(node).opacity)).toBe('1');
      const preview = await page.evaluate(() => window.__translationDragPreview);
      expect(preview).toMatchObject({ text: japanese, buttons: 0, custom: true });
      expect(
        preview.shadow.replaceAll('rgba(0, 0, 0, 0) 0px 0px 0px 0px', '').replaceAll(', ', ''),
      ).toMatch(/^(none)?$/);
      await page.mouse.move(target.x + 90, target.y + 2, { steps: 5 });
      await page.mouse.up();
      const saved = () =>
        page.evaluate(
          async () => (await window.pressay.settings.get()).preferences.translationLanguages,
        );
      await expect.poll(saved).toEqual(['ja', 'en-US']);
      if (locale === 'zh-CN' && scheme === 'light') {
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const handle = dialog.getByRole('button', { name: `${copy.move} ${english}`, exact: true });
        await handle.focus();
        await expect(handle).toBeFocused();
        await page.keyboard.press('Enter');
        const drop = dialog.getByRole('button', { name: `Insert before ${japanese}`, exact: true });
        await expect(drop).toBeVisible();
        await drop.focus();
        await page.keyboard.press('Enter');
        await expect.poll(saved).toEqual(['en-US', 'ja']);
      }
      await dialog.getByRole('button', { name: copy.add, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await dialog.getByRole('searchbox').fill('한국어');
      await dialog.getByText('한국어', { exact: true }).click();
      await expect(dialog.getByRole('grid')).toBeVisible();
      await expect(dialog.getByRole('button', { name: copy.add, exact: true })).toBeDisabled();
      await dialog.getByRole('group', { name: copy.add, exact: true }).hover();
      await expect(page.getByRole('tooltip')).toContainText('3');
      await dialog.getByRole('heading').hover();
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await page.getByRole('button', { name: copy.settings, exact: true }).click();
      dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('translation-language-overflow')).toHaveText(/\+[12]/);
      await page.screenshot({
        path: path.join(output, `${locale}-${scheme}-summary.png`),
        animations: 'disabled',
      });
      await dialog
        .locator('[data-picker-trigger]')
        .filter({ has: page.getByTestId('translation-language-overflow') })
        .getByRole('button')
        .click();
      await expect(page.getByRole('grid')).toBeVisible();
      await page.getByRole('grid').getByRole('row').first().hover();
      await page.screenshot({
        path: path.join(output, `${locale}-${scheme}-manager.png`),
        animations: 'disabled',
      });
      await page.keyboard.press('Escape');
      await page.evaluate(() =>
        window.pressay.settings.update({ preferences: { translationLanguages: ['ja', 'ko'] } }),
      );
      await expect(page.getByTestId('translation-language-overflow')).toHaveCount(0);
      await page.close();
      console.log(`${locale} ${scheme}: 拖放、添加、上限、焦点与 +N 通过`);
    }
  expect(errors).toEqual([]);
  console.log(output);
} finally {
  await browser.close();
}
