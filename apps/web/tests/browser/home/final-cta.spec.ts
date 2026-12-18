import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 1280, 768, 580, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${locale} ${width}px ${colorScheme} 页尾下载入口与首屏同步，四个平台链接与双设备插图不溢出`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 994 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        const section = page.locator('#devices #download-cta');
        await section.scrollIntoViewIfNeeded();
        await expect(section.locator('h2')).not.toHaveText(
          await page.locator('main h1').innerText(),
        );
        const hint = section.locator('[data-device-hint]');
        await expect(hint).not.toBeEmpty();
        if (width <= 580 && locale !== 'en') {
          const clauses = hint.locator('span');
          await expect(clauses).toHaveCount(2);
          await expect(clauses.last()).toHaveText(/^手[机機]/u);
          const lines = await clauses.evaluateAll((nodes) =>
            nodes.map((node) => node.getBoundingClientRect()),
          );
          expect(lines[0]!.bottom).toBeCloseTo(lines[1]!.top, 1);
        }
        await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(section.locator('.cta-download')).toHaveClass(/site-ink-action/);

        const button = section.locator('.cta-download');
        await expect(button).toHaveAttribute('href', `/${locale}/download/`);
        await expect(button).toBeVisible();
        await expect(button).toBeInViewport({ ratio: 1 });
        await expect(page.locator('header [data-mac-download]')).toBeHidden();
        await expect(button).toHaveText(
          await page.locator('.home-hero .hero-download').innerText(),
        );
        const platforms = section.locator('nav a');
        await expect(platforms).toHaveText(['macOS', 'Windows', 'iOS', 'Android']);
        for (const [i, id] of ['macos', 'windows', 'ios', 'android'].entries()) {
          await expect(platforms.nth(i)).toHaveCSS('text-decoration-line', 'underline');
          await expect(platforms.nth(i)).toHaveAttribute('href', `/${locale}/download/#${id}`);
        }

        const layout = await section.evaluate((node) => {
          const outer = node.getBoundingClientRect();
          const content = node.querySelector('.device-layout')!.getBoundingClientRect();
          const text = node.querySelector('.devices-copy')!.getBoundingClientRect();
          const art = node.querySelector('.device-art')!.getBoundingClientRect();
          const computer = node.querySelector('.download-computer')!.getBoundingClientRect();
          const phone = node.querySelector('.download-phone')!.getBoundingClientRect();
          const title = node.querySelector('h2')!.getBoundingClientRect();
          const copy = node.querySelector('p')!.getBoundingClientRect();
          const cta = node.querySelector('.cta-download')!.getBoundingClientRect();
          const links = [...node.querySelectorAll('nav a')].map((a) => a.getBoundingClientRect());

          return {
            height: outer.height,
            top: content.top - outer.top,
            bottom: outer.bottom - content.bottom,
            overflow: node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth,
            titleBeforeCopy: title.bottom < copy.top,
            copyBeforeCta: copy.bottom < cta.top,
            linksBelowCta: links.every((link) => link.top > cta.bottom),
            ctaAligned:
              innerWidth <= 900
                ? Math.abs((cta.left + cta.right - outer.left - outer.right) / 2) < 1
                : Math.abs(cta.left - title.left) < 1,
            artAligned:
              innerWidth <= 900
                ? art.bottom < text.top &&
                  Math.abs(art.left + art.right - outer.left - outer.right) < 2
                : art.left > text.right &&
                  Math.abs(art.top + art.bottom - text.top - text.bottom) < 2,
            capsuleGap:
              node.querySelector('.download-computer image')!.getBoundingClientRect().bottom -
              node.querySelector('.download-computer g')!.getBoundingClientRect().bottom,
            groupedDevices:
              phone.top > computer.top &&
              phone.left > computer.left &&
              phone.left < computer.right &&
              phone.right > computer.right &&
              phone.bottom > computer.bottom &&
              phone.width > 0 &&
              computer.width > phone.width,
            inside: [title, copy, cta, computer, phone, ...links].every(
              (rect) =>
                rect.left >= outer.left &&
                rect.right <= outer.right &&
                rect.top >= outer.top &&
                rect.bottom <= outer.bottom,
            ),
            linkTops: links.map((link) => link.top),
            minTarget: Math.min(cta.height, ...links.map((link) => link.height)),
          };
        });

        expect(layout.top).toBe(0);
        expect(layout.bottom).toBeCloseTo(width <= 900 ? 60 : 156, 0);
        expect(layout.height).toBeLessThan(520);
        expect(layout.overflow).toBe(false);
        expect(layout.titleBeforeCopy).toBe(true);
        expect(layout.copyBeforeCta).toBe(true);
        expect(layout.ctaAligned).toBe(true);
        expect(layout.artAligned).toBe(true);
        expect(layout.groupedDevices).toBe(true);
        expect(layout.capsuleGap).toBeGreaterThan(0);
        expect(layout.capsuleGap).toBeLessThan(6);
        expect(layout.linksBelowCta).toBe(true);
        expect(layout.inside).toBe(true);
        expect(new Set(layout.linkTops).size).toBe(1);
        expect(layout.minTarget).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (locale === 'zh-hans' && [1728, 390].includes(width)) {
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
  test(`滚至页尾时下载入口不重复，顶栏、下载区和页脚对齐 ${width} × ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const locale of ['zh-hans', 'en', 'zh-hant']) {
      await page.goto(`/${locale}/`);
      await page.evaluate(async () => {
        await document.fonts.ready;
        scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
      });
      const header = page.locator('header.site-header');
      const sticky = header.locator('[data-mac-download]');
      const cta = page.locator('.cta-download');
      await expect(header).toHaveAttribute('data-scrolled', '');
      await expect(cta).toBeInViewport({ ratio: 1 });
      await expect(sticky).toBeHidden();
      const bar = (await header.boundingBox())!;
      const footer = (await page.locator('.footer-content').boundingBox())!;
      const device = (await page.locator('.device-layout').boundingBox())!;
      const section = (await page.locator('#download-cta').boundingBox())!;
      const footerGap = section.y + section.height - device.y - device.height;
      expect(footerGap).toBeCloseTo(
        width <= 900 ? 60 : Math.min(156, Math.max(86, 0.3 * height - 130)),
        0,
      );
      const groups = page.locator('footer section');
      await expect(groups).toHaveCount(4);
      const groupTops = await groups.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().top),
      );
      expect(new Set(groupTops).size).toBe(width > 670 ? 1 : 2);
      expect(device.x).toBeCloseTo(footer.x, 1);
      expect(device.width).toBeCloseTo(footer.width, 1);
      if (width === 390) {
        const linkHeights = await groups
          .locator('a')
          .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
        expect(Math.min(...linkHeights)).toBeGreaterThanOrEqual(44);
        expect(device.y + (await page.locator('.device-art').boundingBox())!.height).toBeLessThan(
          bar.height - 6,
        );
        expect((await page.locator('#cta-title').boundingBox())!.y).toBeGreaterThan(
          bar.height + 12,
        );
      }
      if (width >= 1080) {
        expect(device.x).toBeCloseTo(
          (await header.locator('.site-header-bar').boundingBox())!.x,
          1,
        );
        expect(device.y - bar.height).toBeGreaterThan(20);
        expect(device.y - bar.height).toBeLessThan(110);
        await expect(page.locator('#cta-title')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('.device-art')).toBeInViewport({ ratio: 1 });
      }
      await page.locator('#modes').evaluate((node) => node.scrollIntoView({ behavior: 'instant' }));
      await expect(sticky).toBeVisible();
      expect(await header.boundingBox()).toEqual(bar);
    }
  });
}
