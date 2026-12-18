import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1440, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${locale} ${width}px ${colorScheme} 模式、隐私与下载区内容适配视口，不超出场景边界`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: width > 1000 ? 900 : 844 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        if (width <= 360) {
          await expect(page.locator('.header-lockup')).toBeVisible();
        }
        const canvases = page.locator(
          '#everywhere, .mode-canvas, .language-grid article, #privacy, #open-source, #devices, #download-cta',
        );
        await expect(canvases).toHaveCount(8);
        await expect(page.locator('#ask')).toHaveCount(0);
        const app = page.locator('.app-tile[data-app="gmail"]').first();
        await expect(app.locator('span')).toHaveText('Gmail');
        await expect(app.locator('span')).toBeVisible({
          visible: width > 700 || !(await app.locator('img').count()),
        });
        for (const section of await canvases.all()) {
          const box = await section.boundingBox();
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        }
        const stage = page.locator('#modes.interactive');
        await expect(stage.locator('.mode-stage:visible')).toHaveCSS(
          'background-image',
          /images\/shore\.webp/u,
        );
        await expect(page.locator('.privacy-points li')).toHaveCount(3);
        await expect(page.locator('.privacy-links a')).toHaveCount(2);
        await expect(page.locator('.source-links a')).toHaveCount(3);
        await expect(stage.locator('.compose')).toHaveCount(4);
        for (const choice of await stage.locator('.mode-choices button').all()) {
          await choice.click();
          const panel = stage.locator('.mode-panel:visible');
          await expect(panel).toHaveCount(1);
          const details = await panel
            .locator(
              '.compose, .app-window, .x-composer, .translation-result, [data-spoken-source], .scene-result, .scene-original, .scene-instruction, .selection-pointer, .mode-transport',
            )
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const box = node.getBoundingClientRect();
                const parent = node.closest('.mode-panel')!.getBoundingClientRect();
                const style = getComputedStyle(node);
                return {
                  name: node.className,
                  inside:
                    box.left >= parent.left &&
                    box.right <= parent.right + 1 &&
                    box.top >= parent.top &&
                    box.bottom <= parent.bottom + 1,
                  overflow:
                    node.scrollWidth > node.clientWidth + 1 ||
                    node.scrollHeight > node.clientHeight + 1,
                  raised: node.matches('.compose, .app-window, .x-composer, .translation-result'),
                  shadow: style.boxShadow,
                };
              }),
            );
          expect(details.length).toBeGreaterThan(3);
          for (const detail of details) {
            expect(detail.inside, JSON.stringify(detail)).toBe(true);
            expect(detail.overflow, JSON.stringify(detail)).toBe(false);
            if (detail.raised) expect(detail.shadow).not.toBe('none');
          }
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
        }
        if (locale === 'en' && width === 320 && colorScheme === 'light') {
          await page
            .locator('.site-header')
            .screenshot({ path: testInfo.outputPath('narrow-header.png') });
        }
        if (locale === 'zh-hans' && width !== 320) {
          for (const [name, selector] of Object.entries({
            modes: '.mode-studio',
            language: '.language-grid',
            privacy: '#privacy',
            cta: '.final-cta',
          })) {
            await page.locator(selector).screenshot({
              path: testInfo.outputPath(`${name}.png`),
              animations: 'disabled',
              style: '.site-header { visibility: hidden !important; }',
            });
          }
        }
      });
    }
  }
}
