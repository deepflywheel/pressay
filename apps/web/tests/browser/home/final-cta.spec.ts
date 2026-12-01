import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 768, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-10：${locale} ${width}px ${colorScheme} 核心主张留白有界`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 994 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        const card = page.locator('.final-cta');
        const size = await card.evaluate((node) => {
          const outer = node.getBoundingClientRect();
          const content = node.querySelector('.home-width')!.getBoundingClientRect();
          return {
            height: outer.height,
            top: content.top - outer.top,
            bottom: outer.bottom - content.bottom,
            overflow: node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth,
          };
        });

        expect(Math.abs(size.top - size.bottom)).toBeLessThan(2);
        if (width >= 1200) {
          // The new single-screen rule limits the height of the entire card to the viewport, with any extra space distributed evenly between the content on both sides.
          expect(size.height).toBeCloseTo(994 - 128, 0);
          expect(size.top).toBeGreaterThanOrEqual(994 * 0.05);
        } else {
          expect(size.top).toBeGreaterThanOrEqual(width <= 640 ? 63 : 79);
          expect(size.top).toBeLessThanOrEqual(width <= 640 ? 65 : 145);
          expect(size.height).toBeLessThan(width <= 640 ? 500 : 650);
        }

        expect(size.overflow).toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await expect(card.locator('.cta-download')).toBeVisible();
        // pressay-rf-2026-11-05-cta-size: The actual size of the two download buttons is consistent in the same language and viewport.
        const heroButton = page.locator('.home-hero .hero-download');
        const finalButton = card.locator('.cta-download');
        const heroBox = await heroButton.boundingBox();
        const finalBox = await finalButton.boundingBox();

        expect(finalBox!.width).toBeCloseTo(heroBox!.width, 1);
        expect(finalBox!.height).toBeCloseTo(heroBox!.height, 1);
        await expect(finalButton).toHaveCSS(
          'font-size',
          await heroButton.evaluate((node) => getComputedStyle(node).fontSize),
        );
        await expect(card.locator('.cta-download svg, .cta-download img')).toHaveCount(0);
        if (locale === 'zh-hans' && colorScheme === 'light' && width !== 768) {
          await card.screenshot({
            path: testInfo.outputPath('final-cta.png'),
            animations: 'disabled',
          });
        }
      });
    }
  }
}
