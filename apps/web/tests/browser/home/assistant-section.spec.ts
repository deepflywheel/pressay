import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 1440, 768, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`咨询区三语预填入口与自然布局：${locale} ${width}px ${colorScheme}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 994 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        const section = page.locator('#ask');
        await section.scrollIntoViewIfNeeded();
        const links = section.locator('a');

        const names = ['ChatGPT', 'Claude', 'Perplexity', 'DeepSeek'];
        await expect(links).toHaveText(names);
        const prefix = locale === 'en' ? 'Ask' : locale === 'zh-hant' ? '詢問' : '询问';
        for (const [i, name] of names.entries())
          await expect(links.nth(i)).toHaveAccessibleName(prefix + ' ' + name);
        await expect(section.locator('.assistant-copy p')).toBeVisible();
        await expect(section.locator('.assistant-chat')).toBeVisible();
        for (const link of await links.all()) {
          await expect(link).toHaveAttribute('target', '_blank');
          const url = new URL((await link.getAttribute('href'))!);
          expect(url.searchParams.get('q')).toContain('https://pressay.ai/');
        }
        const layout = await section.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const copy = node.querySelector('.assistant-copy')!.getBoundingClientRect();
          const grid = node.querySelector('.assistant-links')!.getBoundingClientRect();
          const buttons = [...node.querySelectorAll('a')].map((a) => a.getBoundingClientRect());
          return {
            stacked: copy.bottom <= grid.top,
            sideBySide: copy.right <= grid.left,
            fits: [...node.querySelectorAll('a')].every((a) => a.scrollWidth <= a.clientWidth),
            columns: buttons.map((a) => a.left),
            overflow: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
            widths: buttons.map((a) => a.width),
            heights: buttons.map((a) => a.height),
            tops: buttons.map((a) => a.top),
            inside: [...node.querySelectorAll('h2, p, a')].every((a) => {
              const r = a.getBoundingClientRect();
              return (
                r.left >= rect.left &&
                r.right <= rect.right &&
                r.top >= rect.top &&
                r.bottom <= rect.bottom
              );
            }),
          };
        });

        expect(width <= 1000 ? layout.stacked : layout.sideBySide).toBe(true);
        expect(layout.fits).toBe(true);
        expect(new Set(layout.columns).size).toBe(2);
        expect(new Set(layout.tops).size).toBe(2);
        expect(Math.max(...layout.widths) - Math.min(...layout.widths)).toBeLessThan(1);
        expect(Math.min(...layout.heights)).toBeGreaterThanOrEqual(56);
        expect(new Set(layout.heights).size).toBe(1);
        expect(layout.overflow).toBe(false);
        expect(layout.inside).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (locale === 'zh-hans')
          await section.screenshot({
            path: testInfo.outputPath('assistant.png'),
            animations: 'disabled',
          });
      });
    }
  }
}
