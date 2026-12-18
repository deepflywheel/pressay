import { expect, test } from '../fixtures';

const journeys = [
  ['zh-hans', '我在西门', '语音识别服务商', '不经过 Pressay 服务器。'],
  ['zh-hant', '我在西門', '語音辨識服務商', '不經過 Pressay 伺服器。'],
  [
    'en',
    'I’m at the west gate',
    'speech recognition provider',
    'When you dictate, your audio bypasses Pressay’s servers.',
  ],
] as const;

for (const [locale, reply, provider, routing] of journeys) {
  for (const [width, height] of [
    [1728, 935],
    [901, 768],
    [390, 844],
    [381, 812],
    [320, 640],
  ] as const) {
    test(`${locale} ${width}px 下载前讲清音频去向，图示区分音频和文字，数据流向可查`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width, height });
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      const hero = page.locator('.home-hero');
      const route = hero.locator('.hero-lede');
      const cta = hero.locator('.hero-download');
      const flow = route.locator('[href="#privacy"]');
      for (const item of [route, cta, flow]) await expect(item).toBeInViewport({ ratio: 1 });
      await expect(flow).toContainText(routing);
      const audio = (await route.boundingBox())!;
      expect(audio.y + audio.height).toBeLessThan((await cta.boundingBox())!.y);
      await expect(hero.locator('.reply-answer')).toContainText(reply);
      const privacy = page.locator('#privacy');
      await expect(privacy.locator('.privacy-reason')).toContainText(provider);
      const lines = await privacy
        .locator('h2')
        .evaluate(
          (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
        );
      expect(Math.round(lines)).toBe(width >= 901 ? 1 : 2);
      const links = privacy.locator('a');
      await expect(links).toHaveCount(1);
      await expect(links).toHaveAttribute('href', `/${locale}/trust/`);
      await route.locator('[href="#open-source"]').click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/#open-source$`));
      await expect(page.locator('#source-title')).toBeInViewport({ ratio: 1 });
      await flow.click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/#privacy$`));
      await expect(privacy.locator('h2')).toBeInViewport({ ratio: 1 });
      await expect
        .poll(async () => Math.round((await privacy.boundingBox())!.y))
        .toBe(Math.round((await page.locator('header').first().boundingBox())!.height));
      const routeParts = await privacy.locator('.dictation-route > div').evaluateAll(
        (items, vertical) =>
          items.map((item) => {
            const rect = item.getBoundingClientRect();
            return vertical ? [rect.top, rect.bottom] : [rect.left, rect.right];
          }),
        width < 700,
      );
      expect(routeParts).toHaveLength(5);
      for (let i = 1; i < routeParts.length; i++) {
        expect(routeParts[i]![0]!).toBeGreaterThanOrEqual(routeParts[i - 1]![1]! - 1);
      }
      const directions = await privacy.locator('.route-leg i').evaluateAll((nodes) =>
        nodes.map((node) => {
          const matrix = new DOMMatrix(getComputedStyle(node).transform);
          return [Math.round(matrix.a) || 0, Math.round(matrix.b) || 0];
        }),
      );
      expect(directions).toEqual(
        width < 700
          ? [
              [0, -1],
              [0, 1],
            ]
          : [
              [-1, 0],
              [1, 0],
            ],
      );
      await expect(page.locator('#open-source a')).toHaveCount(1);
      await expect(page.locator('#open-source .source-repository')).toHaveAttribute(
        'href',
        /^https:\/\/github\.com\//u,
      );
      await links.click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/trust/$`));
      const routes = page.locator('.trust-routes');
      await expect(routes.locator('dt')).toHaveCount(2);
      await expect(routes.locator('dt').first()).toContainText(
        /识别服务商|辨識服務商|speech provider/u,
      );
      await expect(routes.locator('dd').first()).toContainText('Soniox');
      await expect(routes.locator('dd').first()).toContainText(
        /阿里云百炼|阿里雲百煉|Alibaba Cloud Model Studio/u,
      );
      await expect(routes.locator('dd').first()).toContainText(
        /不经过 Pressay|不經過 Pressay|bypasses Pressay/u,
      );
      await expect(routes.locator('dd').last()).toContainText('Pressay');
      await expect(page.locator('#data-use')).toBeVisible();
      await expect(page.locator('.technical-links a')).toHaveCount(2);
    });
  }
}
