import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';

const sceneSelectors = [
  '.typing-panel',
  '.voice-panel',
  '.app-scene',
  '.cleanup-scene',
  '.language-scene',
  '.dictionary-scene',
  '.translate-field-scene',
  '.translate-screen-scene',
  '.edit-text-scene',
  '[data-scene="create"]',
  '.privacy-section',
  '.devices-scene',
  '.final-cta',
];

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1440, 390]) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-11：${locale} ${width}px ${scheme} 场景底色、边界与主题切换`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);

        await expect(page.locator('.home-hero .scene-backdrop')).toHaveCount(0);
        await expect(page.locator('.home-hero')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(page.locator('.home-hero')).toHaveCSS('border-radius', '0px');
        const background =
          scheme === 'light' ? 'oklch(0.9524 0.015 273.85)' : 'oklch(0.257 0.015 273.85)';
        for (const selector of sceneSelectors) {
          for (const canvas of await page.locator(selector).all()) {
            const backdrop = canvas.locator(':scope > .scene-backdrop');
            await expect(backdrop, selector).toHaveCSS('background-color', background);
            await expect(backdrop, selector).toHaveCSS('background-image', 'none');
            await expect(backdrop, selector).toHaveCSS('inset', '0px');
          }
        }

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (locale === 'zh-hans') {
          for (const [name, selector] of [
            ['hero', '.home-hero'],
            ['speed', '#speed'],
            ['dictation', '.cleanup-page:first-child'],
            ['translation', '#translation'],
          ] as const) {
            await page.locator(selector).screenshot({
              path: testInfo.outputPath(`${name}.png`),
              style: '.site-header { visibility: hidden !important; }',
            });
          }
        }
        await page.emulateMedia({ colorScheme: scheme === 'light' ? 'dark' : 'light' });

        await expect(page.locator('.voice-panel .scene-backdrop')).toHaveCSS(
          'background-color',
          scheme === 'light' ? 'oklch(0.257 0.015 273.85)' : 'oklch(0.9524 0.015 273.85)',
        );
      });
    }
  }
}

test('非首页的营销页头和登录外围采用相应背景，阅读与账户操作页面保留纯色', async ({ page }) => {
  for (const pathname of ['login', 'desktop-login', 'login-complete']) {
    const response = await page.goto(`/en/${pathname}/`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('main .scene-backdrop')).toHaveAttribute('aria-hidden', 'true');
  }
  for (const pathname of [
    'download',
    'download/ready',
    'download/windows/ready',
    'pricing',
    'updates',
    'help',
    'privacy',
    'data-controls',
    'terms',
    'cookies',
    'status',
  ]) {
    const response = await page.goto(`/en/${pathname}/`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('main .scene-backdrop')).toHaveCount(0);
  }
  // Wait for the authenticated billing view instead of racing its anonymous-login redirect.
  await mockBilling(page);
  const response = await page.goto('/en/billing-subscription/');

  expect(response?.status()).toBe(200);
  await expect(page.locator('[data-billing-page]')).toContainText('billing-test@example.com');
  await expect(page).toHaveURL(/\/en\/billing-subscription\/$/);
  await expect(page.locator('main .scene-backdrop')).toHaveCount(0);
});
