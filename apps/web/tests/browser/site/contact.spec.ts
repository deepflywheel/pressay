import { expect, test } from '../fixtures';
import { CONTACT, WECHAT_COMMUNITY_QR } from '../../../src/content/contact';
import { pick } from '../../../src/content/locale-copy';
import { localeFromPath } from '../../../src/lib/site-locale';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1440, 1024, 768, 390, 320]) {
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
        const email = main.locator('a[href="mailto:pressay@deepflywheel.com"]');

        await expect(email).toBeVisible();

        const community = main.getByRole('region', {
          name: pick(localeFromPath(`/${locale}/`), CONTACT.community),
        });
        const qr = community.getByRole('img', {
          name: pick(localeFromPath(`/${locale}/`), CONTACT.communityQrAlt),
        });
        await expect(qr).toBeVisible();
        await expect(qr).toHaveAttribute('src', WECHAT_COMMUNITY_QR);
        await expect(qr).toHaveJSProperty('naturalWidth', 396);

        await email.focus();

        await expect(email).toBeFocused();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await expect(main.locator('#contact-about svg')).toBeVisible();
        const mailTitle = (await main.locator('#contact-email').boundingBox())!;
        const groupTitle = (await main.locator('#contact-community').boundingBox())!;
        if (width > 960) {
          expect(groupTitle.x).toBeGreaterThan(mailTitle.x + mailTitle.width);
          expect(groupTitle.y).toBeCloseTo(mailTitle.y, 0);
        } else {
          expect(groupTitle.y).toBeGreaterThan((await email.boundingBox())!.y);
        }
        expect(await email.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        const code = (await qr.boundingBox())!;
        expect(code.width).toBeGreaterThanOrEqual(160);
        expect(code.height).toBeCloseTo(code.width, 0);
        expect(code.x + code.width).toBeLessThanOrEqual(width);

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
