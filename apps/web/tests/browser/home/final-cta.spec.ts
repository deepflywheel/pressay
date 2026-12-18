import { LOCALES } from '../../support/site';
import { expect, test } from '../fixtures';

for (const { prefix } of LOCALES) {
  for (const width of [1728, 1280, 768, 580, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${prefix} ${width}px ${colorScheme} 页尾以远山和操作提示衔接居中的下载和其他平台入口，主按钮与首屏一致且不溢出`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 994 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${prefix}/`);
        await page.evaluate(() => document.fonts.ready);
        const section = page.locator('#devices #download-cta');
        await section.scrollIntoViewIfNeeded();
        const title = section.locator('h2');
        const button = section.locator('.cta-download');
        const other = section.locator('.other-platforms');
        await expect(title).not.toHaveText(await page.locator('main h1').innerText());
        await expect(section.locator('p')).toHaveText(/Pressay/u);
        expect(
          await page
            .locator('#devices')
            .evaluate((node) => getComputedStyle(node, '::after').backgroundImage),
        ).toContain('ridge.webp');
        await expect(section.locator('a')).toHaveCount(2);
        await expect(section.locator('.device-art, [data-device-hint], nav')).toHaveCount(0);
        await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(button).toHaveClass(/site-ink-action/);
        await expect(button).toHaveText(
          await page.locator('.home-hero .hero-download').innerText(),
        );
        await expect(other).toHaveText(prefix === 'en' ? 'Other platforms' : '其他平台');
        await expect(page.locator('header [data-mac-download]')).toBeHidden();
        for (const link of [button, other]) {
          await expect(link).toHaveAttribute('href', `/${prefix}/download/`);
          await expect(link).toBeInViewport({ ratio: 1 });
          expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
        const outer = (await section.boundingBox())!;
        const heading = (await title.boundingBox())!;
        const action = (await button.boundingBox())!;
        const secondary = (await other.boundingBox())!;
        for (const box of [heading, action, secondary]) {
          expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
          expect(box.width).toBeLessThanOrEqual(outer.width);
        }
        expect(heading.y).toBeGreaterThan(outer.y);
        expect(heading.y + heading.height).toBeLessThan(action.y);
        expect(action.y + action.height).toBeLessThan(secondary.y);
        expect(secondary.y + secondary.height).toBeLessThan(outer.y + outer.height);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (prefix === 'zh-hans' && [1728, 390].includes(width)) {
          await section.screenshot({
            path: testInfo.outputPath('final-cta.png'),
            animations: 'disabled',
          });
        }
      });
    }
  }
}

for (const [width, height] of [
  [1728, 935],
  [1440, 900],
  [1366, 768],
  [1280, 720],
  [390, 844],
] as const) {
  test(`收尾区与页脚无缝衔接，下载入口在可见位置不重复 ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const { prefix } of LOCALES) {
      await page.goto(`/${prefix}/`);
      await page.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector('#devices')!.scrollIntoView({ behavior: 'instant' });
      });
      const header = page.locator('header.site-header');
      const sticky = header.locator('[data-mac-download]');
      await expect(header).toHaveAttribute('data-scrolled', '');
      await expect(page.locator('.cta-download')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#cta-title')).toBeInViewport({ ratio: 1 });
      await expect(sticky).toBeHidden();
      const bar = (await header.boundingBox())!;
      const footer = (await page.locator('footer').boundingBox())!;
      const section = (await page.locator('#download-cta').boundingBox())!;
      // The document can land on a fractional CSS pixel when the browser rounds scrollY.
      expect(Math.abs(section.y - bar.height)).toBeLessThanOrEqual(0.5);
      expect(section.y + section.height).toBeCloseTo(footer.y, 1);
      expect(section.height + footer.height).toBeGreaterThanOrEqual(height - bar.height);
      await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
      if (width >= 1080) {
        expect((await page.locator('#cta-title').boundingBox())!.y).toBeGreaterThan(bar.height);
      }
      const action = (await page.locator('.cta-download').boundingBox())!;
      await expect(sticky).toBeVisible({ visible: action.y < bar.height });
      await expect(page.locator('.footer-baseline [data-language-trigger]')).toBeInViewport({
        ratio: 1,
      });

      const links = page.locator('footer a:visible, footer button:visible');
      await expect(links).toHaveCount(14);
      const targets = await links.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect()),
      );
      expect(Math.min(...targets.map((target) => target.height))).toBeGreaterThanOrEqual(44);
      await page.locator('#modes').evaluate((node) => node.scrollIntoView({ behavior: 'instant' }));
      await expect(sticky).toBeVisible();
      expect(await header.boundingBox()).toEqual(bar);
    }
  });
}
