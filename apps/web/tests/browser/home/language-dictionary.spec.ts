import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 768, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-9：${locale} ${width}px ${colorScheme} 语言与词典高保真示意`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        const scenes = page.locator('.language-scene, .dictionary-scene');
        const sizes = await scenes.evaluateAll((nodes) =>
          nodes.map((node) => {
            const box = node.getBoundingClientRect();
            return { width: box.width, height: box.height };
          }),
        );

        expect(Math.abs(sizes[0]!.height - sizes[1]!.height)).toBeLessThan(1);
        for (const size of sizes)
          expect(Math.abs(size.width / size.height - 7 / 5)).toBeLessThan(0.01);
        for (const selector of [
          '.language-cloud > span',
          '.dictionary-preview',
          '.dictionary-toolbar',
          '.dictionary-row',
        ]) {
          for (const element of await page.locator(selector).all()) {
            const bounds = await element.evaluate((node) => {
              const box = node.getBoundingClientRect();
              const canvas = node
                .closest('.language-scene, .dictionary-scene')!
                .getBoundingClientRect();
              return {
                x: box.x - canvas.x,
                y: box.y - canvas.y,
                right: canvas.right - box.right,
                bottom: canvas.bottom - box.bottom,
                scroll: node.scrollWidth,
                width: node.clientWidth,
              };
            });
            expect(
              Math.min(bounds.x, bounds.y, bounds.right, bounds.bottom),
              selector,
            ).toBeGreaterThanOrEqual(-1);
            expect(bounds.scroll, selector).toBeLessThanOrEqual(bounds.width + 1);
          }
        }
        for (const tab of await page.locator('.dictionary-toolbar [role="tab"]').all()) {
          const size = await tab.evaluate((node) => ({
            height: node.getBoundingClientRect().height,
            text: node.textContent,
            nowrap: getComputedStyle(node).whiteSpace,
          }));
          expect(size.nowrap, size.text ?? '').toBe('nowrap');
        }
        const toolbar = page.locator('.dictionary-toolbar');
        const tabs = (await toolbar.locator('[role="tablist"]').boundingBox())!;
        const preview = (await page.locator('.dictionary-preview').boundingBox())!;

        expect(Math.abs(tabs.x + tabs.width / 2 - preview.x - preview.width / 2)).toBeLessThan(1);
        await expect(page.locator('.dictionary-preview-heading, .dictionary-search')).toHaveCount(
          0,
        );
        await expect(page.locator('.dictionary-preview')).toHaveAttribute('inert', '');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (locale === 'zh-hans' && [1728, 390].includes(width)) {
          await page.locator('.language-grid').screenshot({
            path: testInfo.outputPath('language-dictionary.png'),
            animations: 'disabled',
          });
        }
      });
    }
  }
}
