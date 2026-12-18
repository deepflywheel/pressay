import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';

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
        const image = page.locator('.reply-landscape');
        await expect(image).toHaveAttribute('alt', '');
        await expect(image).toHaveAttribute('src', '/images/ridge.webp');
        await expect
          .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
          .toBeGreaterThanOrEqual(2000);
        await expect(page.locator('.mode-stage').first()).toHaveCSS(
          'background-image',
          /shore\.webp/u,
        );
        await expect(page.locator('.privacy-points li')).toHaveCount(3);
        await expect(page.locator('#privacy')).toHaveCSS('background-image', 'none');
        expect((await page.locator('#privacy').boundingBox())!.width).toBe(width);
        const apps = page.locator('.app-marquee-window');
        for (const row of await apps.locator('.app-marquee-track').all()) {
          const labels = row.locator('.app-marquee-group').first().locator('.app-tile');
          const visible = await labels.evaluateAll((tiles) => {
            const area = tiles[0]!.closest('.app-marquee-track')!.getBoundingClientRect();
            return tiles
              .map((el) => el.getBoundingClientRect())
              .filter((box) => box.y < area.bottom)
              .map(
                (box) =>
                  box.left >= area.left - 1 &&
                  box.right <= area.right + 1 &&
                  box.bottom <= area.bottom + 1,
              );
          });
          expect(visible.length).toBeGreaterThanOrEqual(2);
          expect(visible.every(Boolean)).toBe(true);
        }
        await expect(page.locator('.signal, .privacy-lock, .closing-wave')).toHaveCount(0);
        await expect(page.locator('.speed-panels .scene-backdrop')).toHaveCSS(
          'background-color',
          scheme === 'light' ? 'oklch(0.9702 0.01 273.85)' : 'oklch(0.257 0.015 273.85)',
        );
        const tokens = await page.evaluate(() => {
          const swatch = document.createElement('div');
          document.body.append(swatch);
          const colors = ['--foreground', '--surface'].map((name) => {
            swatch.style.backgroundColor = `var(${name})`;
            return getComputedStyle(swatch).backgroundColor;
          });
          swatch.remove();
          return colors;
        });
        await expect(page.locator('.final-cta .cta-download')).toHaveCSS(
          'background-color',
          tokens[0]!,
        );
        await expect(page.locator('.reply-input')).toHaveCSS('background-color', tokens[1]!);

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (locale === 'zh-hans') {
          for (const [name, selector] of [
            ['hero', '.home-hero'],
            ['speed', '#speed'],
            ['dictation', '.mode-canvas'],
            ['privacy', '#privacy'],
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

test('内页的阅读区、定价和下载保留纯色，登录与交接采用无阴影的居中单栏', async ({ page }) => {
  for (const pathname of ['login', 'desktop-login', 'login-complete']) {
    const response = await page.goto(`/en/${pathname}/`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('main .scene-backdrop')).toHaveCount(0);
    const panel = page.locator('.account-stage .account-panel');
    await expect(panel).toHaveCSS('box-shadow', 'none');
    await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    expect(
      await panel.evaluate((el) => {
        const { x, width } = el.getBoundingClientRect();
        return Math.abs(x + width / 2 - document.documentElement.clientWidth / 2);
      }),
    ).toBeLessThan(1);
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
  await expect(page.locator('.hero-platforms a')).toHaveCount(4);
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
