import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';

async function checkTheme(page: Page, scheme: 'light' | 'dark') {
  const dark = scheme === 'dark';
  await expect(page.locator('html.dark')).toHaveCount(dark ? 1 : 0);
  const colors = await page.evaluate(() => {
    const swatch = document.createElement('div');
    document.body.append(swatch);
    const token = (name: string) => {
      swatch.style.backgroundColor = 'var(--' + name + ')';
      return getComputedStyle(swatch).backgroundColor;
    };
    const result = {
      background: token('background'),
      surface: token('surface'),
      foreground: token('foreground'),
      surfaceForeground: token('surface-foreground'),
      muted: token('muted'),
    };
    swatch.remove();
    return result;
  });
  expect(colors.background).not.toBe(colors.surface);
  await expect(page.locator('body')).toHaveCSS(
    'background-color',
    dark ? colors.background : colors.surface,
  );
  await expect(page.locator('.reply-landscape')).toHaveCSS('opacity', dark ? '0.74' : '1');
  await expect(page.locator('#privacy')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  for (const [kind, color, weight] of [
    ['audio', colors.foreground, '2px'],
    ['context', colors.muted, '1px'],
  ]) {
    const leg = page.locator(`[data-transfer="${kind}"]`);
    await expect(leg.locator(':scope > span')).toHaveCSS('color', color);
    await expect(leg.locator('i')).toHaveCSS('background-color', color);
    await expect(leg.locator('i')).toHaveCSS('height', weight);
  }
  for (const wave of await page.locator('.route-sound').all()) {
    await expect(wave).toHaveCSS('stroke', colors.foreground);
  }
  await expect(page.locator('#open-source')).toHaveCSS(
    'background-color',
    dark ? colors.surface : colors.background,
  );
  await expect(page.locator('.mark-study svg path')).toHaveCSS('fill', colors.foreground);
  await expect(page.locator('.mark-study g[fill] circle').first()).toHaveCSS(
    'stroke',
    colors.muted,
  );
  await expect(page.locator('.mode-stage')).toHaveCSS(
    'background-blend-mode',
    dark ? 'multiply' : 'normal',
  );
  for (const selector of ['.hero-download', '.final-cta .cta-download']) {
    await expect(page.locator(selector)).toHaveCSS('background-color', colors.foreground);
  }
  await expect(page.locator('.reply-send')).toHaveCSS('background-color', colors.surfaceForeground);
  await expect(page.locator('.reply-send')).toHaveCSS('color', colors.surface);
  for (const wave of await page.locator('.reply-caption .waveform, .scene-label .waveform').all()) {
    await expect(wave).toHaveCSS('color', colors.surfaceForeground);
  }
  const carets = await page.evaluate(() => [
    getComputedStyle(document.querySelector('.reply-placeholder')!, '::before')
      .borderInlineStartColor,
    getComputedStyle(document.querySelector('.reply-answer')!, '::after').borderInlineStartColor,
    ...Array.from(
      document.querySelectorAll('.scene-result p:last-child'),
      (el) => getComputedStyle(el, '::after').borderInlineEndColor,
    ),
  ]);
  expect(carets).toEqual(Array(5).fill(colors.surfaceForeground));
  for (const selector of [
    '.reply-source',
    '.reply-input',
    '.scene-speech:visible',
    '.scene-draft:visible',
  ]) {
    await expect(page.locator(selector)).toHaveCSS('background-color', colors.surface);
  }
}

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
        await expect(image).toHaveCSS('object-fit', 'cover');
        await expect(image).toHaveCSS('mask-image', /linear-gradient/u);
        await expect(page.locator('.mode-stage')).toHaveCSS('background-image', /shore\.webp/u);
        await expect(page.locator('.mode-stage')).toHaveCSS('background-size', 'cover');
        await expect(page.locator('.mode-stage')).toHaveCSS(
          'border-radius',
          width === 390 ? '16px' : '22px',
        );
        await expect(page.locator('#privacy .route-node')).toHaveCount(3);
        await expect(page.locator('.mark-study')).toBeVisible();
        for (const selector of ['.home-hero', '#privacy', '#open-source', '#devices']) {
          const section = page.locator(selector);
          await expect(section).toHaveCSS('background-image', 'none');
          expect((await section.boundingBox())!.width).toBe(width);
        }
        await expect(
          page.locator(
            '.signal, .privacy-lock, .closing-wave, .privacy-points, .app-marquee-window',
          ),
        ).toHaveCount(0);
        await checkTheme(page, scheme);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (locale === 'zh-hans') {
          for (const [name, selector] of [
            ['hero', '.home-hero'],
            ['privacy', '#privacy'],
            ['open-source', '#open-source'],
            ['examples', '.mode-stage'],
            ['download', '#devices'],
          ] as const) {
            await page.locator(selector).screenshot({
              path: testInfo.outputPath(`${name}.png`),
              style: '.site-header { visibility: hidden !important; }',
            });
          }
        }
        const next = scheme === 'light' ? 'dark' : 'light';
        await page.emulateMedia({ colorScheme: next });
        await checkTheme(page, next);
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

test('山景上的声波只在悬停时响应，减少动态效果下静止，下载入口保持不变', async ({ page }) => {
  await page.setViewportSize({ width: 1728, height: 990 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/');
  const play = page.locator('.reply-play');
  const wave = play.locator('.waveform i').first();
  const landscape = page.locator('.reply-landscape');
  const download = page.locator('.hero-download');
  await expect(download).toHaveAttribute('href', '/zh-hans/download/');
  await expect(wave).toHaveCSS('animation-name', 'none');
  const initial = await landscape.boundingBox();
  await play.hover();
  await expect(wave).toHaveCSS('animation-name', 'home-voice');
  await page.mouse.move(1, 1);
  await expect(wave).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await play.hover();
  await expect(wave).toHaveCSS('animation-name', 'none');
  await expect(play).toHaveAttribute('aria-expanded', 'false');
  expect(await landscape.boundingBox()).toEqual(initial);
  await expect(download).toHaveAttribute('href', '/zh-hans/download/');
  await expect(page.locator('.final-cta .other-platforms')).toHaveAttribute(
    'href',
    '/zh-hans/download/',
  );
});
