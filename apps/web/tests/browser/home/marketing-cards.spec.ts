import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1440, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-3：${locale} ${width}px ${colorScheme} 营销卡片边界与正文完整`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: width > 1000 ? 900 : 844 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        if (width <= 360) {
          await expect(page.locator('.header-lockup')).toBeHidden();
          await expect(page.locator('.header-mark')).toBeVisible();
        }
        const canvases =
          '.app-scene, .cleanup-scene, .language-grid article, .command-scene, .devices-scene, .final-cta, .assistant-section';
        const surfaces = await page.locator(canvases).evaluateAll((elements) =>
          elements.map((element) => {
            const style = getComputedStyle(element);
            return {
              name: element.className,
              border: style.borderTopWidth,
              shadow: style.boxShadow,
              background: style.backgroundColor,
              gradient: style.backgroundImage,
            };
          }),
        );

        expect(surfaces).toHaveLength(11);
        const pageBackground = await page
          .locator('body')
          .evaluate((element) => getComputedStyle(element).backgroundColor);
        for (const surface of surfaces) {
          expect(surface.border, surface.name).toBe('0px');
          expect(surface.shadow, surface.name).toBe('none');
          if (
            surface.gradient !== 'none' &&
            (surface.name === 'cleanup-scene' || surface.name === '')
          ) {
            expect(surface.gradient).toContain('linear-gradient');
            continue;
          }
          expect(surface.background, surface.name).not.toBe(pageBackground);
          expect(surface.background, surface.name).not.toBe('rgba(0, 0, 0, 0)');
        }

        await expect(page.locator('#ask .scene-background')).toHaveCount(0);
        const resting =
          '.feature-result > .text-field, .app-window, .x-composer, .translate-field-scene .scene-speech';
        for (const element of await page.locator(resting).all()) {
          const style = await element.evaluate((node) => {
            const css = getComputedStyle(node);
            return {
              border: css.borderTopWidth,
              raised: node.matches('.text-field, .app-window, .x-composer'),
              shadow: css.boxShadow,
            };
          });
          expect(style.border).toBe('0px');
          if (style.raised) {
            expect(style.shadow).toContain('0px 20px 46px -20px');
            continue;
          }
          // Tailwind shadow-none produces a zero-sized transparent shadow, with no visual projection at all.
          expect(style.shadow).toMatch(/^(none|(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+)$/u);
        }
        const drafts = page.locator('.cleanup-scene .compose');
        await expect(drafts).toHaveCount(4);
        for (const draft of await drafts.all()) {
          await expect(draft).toHaveCSS('border-top-width', '0px');
          await expect(draft).not.toHaveCSS('box-shadow', 'none');
          expect(await draft.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
        }
        await expect(page.locator('.cleanup-scene .raw').first()).toHaveCSS('box-shadow', 'none');
        expect(
          await page
            .locator('.device-phone')
            .evaluate((node) => parseFloat(getComputedStyle(node).borderLeftWidth)),
        ).toBeGreaterThan(0);

        const overflow = await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
          offenders: [...document.querySelectorAll('main *, header *')]
            .filter(
              (node) =>
                node.getBoundingClientRect().right > innerWidth + 1 &&
                getComputedStyle(node).position !== 'absolute',
            )
            .slice(0, 12)
            .map((node) => ({ name: node.className, right: node.getBoundingClientRect().right })),
        }));

        expect(overflow.scroll, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.width);
        // Neither the page nor the interior of each card should overflow horizontally.
        for (const element of await page.locator(`${canvases}, .record`).all()) {
          const dimensions = await element.evaluate((node) => ({
            name: node.className,
            scroll: node.scrollWidth,
            width: node.clientWidth,
          }));
          expect(dimensions.scroll, JSON.stringify(dimensions)).toBeLessThanOrEqual(
            dimensions.width + 1,
          );
        }
        // The selection pointer can extend into the card's margin, but neither the text nor the pointer should cross the reading surface.
        for (const element of await page
          .locator('.scene-result, .scene-original, .scene-instruction')
          .all()) {
          const bounds = await element.evaluate((node) => {
            const surface =
              node.closest('.feature-source, .app-window, .x-composer, .translation-result') ??
              node.parentElement!;
            return {
              right: node.getBoundingClientRect().right,
              limit: surface.getBoundingClientRect().right,
              scroll: node.scrollWidth,
              width: node.clientWidth,
            };
          });
          expect(bounds.right).toBeLessThanOrEqual(bounds.limit + 1);
          expect(bounds.scroll).toBeLessThanOrEqual(bounds.width + 1);
        }
        await expect(page.locator('.cleanup-scene')).toHaveCSS(
          'background-image',
          /^radial-gradient/,
        );
        if (locale === 'en' && width === 320 && colorScheme === 'light') {
          await page
            .locator('.site-header')
            .screenshot({ path: testInfo.outputPath('narrow-header.png') });
        }
        if (locale === 'zh-hans' && width !== 320) {
          for (const [name, selector] of Object.entries({
            cleanup: '.cleanup-pages',
            language: '.language-grid',
            translation: '#translation .feature-page',
            commands: '#commands',
            devices: '#devices',
            cta: '.final-cta',
            consultation: '#ask',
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
