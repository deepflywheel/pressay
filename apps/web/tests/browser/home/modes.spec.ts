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
      for (const property of ['font-size', 'line-height']) {
        const value = await page
          .locator('#everywhere .places-details > p')
          .evaluate((node, name) => getComputedStyle(node).getPropertyValue(name), property);
        await expect(page.locator('#devices .devices-copy > p')).toHaveCSS(property, value);
      }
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
      await expect(page.locator('#commands .feature-page:visible')).toHaveCount(3);
      await expect(page.locator('#commands .choices')).toBeHidden();
      await expect(page.locator('.cleanup-page:visible')).toHaveCount(4);
      await expect(page.locator('.cleanup-pages .choices')).toBeHidden();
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

test('Dictation rotates in view and pauses on manual selection', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/#dictation');
  const stage = page.locator('.cleanup-scene');
  await stage.scrollIntoViewIfNeeded();
  const controls = page.locator('#dictation .choices button');
  await expect(controls.nth(1)).toHaveAttribute('aria-pressed', 'true', { timeout: 12000 });
  await controls.nth(2).click();
  await expect(stage.locator('.playback')).toHaveAccessibleName('播放轮播');
  await expect(stage.locator('.cleanup-page:visible .draft')).toContainText('下午两点');
  await stage.locator('.playback').click();
  await expect(stage.locator('.playback')).toHaveAccessibleName('暂停轮播');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(stage.locator('.playback')).toHaveAccessibleName('播放轮播');
});

test('指令演示独立轮播，手动选中邮件后停留在草稿', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/#commands');
  const stage = page.locator('.command-stage');
  await stage.scrollIntoViewIfNeeded();
  const controls = page.locator('#commands .choices button');
  await expect(controls.nth(1)).toHaveAttribute('aria-pressed', 'true', { timeout: 12000 });
  await expect(stage.locator('.translation-result')).toBeVisible();
  await controls.nth(2).click();
  await expect(stage.locator('.playback')).toHaveAccessibleName('播放轮播');
  await expect(stage.locator('#command-create .scene-result')).toBeVisible();
  await expect(page.locator('#dictation .playback')).toHaveAccessibleName('暂停轮播');
});
