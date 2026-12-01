import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1440, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-contact 联系入口在 ${locale}、${width}px、${colorScheme} 场景正常显示`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/help/`);
        await page.locator(`footer a[href="/${locale}/contact/"]`).click();

        await expect(page).toHaveURL(new RegExp(`/${locale}/contact/$`));
        const main = page.locator('[data-contact-page]');

        await expect(main.locator('h1')).toBeVisible();
        const email = main.locator('a[href="mailto:support@deepflywheel.com"]');

        await expect(email).toBeVisible();

        await email.focus();

        await expect(email).toBeFocused();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        const logo = main.locator('svg');
        if (width < 768) await expect(logo).toBeHidden();
        else await expect(logo).toBeVisible();

        await expect(page.locator('html')).toHaveClass(colorScheme === 'dark' ? /dark/ : /^$/);
        await email.blur();
        if (locale === 'zh-hans') {
          await page.screenshot({
            path: testInfo.outputPath('contact.png'),
            fullPage: true,
            animations: 'disabled',
          });
        }
      });
    }
  }
}
