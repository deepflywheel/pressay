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

        await expect(links).toHaveText(
          ['ChatGPT', 'Claude', 'Perplexity', 'DeepSeek'].map(
            (name) => `${locale === 'en' ? 'Ask' : locale === 'zh-hant' ? '詢問' : '询问'} ${name}`,
          ),
        );
        await expect(section.locator('.assistant-description, #assistant-hint')).toHaveCount(0);
        await expect(section.locator('.assistant-wordmark svg')).toBeVisible();
        for (const link of await links.all()) {
          await expect(link).toHaveAttribute('target', '_blank');
          const url = new URL((await link.getAttribute('href'))!);
          expect(url.searchParams.get('q')).toContain('https://pressay.ai/');
        }
        const layout = await section.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          const buttons = [...node.querySelectorAll('a')].map((a) => a.getBoundingClientRect());
          return {
            paddingTop: style.paddingTop,
            brandExposure:
              node.querySelector('.assistant-wordmark')!.getBoundingClientRect().height /
              node.querySelector('.assistant-wordmark svg')!.getBoundingClientRect().height,
            brandTop: node.querySelector('.assistant-wordmark')!.getBoundingClientRect().top,
            buttonsBottom: Math.max(...buttons.map((a) => a.bottom)),
            brandColor: getComputedStyle(node.querySelector('.assistant-wordmark')!).color,
            brandWidth: node.querySelector('.assistant-wordmark')!.getBoundingClientRect().width,
            contentWidth:
              node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            overflow: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
            widths: buttons.map((a) => a.width),
            heights: buttons.map((a) => a.height),
            tops: buttons.map((a) => a.top),
            stacked: buttons.every((a, i) => !i || a.top >= buttons[i - 1]!.bottom),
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

        expect(layout.paddingTop).toBe(width <= 640 ? '48px' : '64px');
        expect(layout.brandExposure).toBeGreaterThanOrEqual(0.65);
        expect(layout.brandExposure).toBeLessThanOrEqual(0.7);
        expect(layout.brandTop - layout.buttonsBottom).toBeGreaterThan(16);
        expect(Math.min(...layout.heights)).toBeGreaterThanOrEqual(width <= 640 ? 52 : 56);
        expect(layout.brandColor).toBe('oklch(1 0 0)');
        expect(layout.brandWidth / layout.contentWidth).toBeCloseTo(0.88, 2);
        expect(new Set(layout.heights).size).toBe(1);
        expect(layout.overflow).toBe(false);
        expect(layout.inside).toBe(true);
        if (width <= 640) {
          expect(layout.stacked).toBe(true);
          expect(new Set(layout.widths).size).toBe(1);
        } else if (width >= 1024) expect(new Set(layout.tops).size).toBe(1);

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
