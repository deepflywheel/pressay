import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1440, 390]) {
    test(`pressay-rf-2026-11-05-4：${locale} ${width}px 顶部留白与锚点避让`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({
        reducedMotion: 'reduce',
        colorScheme: width === 390 ? 'dark' : 'light',
      });
      await page.goto(`/${locale}/`);
      const header = page.locator('.site-header');
      const bar = page.locator('.site-header-bar');

      await expect(header).not.toHaveAttribute('data-scrolled');
      const github = header.getByRole('link', { name: 'GitHub' });
      await expect(github).toBeVisible();
      await expect(github).toHaveAttribute('href', 'https://github.com/deepflywheel/pressay');
      await expect(github.locator('span')).toBeVisible({ visible: width >= 768 });
      await expect(header.locator('[data-language-trigger]')).toHaveClass(/button--ghost/);
      await expect(header.locator('.header-lockup')).toHaveCSS(
        'height',
        width === 390 ? '24px' : '33px',
      );
      const sectionY = await page
        .locator('#everywhere')
        .evaluate((node) => node.getBoundingClientRect().top + scrollY);
      await page.evaluate(() => window.scrollTo(0, 500));

      await expect(header).toHaveAttribute('data-scrolled');

      await expect.poll(async () => (await bar.boundingBox())!.y).toBe(width === 390 ? 9 : 16);

      await expect(header.locator('.header-lockup')).toHaveCSS(
        'height',
        width === 390 ? '22px' : '29px',
      );
      expect((await bar.boundingBox())!.width).toBe(width === 390 ? 366 : 704);
      expect((await bar.boundingBox())!.height).toBe(width === 390 ? 50 : 54);
      expect(
        await page
          .locator('#everywhere')
          .evaluate((node) => node.getBoundingClientRect().top + scrollY),
      ).toBeCloseTo(sectionY, 1);
      for (const id of ['everywhere', 'dictation', 'places-title']) {
        await page.evaluate((target) => {
          location.hash = target;
        }, id);
        await expect
          .poll(async () => {
            const target = (await page.locator(`#${id}`).boundingBox())!;
            const nav = (await bar.boundingBox())!;
            return target.y - nav.y - nav.height;
          })
          .toBeGreaterThanOrEqual(23);
      }
      // Directly enter the URL with anchors, without requiring a first scroll.
      await page.goto(`/${locale}/#everywhere`);

      await expect(header).toHaveAttribute('data-scrolled');
      await expect.poll(async () => (await bar.boundingBox())!.y).toBe(width === 390 ? 9 : 16);
      const title = (await page.locator('#places-title').boundingBox())!;
      const nav = (await bar.boundingBox())!;

      expect(title.y).toBeGreaterThanOrEqual(nav.y + nav.height + 23);
      await page.screenshot({
        path: testInfo.outputPath('header-anchor.png'),
        animations: 'disabled',
      });
      // The homepage platform link uses a real cross-page navigation, and the download card follows the same avoidance rules.
      await page.goto(`/${locale}/`);
      await page.locator(`a[href="/${locale}/download/#windows"]`).click();

      await expect(page).toHaveURL(new RegExp(`/${locale}/download/#windows$`, 'u'));
      await expect
        .poll(async () => {
          const target = (await page.locator('#windows').boundingBox())!;
          const nav = (await bar.boundingBox())!;
          return target.y - nav.y - nav.height;
        })
        .toBeGreaterThanOrEqual(23);
    });
  }
}
