import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';

const sceneSelectors = [
  '.speed-panels',
  '.app-scene',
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
        await expect(page.locator('.cleanup-scene')).toHaveCSS(
          'background-image',
          /^radial-gradient\(.+\), linear-gradient\(.+\)$/,
        );
        for (const card of await page.locator('.language-grid article').all())
          await expect(card).toHaveCSS('background-image', /^linear-gradient/);
        for (const selector of sceneSelectors) {
          for (const canvas of await page.locator(selector).all()) {
            const backdrop = canvas.locator(':scope > .scene-backdrop');
            await expect(backdrop, selector).toHaveCSS(
              'background-color',
              scheme === 'light' && selector !== '.privacy-section'
                ? 'oklch(0.9702 0.01 273.85)'
                : background,
            );
            await expect(backdrop, selector).toHaveCSS(
              'background-image',
              selector !== '.privacy-section'
                ? /^radial-gradient\(.+\), linear-gradient\(.+\)$/
                : 'none',
            );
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
            ['dictation', '.cleanup-pages'],
            ['translation', '#translation'],
          ] as const) {
            await page.locator(selector).screenshot({
              path: testInfo.outputPath(`${name}.png`),
              style: '.site-header { visibility: hidden !important; }',
            });
          }
        }
        await page.emulateMedia({ colorScheme: scheme === 'light' ? 'dark' : 'light' });

        await expect(page.locator('.speed-panels .scene-backdrop')).toHaveCSS(
          'background-color',
          scheme === 'light' ? 'oklch(0.257 0.015 273.85)' : 'oklch(0.9702 0.01 273.85)',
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

test('App rows slow down on hover without losing the loop or changing download links', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1728, height: 990 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/');
  const section = page.locator('#everywhere');
  const scene = section.locator('.app-scene');
  await scene.scrollIntoViewIfNeeded();
  await expect(scene).toHaveAttribute('data-marquee-playing', 'true');
  await expect(section.locator('.platform-list a')).toHaveCount(4);
  const rows = scene.locator('.app-marquee-track');
  await expect(rows.first()).toHaveCSS('animation-duration', '64s');
  await expect(rows.last()).toHaveCSS('animation-duration', '76s');
  for (const row of await rows.all()) {
    const groups = row.locator('.app-marquee-group');
    await expect(groups).toHaveCount(3);
    const second = (await groups.nth(1).boundingBox())!;
    const third = (await groups.last().boundingBox())!;
    expect(third.width).toBeCloseTo(second.width, 0);
    expect(second.width + third.width).toBeGreaterThanOrEqual((await scene.boundingBox())!.width);
  }
  const rates = () =>
    rows.evaluateAll((nodes) =>
      nodes.map((node) => Number(node.getAnimations()[0]?.playbackRate.toFixed(2))),
    );
  await scene.hover();
  await expect.poll(rates).toEqual([0.23, 0.23]);
  await page.mouse.move(1, 1);
  await expect.poll(rates).toEqual([1, 1]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(scene).toHaveAttribute('data-marquee-playing', 'false');
  await expect(rows.first()).toHaveCSS('animation-name', 'none');
});
