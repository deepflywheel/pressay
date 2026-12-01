import { expect, test } from '../fixtures';
import { darkColors, lightColors } from '../../../src/styles/discord-colors.generated';

/** The calculated color value provided by the browser may be in the format of rgb() or oklch(). This value is converted to sRGB bytes through the canvas, and then compared with the hexadecimal representation of the token packet. */
const toRgb = (hex: string): number[] =>
  [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));

for (const [scheme, colors] of [
  ['light', lightColors],
  ['dark', darkColors],
] as const) {
  test(`官网全部页面在 ${scheme} 外观下跟随系统，营销背景取同主题的那一张`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    for (const pathname of [
      '/en/',
      '/en/download/',
      '/en/download/ready/',
      '/en/download/windows/ready/',
      '/en/help/',
      '/en/pricing/',
    ]) {
      await page.goto(pathname, { waitUntil: 'domcontentloaded' });
      const resolved = await page.evaluate(() => {
        const srgb = (color: string): number[] => {
          const canvas = document.createElement('canvas');
          canvas.width = 1;
          canvas.height = 1;
          const context = canvas.getContext('2d')!;
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const root = document.documentElement;
        const body = getComputedStyle(document.body);
        return {
          light: root.classList.contains('light'),
          dark: root.classList.contains('dark'),
          bodyBackground: srgb(body.backgroundColor),
          bodyColor: srgb(body.color),
          colorScheme: getComputedStyle(root).colorScheme,
        };
      });

      // HeroUI only recognizes `dark` types: all pages are added or removed according to the system appearance `dark`, and there are no fixed light-colored pages.
      expect(resolved.light, pathname).toBe(false);
      expect(resolved.dark, pathname).toBe(scheme === 'dark');
      expect(resolved.colorScheme, pathname).toBe(scheme);
      for (const [actual, expected] of [
        [
          resolved.bodyBackground,
          toRgb(pathname.endsWith('/ready/') ? colors.surface : colors.background),
        ],
        [resolved.bodyColor, toRgb(colors.foreground)],
      ] as const) {
        actual.forEach((channel, index) =>
          expect(Math.abs(channel - expected[index]!), pathname).toBeLessThanOrEqual(1),
        );
      }
      await expect(
        page.locator(`meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`),
      ).toHaveAttribute('content', colors.background);
    }
    await page.goto('/en/', { waitUntil: 'load' });
    const backdrop = page.locator('#speed .scene-backdrop').first();

    await expect(backdrop).toHaveCSS('background-image', 'none');
    await expect(backdrop).toHaveCSS(
      'background-color',
      scheme === 'dark' ? 'oklch(0.257 0.015 273.85)' : 'oklch(0.9524 0.015 273.85)',
    );
  });
}
