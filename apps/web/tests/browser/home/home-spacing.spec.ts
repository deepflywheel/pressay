import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1728, height: 1117 },
    { width: 1024, height: 1366 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
  ]) {
    test(`pressay-rf-2026-11-05-2：${locale} ${viewport.width}px 章节留白不随视口拉长`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({
        reducedMotion: 'reduce',
        colorScheme: viewport.width < 1000 ? 'dark' : 'light',
      });
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      const narrow = viewport.width <= 640;
      const gap = async (before: string, after: string) => {
        const a = (await page.locator(before).boundingBox())!;
        const b = (await page.locator(after).boundingBox())!;
        return b.y - a.y - a.height;
      };
      const expectGap = (actual: number, expected: number) =>
        expect(Math.abs(actual - expected)).toBeLessThan(2);
      expectGap(await gap('.speed-panels', '#places-title'), narrow ? 80 : 128);
      expectGap(
        await gap('#everywhere .places-details', '#dictation .mode-section-heading'),
        narrow ? 80 : 128,
      );
      expectGap(
        await gap('#dictation .mode-section-heading', '#dictation .cleanup-pages'),
        narrow ? 32 : 48,
      );
      for (const section of ['#translation', '#commands']) {
        expectGap(
          await gap(`${section} .mode-section-heading`, `${section} .feature-page:first-of-type`),
          narrow ? 32 : 48,
        );
      }
      const featureGap = narrow ? 64 : 96;
      const rows = page.locator('.cleanup-page');
      for (let index = 1; index < (await rows.count()); index++) {
        const previous = (await rows
          .nth(index - 1)
          .locator('.cleanup-scene')
          .boundingBox())!;
        const current = (await rows.nth(index).locator('.cleanup-scene').boundingBox())!;
        const stackedCopy =
          viewport.width <= 850
            ? (await rows.nth(index).locator('.cleanup-copy').boundingBox())!.height + 28
            : 0;
        expectGap(current.y - previous.y - previous.height, featureGap + stackedCopy);
      }
      const devicesPadding = await page
        .locator('#devices')
        .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
      expectGap(await gap('#devices', '.final-cta'), narrow ? 40 : 64);

      expect(await gap('#devices .devices-grid', '.final-cta')).toBeGreaterThanOrEqual(
        devicesPadding,
      );
      expectGap(await gap('.final-cta', '#ask'), narrow ? 80 : 128);

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      for (const section of [
        '#everywhere',
        '#dictation',
        '#translation',
        '#commands',
        '#privacy',
        '#devices',
        '#ask',
      ]) {
        await expect(page.locator(section)).toBeVisible();
      }
      if (locale === 'zh-hans' && [1440, 390].includes(viewport.width)) {
        await page.screenshot({
          path: testInfo.outputPath('home-spacing.png'),
          fullPage: true,
          animations: 'disabled',
        });
      }
    });
  }
}

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
    { width: 1728, height: 994 },
  ]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`单屏留白：${locale} ${viewport.width}×${viewport.height} ${colorScheme}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ reducedMotion: 'reduce', colorScheme });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        for (const selector of ['#privacy', '#devices', '.final-cta']) {
          const section = page.locator(selector);
          await section.evaluate((el) =>
            window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 96),
          );
          const box = (await section.boundingBox())!;
          expect(box.y).toBeCloseTo(96, 0);
          expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 31);
          const content = section.locator(
            selector === '#privacy'
              ? '.privacy-content'
              : selector === '#devices'
                ? '.devices-grid'
                : '.home-width',
          );
          const inner = (await content.boundingBox())!;
          expect(inner.y - box.y).toBeGreaterThanOrEqual(32);
          expect(box.y + box.height - inner.y - inner.height).toBeGreaterThanOrEqual(31);
          expect(
            Math.abs(inner.y - box.y - (box.y + box.height - inner.y - inner.height)),
          ).toBeLessThan(2);
          if (locale === 'zh-hans' && viewport.width === 1440) {
            await page.screenshot({
              path: testInfo.outputPath(`${selector.replace(/[.#]/g, '')}-${colorScheme}.png`),
              animations: 'disabled',
            });
          }
        }

        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      });
    }
  }
}
