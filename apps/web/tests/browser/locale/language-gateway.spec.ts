import { expect, test } from '../fixtures';

test('根语言网关优先使用合法的本地显式选择', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pressay.site-locale', 'zh-hant'));
  await page.goto('/');

  await expect(page).toHaveURL(/\/zh-hant\/$/u);
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant-TW');
});

for (const [language, prefix] of [
  ['zha', 'en'],
  ['zh-Hans-HK', 'zh-hans'],
  ['zh-Hant-CN', 'zh-hant'],
  ['yue-Hant-HK', 'zh-hant'],
  ['cmn-Hans', 'zh-hans'],
] as const) {
  test(`根语言网关按 BCP 47 把 ${language} 归一到 ${prefix}`, async ({ page }) => {
    await page.addInitScript((browserLanguage) => {
      Object.defineProperty(navigator, 'languages', {
        configurable: true,
        value: [browserLanguage],
      });
      Object.defineProperty(navigator, 'language', {
        configurable: true,
        value: browserLanguage,
      });
    }, language);
    await page.goto('/');

    await expect(page).toHaveURL(new RegExp(`/${prefix}/$`, 'u'));
  });
}

test.describe('底部语言选择器', () => {
  test.use({ locale: 'en-US', reducedMotion: 'reduce' });

  for (const width of [1440, 320]) {
    test(`${width}px 帮助页语言菜单向上展开，选择繁体中文留在帮助页，根路径沿用选择直到改回跟随系统`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 760 });
      await page.goto('/zh-hans/help/');
      await expect(page.locator('header [data-language-trigger]')).toHaveCount(0);
      const language = page.locator('footer .footer-baseline [data-language-trigger]');
      await expect(language).toHaveText('简体中文');
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await language.click();
      const menu = page.locator('[data-language-menu]');
      await expect(menu).toBeInViewport({ ratio: 1 });
      const button = (await language.boundingBox())!;
      const popup = (await menu.boundingBox())!;
      expect(popup.y + popup.height).toBeLessThanOrEqual(button.y);
      await expect(menu.getByRole('menuitem')).toHaveText([
        '跟随系统（English）',
        'English',
        '简体中文',
        '繁體中文',
      ]);
      await menu.getByRole('menuitem', { name: '繁體中文', exact: true }).click();
      await expect(page).toHaveURL(/\/zh-hant\/help\/$/u);
      await expect(language).toHaveText('繁體中文');
      await page.goto('/');
      await expect(page).toHaveURL(/\/zh-hant\/$/u);
      await language.click();
      await menu.locator('[data-follow-system]').click();
      await expect(page).toHaveURL(/\/en\/$/u);
      await expect(language).toHaveText('English');
      expect(await page.evaluate(() => localStorage.getItem('pressay.site-locale'))).toBeNull();
    });
  }

  test('无完整页脚的 404 页只在正文下方显示一个语言入口，切换后仍为 404 页', async ({ page }) => {
    await page.goto('/en/404/');
    await expect(page.locator('footer')).toHaveCount(0);
    const language = page.locator('[data-language-trigger]');
    await expect(language).toHaveCount(1);
    const main = (await page.locator('main').boundingBox())!;
    expect((await language.boundingBox())!.y).toBeGreaterThanOrEqual(main.y + main.height);
    await language.click();
    await page.getByRole('menuitem', { name: '简体中文', exact: true }).click();
    await expect(page).toHaveURL(/\/zh-hans\/404\/$/u);
    await expect(language).toHaveText('简体中文');
  });
});
