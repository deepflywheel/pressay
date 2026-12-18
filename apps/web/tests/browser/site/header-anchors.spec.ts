import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

const navigation = {
  'zh-hans': ['功能', '开源与隐私', '定价'],
  en: ['Features', 'Open Source & Privacy', 'Pricing'],
  'zh-hant': ['功能', '開源與隱私', '定價'],
};

// A section starts at the lower edge of the sticky bar. Its visible content needs extra clearance.
async function expectAnchor(page: Page, content: string, section?: string) {
  const bar = page.locator('.site-header-bar');
  const gap = async (selector: string) => {
    const target = (await page.locator(selector).boundingBox())!;
    const nav = (await bar.boundingBox())!;
    return target.y - nav.y - nav.height;
  };
  await expect(page.locator(content)).toBeInViewport({ ratio: 1 });
  if (section) await expect.poll(async () => Math.abs(await gap(section))).toBeLessThan(1);
  await expect.poll(() => gap(content)).toBeGreaterThanOrEqual(23);
}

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
      await expectAnchor(page, '#privacy-title', '#privacy');
      const homeLinks = await links();
      await expect(homeLinks).toHaveText(labels);
      await expect(homeLinks.nth(0)).toHaveAttribute('href', '#modes');
      await expect(homeLinks.nth(1)).toHaveAttribute('href', '#privacy');
      await expect(homeLinks.nth(2)).toHaveAttribute('href', `/${locale}/pricing/`);
      await homeLinks.first().click();
      await expect(page).toHaveURL(`/${locale}/#modes`);
      await expectAnchor(page, '.mode-choices', '#modes');
      await (await links()).last().click();
      await expect(page).toHaveURL(`/${locale}/pricing/`);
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
      await page.evaluate(() => document.fonts.ready);
      const header = page.locator('.site-header');
      const bar = page.locator('.site-header-bar');
      const lockup = header.locator('.header-lockup');
      const logoHeight = width === 390 ? '22px' : '30px';
      const privacyTop = () =>
        page.locator('#privacy').evaluate((node) => node.getBoundingClientRect().top + scrollY);

      await expect(header).not.toHaveAttribute('data-scrolled');
      const github = header.getByRole('link', { name: 'GitHub' });
      await expect(github).toBeVisible();
      await expect(github).toHaveAttribute('href', 'https://github.com/deepflywheel/pressay');
      await expect(github.locator('span')).toBeVisible({ visible: width >= 768 });
      await expect(header.locator('[data-language-trigger]')).toHaveClass(/button--ghost/);
      await expect(lockup).toHaveCSS('height', logoHeight);
      const sectionY = await privacyTop();
      await page.evaluate(() => window.scrollTo(0, 500));
      await expect(header).toHaveAttribute('data-scrolled');
      await expect(lockup).toHaveCSS('height', logoHeight);
      expect(await bar.boundingBox()).toMatchObject({
        y: 0,
        width: width === 390 ? 362 : 1280,
        height: width === 390 ? 64 : 80,
      });
      expect(await privacyTop()).toBeCloseTo(sectionY, 1);

      for (const [id, title] of [
        ['privacy', '#privacy-title'],
        ['open-source', '#source-title'],
      ] as const) {
        await page.locator(`.hero-lede a[href="#${id}"]`).click();
        await expect(page).toHaveURL(`/${locale}/#${id}`);
        await expectAnchor(page, title, `#${id}`);
      }

      await page.goto(`/${locale}/#dictation`);
      await expectAnchor(page, '#dictation', '#modes');
      await expectAnchor(page, '.mode-choices');
      await page.goto(`/${locale}/#source-title`);
      await expectAnchor(page, '#source-title');
      await page.goto(`/${locale}/#devices`);
      await expectAnchor(page, '#cta-title', '#devices');
      await page.locator('.other-platforms').click();
      await expect(page).toHaveURL(`/${locale}/download/`);

      // Start from another page to exercise initial fragment scrolling before header hydration.
      await page.goto(`/${locale}/#open-source`);
      await expect(header).toHaveAttribute('data-scrolled');
      await expect.poll(async () => (await bar.boundingBox())!.y).toBe(0);
      await expectAnchor(page, '#source-title', '#open-source');
      await page.screenshot({
        path: testInfo.outputPath('header-anchor.png'),
        animations: 'disabled',
      });
      await page.goto(`/${locale}/download/#windows`);
      await expect(page).toHaveURL(`/${locale}/download/#windows`);
      await expectAnchor(page, '#windows');
    });
  }
}
