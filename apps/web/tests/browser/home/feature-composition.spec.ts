import { expect, test } from '../fixtures';
import { HOME_EXAMPLES } from '../../../src/content/home-examples';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [
    1728, 1600, 1599, 1440, 1280, 1100, 1024, 1001, 1000, 901, 900, 850, 768, 761, 760, 390, 320,
  ]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${locale} ${width}px ${colorScheme} 切换三个场景时画面高度稳定，口述与写入结果完整且互不遮挡`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/#modes`);
        await page.evaluate(() => document.fonts.ready);
        const studio = page.locator('#modes.interactive');
        await expect(studio.locator('.mode-panel')).toHaveCount(3);
        const tabs = studio.getByRole('tab');
        await expect(tabs).toHaveCount(3);
        const tablist = studio.getByRole('tablist');
        await expect(tablist).toBeInViewport();
        const choices = (await tablist.boundingBox())!;
        const stage = (await studio.locator('.mode-stage').boundingBox())!;
        expect(choices.y + choices.height).toBeLessThan(stage.y);
        for (const [index, scene] of HOME_EXAMPLES.scenes.entries()) {
          const tab = tabs.nth(index);
          await tab.click();
          await expect(tab).toHaveAttribute('aria-selected', 'true');
          await expect(tab).toHaveAttribute('aria-controls', scene.id);
          const panel = studio.locator('#' + scene.id);
          await expect(panel).toBeVisible();
          await expect(studio.locator('.mode-panel:visible')).toHaveCount(1);
          const bounds = (await panel.boundingBox())!;
          expect(bounds.height).toBeCloseTo(stage.height, 1);
          expect(bounds.y - (await tablist.boundingBox())!.y).toBeCloseTo(stage.y - choices.y, 1);
          const speech = (await panel.locator('[data-spoken-source]').boundingBox())!;
          const output = (await panel.locator('[data-feature-result]').boundingBox())!;
          if (width > 760) expect(speech.x + speech.width).toBeLessThan(output.x);
          else expect(speech.y + speech.height).toBeLessThan(output.y);
          for (const box of [speech, output]) {
            expect(box.x).toBeGreaterThan(bounds.x);
            expect(box.x + box.width).toBeLessThan(bounds.x + bounds.width);
            expect(box.y).toBeGreaterThan(bounds.y);
            expect(box.y + box.height).toBeLessThan(bounds.y + bounds.height);
          }
          const text = await panel
            .locator('.scene-instruction, .scene-result p')
            .evaluateAll((nodes) =>
              nodes.map((el) => {
                const style = getComputedStyle(el);
                return {
                  size: parseFloat(style.fontSize),
                  lineRatio: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
                  width: el.clientWidth,
                  scrollWidth: el.scrollWidth,
                };
              }),
            );
          expect(text).toHaveLength(scene.id === 'commands' ? 4 : 2);
          for (const node of text) {
            expect(node.size).toBeGreaterThanOrEqual(16);
            expect(node.lineRatio).toBeGreaterThanOrEqual(1.69);
            expect(node.scrollWidth).toBeLessThanOrEqual(node.width + 1);
          }
          if (locale === 'zh-hans' && [1728, 390].includes(width)) {
            await studio.locator('.mode-stage').screenshot({
              path: testInfo.outputPath(`${scene.id}.png`),
              animations: 'disabled',
              style: '.site-header { visibility: hidden !important; }',
            });
          }
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
      });
    }
  }
}

test('切换桌面和手机宽度时，当前示例保持选中且回复排版可读', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/en/#commands');
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('tab', { name: 'Reply' }).click();
  const panel = page.locator('#dictation');
  let original: number | undefined;
  for (const width of [1728, 1280, 1024, 901, 900, 851, 850, 768, 640, 390, 320, 1728]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(panel).toBeVisible();
    await expect(panel.locator('.scene-result')).toContainText('sleeping bags');
    if (width < 1600) continue;
    const height = (await panel.boundingBox())!.height;
    original ??= height;
    expect(height).toBeCloseTo(original, 1);
  }
});
