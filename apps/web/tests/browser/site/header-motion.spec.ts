import { expect, test } from '../fixtures';

for (const width of [320, 390, 768, 980, 1024, 1080, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${width}px ${colorScheme} 首屏下载链接离开后才在固定顶栏显示，返滚不发生版面跳动`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
      await page.goto('/en/');
      await page.addStyleTag({ content: 'html { scroll-behavior:auto!important }' });
      const header = page.locator('.site-header');
      const bar = header.locator('.site-header-bar');
      const cta = header.locator('[data-mac-download]');
      const initial = (await bar.boundingBox())!;
      const nav = bar.locator('.home-nav');
      const navBox = await nav.boundingBox();
      if (width >= 1080) expect(navBox!.x + navBox!.width / 2).toBeCloseTo(width / 2, 0);
      const hero = page.locator('.hero-download');
      const threshold = await hero.evaluate(
        (el) => el.getBoundingClientRect().bottom - document.querySelector('header')!.clientHeight,
      );
      const stageTop = () =>
        page.locator('.reply-demo').evaluate((el) => el.getBoundingClientRect().top + scrollY);
      const start = await stageTop();
      await expect(cta).toBeHidden();
      await expect(hero).toBeVisible();
      expect(initial.y).toBe(0);
      for (const [offset, visible] of [
        [-5, false],
        [2, true],
        [-4, true],
        [200, true],
        [-32, false],
      ] as const) {
        await page.evaluate((y) => scrollTo(0, y), threshold + offset);
        await expect(cta).toBeVisible({ visible });
        expect(await bar.boundingBox()).toEqual(initial);
        if (navBox) {
          expect(await nav.boundingBox()).toEqual(navBox);
          const utils = (await header.locator('.header-utilities').boundingBox())!;
          expect(utils.x).toBeGreaterThan(navBox.x + navBox.width);
        }
        expect(await stageTop()).toBeCloseTo(start, 1);
        await expect(bar).toHaveCSS('backdrop-filter', 'none');
        await expect(bar).toHaveCSS('opacity', '1');
        expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => scrollTo(0, 750));
      await expect(header).toHaveAttribute('data-scrolled');
      await expect(bar).toHaveCSS('transition-duration', '0s');
      await expect(bar).toHaveCSS('animation-name', 'none');
      expect(await bar.boundingBox()).toEqual(initial);
    });
  }
}
