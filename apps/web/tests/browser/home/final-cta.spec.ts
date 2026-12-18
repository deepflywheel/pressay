import { LOCALES } from '../../support/site';
import { expect, test } from '../fixtures';

for (const { prefix } of LOCALES) {
  for (const width of [1728, 1280, 768, 580, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${prefix} ${width}px ${colorScheme} 页尾仅保留居中的下载和其他平台入口，主按钮与首屏一致且不溢出`, async ({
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

  test(`${prefix} 页脚键盘展开条款与政策后可读到四项同语言链接，按 Escape 返回触发器`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/${prefix}/`);
    const trigger = page.locator('footer [data-policy-menu]');
    await expect(trigger).toBeEnabled();
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    const links = menu.getByRole('menuitem');
    await expect(links).toHaveCount(4);
    for (const [index, slug] of ['trust', 'terms', 'cookies', 'refund'].entries()) {
      await expect(links.nth(index)).toHaveAttribute('href', `/${prefix}/${slug}/`);
      await expect(links.nth(index)).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await links.last().click();
    await expect(page).toHaveURL(new RegExp(`/${prefix}/refund/$`, 'u'));
  });

  test(`${prefix} 禁用 JavaScript 时页脚直接显示可用的安全、条款、Cookie 与退款链接`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      viewport: { width: 320, height: 640 },
    });
    try {
      const page = await context.newPage();
      await page.goto(`/${prefix}/`);
      await expect(page.locator('footer [data-policy-menu]')).toBeHidden();
      for (const slug of ['trust', 'privacy', 'terms', 'cookies', 'refund']) {
        await expect(page.locator(`footer a[href="/${prefix}/${slug}/"]`)).toBeVisible();
      }
      await page.locator('footer a[href$="/terms/"]').click();
      await expect(page).toHaveURL(new RegExp(`/${prefix}/terms/$`, 'u'));
    } finally {
      await context.close();
    }
  });
}

for (const [width, height] of [
  [1728, 935],
  [1440, 900],
  [1366, 768],
  [1280, 720],
  [390, 844],
] as const) {
  test(`滚到页尾后收起重复下载入口，收尾区与页脚占满顶栏下方；再回到功能区恢复入口 ${width} × ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const { prefix } of LOCALES) {
      await page.goto(`/${prefix}/`);
      await page.evaluate(async () => {
        await document.fonts.ready;
        scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
      });
      const header = page.locator('header.site-header');
      const sticky = header.locator('[data-mac-download]');
      await expect(header).toHaveAttribute('data-scrolled', '');
      await expect(page.locator('.cta-download')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#cta-title')).toBeInViewport({ ratio: 1 });
      await expect(sticky).toBeHidden();
      const bar = (await header.boundingBox())!;
      const footer = (await page.locator('.footer-content').boundingBox())!;
      const section = (await page.locator('#download-cta').boundingBox())!;
      // The document can land on a fractional CSS pixel when the browser rounds scrollY.
      expect(Math.abs(section.y - bar.height)).toBeLessThanOrEqual(0.5);
      expect(section.y + section.height).toBeCloseTo(footer.y, 1);
      expect(bar.height + section.height + footer.height).toBeCloseTo(height, 1);

      const links = page.locator('footer a:visible, footer button:visible');
      await expect(links).toHaveCount(5);
      const targets = await links.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect()),
      );
      expect(Math.min(...targets.map((target) => target.height))).toBeGreaterThanOrEqual(44);
      expect(new Set(targets.map((target) => Math.round(target.y))).size).toBe(
        width === 390 ? 2 : 1,
      );
      if (width >= 1080) {
        const headerContent = (await header.locator('.site-header-bar').boundingBox())!;
        expect(footer.x).toBeCloseTo(headerContent.x, 1);
        expect(footer.width).toBeCloseTo(headerContent.width, 1);
      }
      await page.locator('#modes').evaluate((node) => node.scrollIntoView({ behavior: 'instant' }));
      await expect(sticky).toBeVisible();
      expect(await header.boundingBox()).toEqual(bar);
    }
  });
}
