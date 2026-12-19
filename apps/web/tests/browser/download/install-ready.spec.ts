import { LOCALES } from '../../support/site';
import { expect, test } from '../fixtures';

test.use({ javaScriptEnabled: false });

for (const { prefix } of LOCALES) {
  for (const [platform, path, count] of [
    ['macOS', 'download/ready', 3],
    ['Windows', 'download/windows/ready', 2],
  ] as const) {
    test(`${prefix} ${platform} 无脚本安装页从宽屏转到窄屏后步骤依次纵排，文件名与重试链接一致，帮助入口并列`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/${prefix}/${path}/`);
      await expect(page.locator('.install-platform')).toContainText(platform);
      const shots = page.locator('.install-shot');
      await expect(shots).toHaveCount(count);
      const positions = () =>
        shots.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
      const wide = await positions();
      expect(wide.every((y) => y === wide[0])).toBe(true);

      await page.setViewportSize({ width: 320, height: 640 });
      await page.evaluate(() => document.fonts.ready);
      const narrow = await positions();
      expect(narrow.every((y, index) => !index || y > narrow[index - 1]!)).toBe(true);
      const retry = page.locator('[data-download-file]');
      const help = page.locator(`.install-ready-retry a[href="/${prefix}/help/"]`);
      await expect(retry).toBeVisible();
      await expect(help).toBeVisible();
      expect((await retry.boundingBox())!.y).toBe((await help.boundingBox())!.y);
      const file = (await retry.getAttribute('href'))!.split('/').pop()!;
      const caption = page.locator('.install-ready-caption').first();
      await expect(caption).toContainText(file);
      expect(await caption.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  }
}
