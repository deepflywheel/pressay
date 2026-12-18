import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 1440, 901, 900, 768, 390, 380, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${locale} ${width}px ${colorScheme} 助手链接携带预填问题，文案和跳转目标不被遮挡`, async ({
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
        await expect(section.locator('#assistant-title')).toBeVisible();
        await expect(section.locator('.assistant-links')).toHaveAttribute(
          'title',
          await section.locator('#assistant-hint').innerText(),
        );
        for (const link of await links.all()) {
          await expect(link).toHaveAttribute('target', '_blank');
          await expect(link).toHaveAttribute('aria-describedby', 'assistant-hint');
          await expect(link).toHaveAccessibleDescription(
            await section.locator('#assistant-hint').innerText(),
          );
          await expect(link.locator('svg')).toHaveAttribute('aria-hidden', 'true');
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
            columns: buttons.map((a) => Math.round(a.left + a.width / 2)),
            overflow: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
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

        expect(width <= 900 ? layout.stacked : layout.sideBySide).toBe(true);
        expect(layout.fits).toBe(true);
        expect(new Set(layout.columns).size).toBe(width <= 379 ? 2 : 4);
        expect(new Set(layout.tops).size).toBe(width <= 379 ? 2 : 1);
        expect(Math.min(...layout.heights)).toBeGreaterThanOrEqual(44);
        expect(new Set(layout.heights).size).toBe(1);
        expect(Math.max(...layout.tops) - Math.min(...layout.tops)).toBeLessThanOrEqual(44);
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
