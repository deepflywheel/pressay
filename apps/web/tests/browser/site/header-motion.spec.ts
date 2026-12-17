import { expect, test } from '../fixtures';

for (const width of [1440, 390]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`pressay-rf-2026-11-05-5：${width}px ${colorScheme} continuous header collapse and expansion`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
      await page.goto('/zh-hans/');
      await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
      const header = page.locator('.site-header');
      const bar = page.locator('.site-header-bar');
      const scroll = async (y: number) => {
        await page.evaluate((value) => scrollTo(0, value), y);
        await page.waitForFunction((value) => scrollY === value, y);
      };
      const topWidth = (await bar.boundingBox())!.width;
      const inset = width === 390 ? 9 : 16;
      const compactHeight = width === 390 ? 50 : 54;
      await scroll(20);
      await expect(header).not.toHaveAttribute('data-scrolled');
      expect((await bar.boundingBox())!.y).toBe(0);

      // Inspect both directions before the hero leaves, including the former invisible interval.
      for (const y of [80, 0]) {
        const mid = await header.evaluate(async (node, target) => {
          scrollTo(0, target);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const surface = node.querySelector('.site-header-bar')!;
          const transitions = node
            .getAnimations({ subtree: true })
            .filter(
              (animation) =>
                animation instanceof CSSTransition &&
                (animation.effect as KeyframeEffect).target === surface,
            );
          for (const animation of transitions) {
            animation.pause();
            animation.currentTime = Number(animation.effect!.getTiming().duration) / 2;
          }
          const box = surface.getBoundingClientRect();
          const opacity = getComputedStyle(surface).opacity;
          for (const animation of transitions) animation.finish();
          return { y: box.y, height: box.height, width: box.width, opacity };
        }, y);
        expect(mid.opacity).toBe('1');
        expect(mid.y).toBeGreaterThan(0);
        expect(mid.y).toBeLessThan(inset);
        expect(mid.height).toBeGreaterThan(compactHeight);
        expect(mid.height).toBeLessThan(64);
        if (width === 1440) {
          expect(mid.width).toBeGreaterThan(704);
          expect(mid.width).toBeLessThan(topWidth);
        }
        if (y) {
          await expect(bar).toHaveCSS('backdrop-filter', 'blur(22px)');
          for (const distance of [140, 240, 500, 14]) {
            await scroll(distance);
            await expect(header).toHaveAttribute('data-scrolled');
            await expect(bar).toHaveCSS('opacity', '1');
            expect((await bar.boundingBox())!.y).toBe(inset);
          }
        }
      }
      await expect(header).not.toHaveAttribute('data-scrolled');
      await expect(bar).toHaveCSS('backdrop-filter', 'none');
      expect((await bar.boundingBox())!.y).toBe(0);
      // Reduced motion uses a more opaque surface without blur or animation.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await scroll(500);

      await expect(header).toHaveAttribute('data-scrolled');
      await expect(bar).toHaveCSS('backdrop-filter', 'none');
      await expect(bar).toHaveCSS('transition-duration', '0s');
      await expect(bar).toHaveCSS('animation-name', 'none');

      const alpha = await bar.evaluate((node) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;
        context.fillStyle = getComputedStyle(node).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[3]! / 255;
      });

      expect(alpha).toBeCloseTo(0.95, 2);
      expect((await bar.boundingBox())!.y).toBe(width === 390 ? 9 : 16);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: testInfo.outputPath('header-material.png'),
        animations: 'disabled',
      });
    });
  }
}
