import { expect, test } from '../fixtures';

for (const width of [1440, 390]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`pressay-rf-2026-11-05-5：${width}px ${colorScheme} 导航材质与连续形变`, async ({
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
      await scroll(24);

      await expect(header).not.toHaveAttribute('data-scrolled');
      // Browser animation timeline checks intermediate frames, without relying on machine speed to estimate waiting times:
      // Scrolls and other transitions occur and pause within the same page. A 250ms transition will not complete between two round-trips.
      const midpoint = await bar.evaluate(async (node) => {
        scrollTo(0, 25);
        const deadline = performance.now() + 5_000;
        const started = () =>
          node.parentElement!.hasAttribute('data-scrolled') && node.getAnimations().length > 0;
        while (!started()) {
          if (performance.now() > deadline) throw new Error('滚到 25px 后导航栏没有开始过渡');
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        const animations = node.getAnimations();
        animations.forEach((animation) => {
          animation.pause();
          animation.currentTime = 125;
        });
        const rect = node.getBoundingClientRect();
        const blur = parseFloat(getComputedStyle(node).backdropFilter.match(/[\d.]+/u)![0]);
        animations.forEach((animation) => animation.finish());
        return { y: rect.y, height: rect.height, blur };
      });

      await expect(header).toHaveAttribute('data-scrolled');
      expect(midpoint.y).toBeGreaterThan(0);
      expect(midpoint.y).toBeLessThan(width === 390 ? 8 : 16);
      expect(midpoint.height).toBeGreaterThan(56);
      expect(midpoint.height).toBeLessThan(64);
      expect(midpoint.blur).toBeGreaterThan(0);
      expect(midpoint.blur).toBeLessThan(16);
      await expect(bar).toHaveCSS('backdrop-filter', 'blur(16px)');
      for (const y of [24, 7, 9, 5]) {
        await scroll(y);
        await expect(header).toHaveAttribute('data-scrolled');
      }
      await scroll(4);

      await expect(header).not.toHaveAttribute('data-scrolled');

      await bar.evaluate((node) => node.getAnimations().forEach((animation) => animation.finish()));

      await expect(bar).toHaveCSS('backdrop-filter', 'blur(0px)');
      // Reduce dynamic effects by direct switching and remove blurring; use 95% neutral base for both light and dark themes.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await scroll(500);

      await expect(header).toHaveAttribute('data-scrolled');
      await expect(bar).toHaveCSS('backdrop-filter', 'none');
      await expect(bar).toHaveCSS('transition-duration', '0s');

      const alpha = await bar.evaluate((node) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;
        context.fillStyle = getComputedStyle(node).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[3]! / 255;
      });

      expect(alpha).toBeCloseTo(0.95, 2);
      expect((await bar.boundingBox())!.y).toBe(width === 390 ? 8 : 16);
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
