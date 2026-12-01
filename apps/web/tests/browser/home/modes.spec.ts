import { expect, test } from '../fixtures';
import { PREFIXES, SITE_LOCALES } from '../../../src/lib/site-locale';

for (const locale of SITE_LOCALES) {
  test(`三模式教学在 ${locale} 的宽窄屏与减弱动效下完整可读`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [width, colorScheme] of [
      [1440, 'light'],
      [1440, 'dark'],
      [1000, 'light'],
      [390, 'light'],
      [390, 'dark'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await page.goto(`/${PREFIXES[locale]}/`);
      await expect(page.locator('#how, .mode-pair')).toHaveCount(0);
      for (const id of ['dictation', 'translation', 'commands']) {
        const heading = page.locator(`#${id} > .mode-section-heading`);
        await expect(heading.locator('h2')).toHaveText(/Mode|模式/u);
        await expect(heading.locator('p')).toHaveText(/Pressay/u);
        await expect(heading).toHaveClass(/centered/u);
      }
      const clip = await page.evaluate(() => {
        const start =
          document.querySelector('#everywhere .places-details')!.getBoundingClientRect().top +
          scrollY -
          24;
        const end =
          document.querySelector('#dictation .cleanup-scene')!.getBoundingClientRect().bottom +
          scrollY +
          24;
        return { x: 0, y: start, width: innerWidth, height: end - start };
      });
      await page.screenshot({
        path: test.info().outputPath(`guide-${width}-${colorScheme}.png`),
        fullPage: true,
        clip,
      });
      await expect(
        page.locator('#translation .selection-ink, #translation .scene-instruction'),
      ).toHaveCount(0);
      await expect(page.locator('#translation [data-spoken-source]')).toHaveText(/.+/u);
      await expect(page.locator('#translation .scene-result')).toHaveText(/.+/u);
      await expect(page.locator('[data-scene="create"] .selection-ink')).toHaveCount(0);
      await expect(page.locator('[data-scene="create"] .scene-result')).toHaveText(/.+/u);
      await expect(page.locator('#devices .devices-copy > p')).not.toBeEmpty();
      await expect(page.locator('#devices .devices-copy > p')).toHaveCSS('font-size', '16px');
      await expect(page.locator('#devices .devices-copy > p')).toHaveCSS('line-height', '27.2px');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.goto(`/${PREFIXES[locale]}/help/#hotkey`);
      await expect(page.locator('#hotkey')).toBeVisible();
      await expect(page.locator('#hotkey')).toContainText('Fn + Space');
      await expect(page.locator('#hotkey')).toContainText('Alt + Space');
    }
  });

  test(`无 JavaScript 时 ${locale} 的三模式与创作示例仍可阅读`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      await page.goto(`/${PREFIXES[locale]}/`);
      for (const id of ['dictation', 'translation', 'commands']) {
        await expect(page.locator(`#${id} > .mode-section-heading p`)).toHaveText(/Pressay/u);
      }

      await expect(page.locator('[data-scene="create"] .scene-instruction')).toHaveText(/.+/u);
      await expect(page.locator('[data-scene="create"] .scene-result')).toHaveText(/.+/u);
    } finally {
      await context.close();
    }
  });
}
