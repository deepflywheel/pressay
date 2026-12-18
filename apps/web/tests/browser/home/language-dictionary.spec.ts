import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 768, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${locale} ${width}px ${colorScheme} 混合语言与个人词典突出专名修正且两栏可自适应排列`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        const examples = page.locator('.language-grid article');
        await expect(examples).toHaveCount(2);
        const first = (await examples.first().boundingBox())!;
        const last = (await examples.last().boundingBox())!;
        if (width > 700) {
          expect(first.y).toBeCloseTo(last.y, 1);
          expect(first.height).toBeCloseTo(last.height, 1);
          expect(first.x + first.width).toBeLessThan(last.x);
        } else expect(first.y + first.height).toBeLessThan(last.y);
        await expect(examples.locator('h3 + .phrase + p, h3 + .example + p')).toHaveCount(2);
        await expect(examples.locator('.phrase em')).toHaveCount(2);
        await expect(examples.locator('.fix span')).toHaveText(locale === 'en' ? 'chase' : '小鹿');
        await expect(examples.locator('.fix span')).toHaveCSS(
          'text-decoration-line',
          'line-through',
        );
        const name = locale === 'en' ? 'Chase' : locale === 'zh-hans' ? '小陆' : '小陸';
        await expect(examples.locator('.example .fix em')).toHaveText(name);
        await expect(examples.locator('button,input,a')).toHaveCount(0);
        for (const node of await examples.locator('h3,p,.phrase,.example,svg').all()) {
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
