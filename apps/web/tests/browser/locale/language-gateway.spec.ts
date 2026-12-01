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
