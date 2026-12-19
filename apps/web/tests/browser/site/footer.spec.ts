import { HEADER } from '../../../src/content/chrome';
import { LOCALE_NATIVE_NAMES } from '../../../src/lib/site-locale';
import { LOCALES } from '../../support/site';
import { expect, test } from '../fixtures';

for (const { locale, prefix } of LOCALES) {
  for (const [width, colorScheme] of [
    [1728, 'light'],
    [1280, 'dark'],
    [921, 'light'],
    [768, 'dark'],
    [390, 'light'],
    [320, 'dark'],
  ] as const) {
    test(`${prefix} ${width}px ${colorScheme} 首页页脚对齐页头，导航与版权分层，窄屏以两列显示`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(`/${prefix}/`);
      await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo(0, document.body.scrollHeight);
      });

      const footer = page.getByRole('contentinfo');
      const header = (await page.locator('.site-header-bar').boundingBox())!;
      // Scroll offsets round to whole pixels, while the last row can end on a fractional pixel.
      const bounds = (await footer.boundingBox())!;
      expect(Math.abs(bounds.y + bounds.height - 900)).toBeLessThanOrEqual(0.5);
      const language = footer.locator('.footer-baseline [data-language-trigger]');
      await expect(footer.locator('a[href="#top"]')).toHaveCount(0);
      await expect(language).toHaveClass(/button--ghost/);
      await expect(language).toHaveAccessibleName(
        `${HEADER.language[locale]} · ${LOCALE_NATIVE_NAMES[locale]}`,
      );
      await expect(language).toHaveText(LOCALE_NATIVE_NAMES[locale]);
      await expect(language).toBeInViewport({ ratio: 1 });
      const copyright = (await footer.locator('.footer-baseline p').boundingBox())!;
      const button = (await language.boundingBox())!;
      expect(copyright.x + copyright.width).toBeLessThan(button.x);
      expect(copyright.y + copyright.height / 2).toBeCloseTo(button.y + button.height / 2, 0);
      await expect(footer.getByRole('img', { name: 'Pressay' })).toBeVisible();
      const background = await page.evaluate((scheme) => {
        const swatch = document.createElement('div');
        swatch.style.backgroundColor = scheme === 'dark' ? 'var(--surface)' : 'var(--background)';
        document.body.append(swatch);
        const color = getComputedStyle(swatch).backgroundColor;
        swatch.remove();
        return color;
      }, colorScheme);
      await expect(footer).toHaveCSS('background-color', background);
      const body = (await footer.locator('.footer-content').boundingBox())!;
      const baseline = (await footer.locator('.footer-baseline').boundingBox())!;
      expect(body.y).toBeGreaterThanOrEqual(header.height);
      expect(body.y + body.height).toBeCloseTo(baseline.y, 1);
      for (const row of [body, baseline]) {
        expect(row.x).toBeCloseTo(header.x, 1);
        expect(row.width).toBeCloseTo(header.width, 1);
      }

      const groups = await footer
        .locator('section')
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()));
      expect(groups).toHaveLength(4);
      expect(new Set(groups.map((group) => group.x)).size).toBe(width <= 390 ? 2 : 4);
      expect(new Set(groups.map((group) => group.y)).size).toBe(width <= 390 ? 2 : 1);
      const targets = await footer
        .locator('a, button')
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()));
      expect(targets).toHaveLength(14);
      for (const target of targets) {
        expect(target.height).toBeGreaterThanOrEqual(44);
        expect(target.x).toBeGreaterThanOrEqual(body.x);
        expect(target.right).toBeLessThanOrEqual(body.x + body.width);
      }
      expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (prefix === 'zh-hans' && [1728, 390].includes(width)) {
        await footer.screenshot({ path: testInfo.outputPath('footer.png') });
      }
    });
  }

  test(`${prefix} 首页按 Tab 依次访问隐私与政策链接和语言按钮，展开菜单后按 Escape 返回按钮`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/${prefix}/`);
    const language = page.locator('footer [data-language-trigger]');
    await expect(language).toBeEnabled();
    await page.locator('footer a[href$="/contact/"]').focus();
    for (const slug of ['privacy', 'terms', 'cookies', 'refund']) {
      await page.keyboard.press('Tab');
      const policy = page.locator(`footer a[href="/${prefix}/${slug}/"]`);
      await expect(policy).toBeFocused();
      await expect(policy).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press('Tab');
    await expect(language).toBeFocused();
    await page.keyboard.press('Enter');
    const menu = page.locator('[data-language-menu]');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(language).toBeFocused();
    await page.locator('footer a[href$="/refund/"]').press('Enter');
    await expect(page).toHaveURL(`/${prefix}/refund/`);
  });

  test.describe(() => {
    test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 640 } });

    test(`${prefix} 不加载脚本也能直接访问页脚的安全、隐私、条款和退款入口`, async ({ page }) => {
      await page.goto(`/${prefix}/`);
      await expect(page.locator('footer a:visible')).toHaveCount(13);
      await expect(page.locator('footer [data-language-trigger]')).toBeDisabled();
      for (const slug of ['trust', 'privacy', 'terms', 'cookies', 'refund']) {
        await expect(page.locator(`footer a[href="/${prefix}/${slug}/"]`)).toBeVisible();
      }
      await page.locator('footer a[href$="/terms/"]').click();
      await expect(page).toHaveURL(`/${prefix}/terms/`);
    });
  });
}
