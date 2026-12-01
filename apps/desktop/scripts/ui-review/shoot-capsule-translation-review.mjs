import { ensurePlaywrightBrowsers } from '../../../../scripts/development/cache/playwright-cache.mjs';
ensurePlaywrightBrowsers(import.meta.url, ['chromium']);
/** Realize the menu rendering; run dev:web-assets first, without launching Electron or capturing audio. */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { chromium, expect } from '@playwright/test';
import { installBridge, previewDefaults, webAssetsOrigin } from './shoot-web-assets.mjs';

const output = path.join(desktopArtifacts, 'translation-selection-review');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch();
const errors = [];
try {
  for (const locale of ['zh-CN', 'en-US', 'zh-TW'])
    for (const scheme of ['light', 'dark']) {
      const page = await browser.newPage({
        viewport: { width: 900, height: 520 },
        colorScheme: scheme,
      });
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.addInitScript(installBridge, { ...previewDefaults, locale });
      await page.addInitScript(() => {
        const listeners = new Set();
        let state = {
          phase: 'sustained',
          mode: 'dictation',
          inputMode: 'translation',
          confirmed: true,
          runId: 'translation-review',
          failureKind: null,
          outputLanguage: 'ar-SA',
          translationLanguages: ['ar-SA', 'en-GB', 'es-US'],
        };
        const off = () => () => {};
        window.pressay.voice.getState = async () => state;
        window.pressay.voice.onStateChanged = (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        };
        window.pressay.voice.onAnnouncement = off;
        window.pressay.voice.selectTranslationLanguage = async (_runId, language) => {
          state = { ...state, outputLanguage: language };
          listeners.forEach((listener) => listener(state));
          return true;
        };
        window.__setTranslationReviewLanguages = () => {
          state = {
            ...state,
            outputLanguage: 'en-US',
            translationLanguages: ['en-US', 'zh-HK', 'ja'],
          };
          listeners.forEach((listener) => listener(state));
        };
        window.pressay.capsule.onDiagnosticStateRequested = off;
        window.pressay.windows.reportCapsulePresentation = () => {};
        window.pressay.windows.resizeSurface = () => {};
        window.pressay.windows.onSurfaceRevalidateRequested = off;
      });
      await page.goto(`${webAssetsOrigin.replace('127.0.0.1', 'localhost')}/capsule.html`, {
        waitUntil: 'networkidle',
      });
      await page.addStyleTag({
        content: '#root{position:absolute;bottom:32px;left:50%;transform:translateX(-50%)}',
      });
      const menu = page.locator('.capsule-translation-target');
      await expect(menu).toHaveAttribute('data-expanded', 'false');
      await expect(menu.locator('[aria-pressed]')).toHaveCount(0);
      await expect(menu).toContainText('العربية (المملكة العربية السعودية)');
      await menu.locator('[aria-expanded="false"]').click();
      await expect.poll(() => menu.evaluate((node) => node.getAnimations().length)).toBe(0);
      await expect(menu.locator('[aria-pressed]')).toHaveCount(3);
      await expect(menu.locator('[aria-pressed="true"]')).toHaveText(
        'العربية (المملكة العربية السعودية)',
      );
      expect(
        await menu.locator('[aria-pressed="true"]').evaluate((node) => {
          const style = getComputedStyle(node);
          return { bg: style.backgroundColor, fg: style.color };
        }),
      ).not.toEqual({ bg: 'rgba(0, 0, 0, 0)', fg: 'rgb(0, 0, 0)' });
      expect(
        await menu
          .locator('[aria-pressed="true"]')
          .evaluate((node) => node.querySelector('svg') === null),
      ).toBe(true);
      const baseline = await page.getByTestId('capsule-abort').boundingBox();
      await page
        .locator('#root')
        .screenshot({ path: path.join(output, `${locale}-${scheme}-expanded.png`) });
      await menu.evaluate((node) => {
        window.__translationFrames = [];
        const sample = () => {
          const rect = node.getBoundingClientRect();
          const capsule = document
            .querySelector('[data-testid="capsule-abort"]')
            .getBoundingClientRect();
          window.__translationFrames.push({
            width: rect.width,
            height: rect.height,
            capsuleX: capsule.x,
            capsuleY: capsule.y,
          });
          if (window.__translationFrames.length < 30) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await menu.locator('[aria-pressed]').nth(1).click();
      await expect(menu).toHaveAttribute('data-expanded', 'false');
      await expect.poll(() => menu.evaluate((node) => node.getAnimations().length)).toBe(0);
      await expect.poll(() => page.evaluate(() => window.__translationFrames.length)).toBe(30);
      const frames = await page.evaluate(() => window.__translationFrames);
      expect(new Set(frames.map((frame) => Math.round(frame.height))).size).toBeGreaterThan(2);
      expect(new Set(frames.map((frame) => Math.round(frame.width))).size).toBeGreaterThan(2);
      for (const frame of frames) {
        expect(Math.abs(frame.capsuleY - baseline.y)).toBeLessThan(1);
        expect(Math.abs(frame.capsuleX - baseline.x)).toBeLessThan(1);
      }
      await page
        .locator('#root')
        .screenshot({ path: path.join(output, `${locale}-${scheme}-collapsed.png`) });
      await menu.locator('[aria-expanded="false"]').click();
      await expect(menu.locator('[aria-pressed="true"]')).toHaveText('English (United Kingdom)');
      await expect(menu.locator('[aria-pressed]')).toHaveText([
        'العربية (المملكة العربية السعودية)',
        'English (United Kingdom)',
        'español (Estados Unidos)',
      ]);
      await expect.poll(() => menu.evaluate((node) => node.getAnimations().length)).toBe(0);
      await page.evaluate(() => window.__setTranslationReviewLanguages());
      await expect(menu.locator('[aria-pressed]').last()).toHaveText('日本語');
      await expect.poll(() => menu.evaluate((node) => node.getAnimations().length)).toBe(0);
      const rowBounds = await menu.locator('[aria-pressed]').evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return { x: rect.x, width: rect.width };
        }),
      );
      for (const row of rowBounds) {
        expect(Math.abs(row.x - rowBounds[0].x)).toBeLessThan(1);
        expect(Math.abs(row.width - rowBounds[0].width)).toBeLessThan(1);
      }
      const japanese = menu.locator('[aria-pressed]').last();
      const hit = await japanese.boundingBox();
      const text = await japanese.locator('bdi').boundingBox();
      expect(hit.x + hit.width - 4).toBeGreaterThan(text.x + text.width + 20);
      await page.mouse.move(0, 0);
      const restingBackground = await japanese.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      );
      await japanese.hover({ position: { x: hit.width - 4, y: hit.height / 2 } });
      await expect
        .poll(() => japanese.evaluate((node) => getComputedStyle(node).backgroundColor))
        .not.toBe(restingBackground);
      await expect(japanese).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(() => japanese.evaluate((node) => node.getAnimations().length)).toBe(0);
      const hoveredBackground = await japanese.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      );
      await japanese.locator('bdi').hover();
      await expect
        .poll(() => japanese.evaluate((node) => getComputedStyle(node).backgroundColor))
        .toBe(hoveredBackground);
      await page
        .locator('#root')
        .screenshot({ path: path.join(output, `${locale}-${scheme}-full-row-hover.png`) });
      await japanese.click({ position: { x: hit.width - 4, y: hit.height / 2 } });
      await expect(menu).toHaveAttribute('data-expanded', 'false');
      await expect(menu).toContainText('日本語');
      await expect.poll(() => menu.evaluate((node) => node.getAnimations().length)).toBe(0);
      const collapsedTrigger = menu.locator('[aria-expanded="false"]');
      await page.mouse.move(0, 0);
      await expect
        .poll(() => collapsedTrigger.evaluate((node) => node.getAnimations().length))
        .toBe(0);
      const collapsedResting = await collapsedTrigger.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      );
      await collapsedTrigger.hover();
      await expect
        .poll(() => collapsedTrigger.evaluate((node) => getComputedStyle(node).backgroundColor))
        .not.toBe(collapsedResting);
      await expect(menu).toHaveAttribute('data-expanded', 'false');
      await page
        .locator('#root')
        .screenshot({ path: path.join(output, `${locale}-${scheme}-collapsed-hover.png`) });
      await menu.locator('[aria-expanded="false"]').click();
      await expect(menu.locator('[aria-pressed="true"]')).toHaveText('日本語');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await menu.locator('[aria-expanded="true"]').click();
      expect(await menu.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe('0s');
      writeFileSync(
        path.join(output, `${locale}-${scheme}-frames.json`),
        JSON.stringify(frames, null, 2),
      );
      await page.close();
    }
  expect(errors).toEqual([]);
  console.log(`翻译菜单三语、明暗、顺序与收放动画通过：${output}`);
} finally {
  await browser.close();
}
