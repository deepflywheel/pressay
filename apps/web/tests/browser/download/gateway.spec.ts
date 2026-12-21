import { expect, test } from '../fixtures';

test.use({ viewport: { width: 320, height: 568 }, locale: 'zh-CN' });

for (const [device, icon, caption, store] of [
  ['iPhone', 'apple-logo', '加入测试版', 'TestFlight'],
  ['Android', 'google-play', 'GET IT ON', 'Google Play'],
] as const) {
  test(`${device} 扫码跳转受阻后只保留对应商店入口，图标准确，说明和商店名分行显示`, async ({
    page,
  }) => {
    await page.addInitScript((platform) => {
      Object.defineProperty(navigator, 'userAgent', { value: platform });
    }, device);
    const redirects: string[] = [];
    await page.route('https://**/*', async (route) => {
      redirects.push(route.request().url());
      await route.fulfill({ status: 204 });
    });
    await page.goto('/get/');
    const link = page.locator('nav a:visible');
    await expect(link).toHaveCount(1);
    await expect(link).toBeInViewport({ ratio: 1 });
    await expect(link.locator('img')).toHaveAttribute('src', `/platform-icons/${icon}.svg`);
    await expect
      .poll(() => link.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    const href = await link.getAttribute('href');
    await expect.poll(() => redirects).toEqual([href]);
    const top = (await link.getByText(caption, { exact: true }).boundingBox())!;
    const bottom = (await link.getByText(store, { exact: true }).boundingBox())!;
    expect(top.y + top.height).toBeLessThanOrEqual(bottom.y);
  });
}

test.describe('无脚本入口', () => {
  test.use({ javaScriptEnabled: false });

  test('窄屏禁用脚本时能从扫码页进入所有下载，三语链接指向同一下载页且没有横向溢出', async ({
    page,
  }) => {
    await page.goto('/get/');
    await expect(page.locator('nav a:visible')).toHaveCount(3);
    await page.locator('[data-store="all"]').click();
    for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
      await expect(page.locator(`nav a[href="/${prefix}/download/"]`)).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
});
