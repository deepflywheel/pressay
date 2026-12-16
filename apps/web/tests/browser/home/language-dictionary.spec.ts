import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 768, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-9：${locale} ${width}px ${colorScheme} 语言与词典高保真示意`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        const cards = page.locator('.language-grid article');
        await expect(cards).toHaveCount(2);
        const first = (await cards.first().boundingBox())!;
        const last = (await cards.last().boundingBox())!;
        if (width > 850) {
          expect(first.y).toBeCloseTo(last.y, 1);
          expect(first.height).toBeCloseTo(last.height, 1);
          expect(first.x + first.width).toBeLessThan(last.x);
        } else expect(first.y + first.height).toBeLessThan(last.y);
        await expect(cards.locator('.phrase em')).toHaveCount(2);
        await expect(cards.locator('.fix span')).toHaveText(locale === 'en' ? 'chase' : '小鹿');
        const name = locale === 'en' ? 'Chase' : locale === 'zh-hans' ? '小陆' : '小陸';
        await expect(cards.locator('.fix em')).toHaveText(name);
        await expect(cards.locator('.example em')).toHaveText(name);
        await expect(cards.locator('button,input,a')).toHaveCount(0);
        for (const node of await cards
          .locator('h3,p,.lingo i,.phrase,.record,.fix,.example')
          .all()) {
          expect(
            await node.evaluate((el) => {
              const outer = el.closest('article')!.getBoundingClientRect();
              const box = el.getBoundingClientRect();
              return (
                box.left >= outer.left &&
                box.right <= outer.right &&
                box.top >= outer.top &&
                box.bottom <= outer.bottom &&
                el.scrollWidth <= el.clientWidth + 1
              );
            }),
          ).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (locale === 'zh-hans' && [1728, 390].includes(width)) {
          await page.locator('.language-grid').screenshot({
            path: testInfo.outputPath('language-dictionary.png'),
            animations: 'disabled',
          });
        }
      });
    }
  }
}
