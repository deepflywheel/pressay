import { expect, test } from '../fixtures';

const navigation = {
  'zh-hans': ['功能', '开源与隐私', '定价'],
  en: ['Features', 'Open Source & Privacy', 'Pricing'],
  'zh-hant': ['功能', '開源與隱私', '定價'],
};

for (const [locale, labels] of Object.entries(navigation)) {
  for (const width of [1440, 390]) {
    test(`${locale} ${width}px 内页与首页共用三项导航，按当前语言返回首页章节`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const links = async () => {
        if (width === 390) {
          await page.locator('[data-home-menu]').click();
          return page.getByRole('menuitem');
        }
        return page.locator('.home-nav a');
      };
      await page.goto(`/${locale}/pricing/`);
      const innerLinks = await links();
      await expect(innerLinks).toHaveText(labels);
      await expect(innerLinks.nth(0)).toHaveAttribute('href', `/${locale}/#modes`);
      await expect(innerLinks.nth(1)).toHaveAttribute('href', `/${locale}/#privacy`);
      await expect(innerLinks.nth(2)).toHaveAttribute('href', `/${locale}/pricing/`);
      await innerLinks.nth(1).click();
      await expect(page).toHaveURL(`/${locale}/#privacy`);
      await expect(page.locator('#privacy-title')).toBeInViewport();
      const homeLinks = await links();
      await expect(homeLinks).toHaveText(labels);
      await homeLinks.first().click();
      await expect(page).toHaveURL(`/${locale}/#modes`);
      await expect(page.locator('#modes')).toBeInViewport();
    });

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
        width === 390 ? '22px' : '33px',
      );
      const sectionY = await page
        .locator('#everywhere')
        .evaluate((node) => node.getBoundingClientRect().top + scrollY);
      await page.evaluate(() => window.scrollTo(0, 500));

      await expect(header).toHaveAttribute('data-scrolled');

      await expect.poll(async () => (await bar.boundingBox())!.y).toBe(0);

      await expect(header.locator('.header-lockup')).toHaveCSS(
        'height',
        width === 390 ? '22px' : '33px',
      );
      expect((await bar.boundingBox())!.width).toBe(width === 390 ? 362 : 1280);
      expect((await bar.boundingBox())!.height).toBe(width === 390 ? 64 : 88);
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
      await expect.poll(async () => (await bar.boundingBox())!.y).toBe(0);
      const title = (await page.locator('#places-title').boundingBox())!;
      const nav = (await bar.boundingBox())!;

      expect(title.y).toBeGreaterThanOrEqual(nav.y + nav.height + 23);
      await page.screenshot({
        path: testInfo.outputPath('header-anchor.png'),
        animations: 'disabled',
      });
      // The homepage platform link uses a real cross-page navigation, and the download card follows the same avoidance rules.
      await page.goto(`/${locale}/`);
      await page.locator(`.hero-platforms a[href="/${locale}/download/#windows"]`).click();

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
