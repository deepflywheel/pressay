import { expect, test } from '../fixtures';

const journeys = [
  ['zh-hans', '我在西门', '语音识别服务商', '不经过 Pressay 服务器。'],
  ['zh-hant', '我在西門', '語音辨識服務商', '不經過 Pressay 伺服器。'],
  ['en', 'I’m at the west gate', 'speech recognition provider', 'It bypasses Pressay’s servers.'],
] as const;

for (const [locale, reply, provider, routing] of journeys) {
  for (const [width, height] of [
    [1728, 935],
    [901, 768],
    [390, 844],
    [381, 812],
    [320, 640],
  ] as const) {
    test(`${locale} ${width}px 下载前讲清音频去向，口述示例与隐私说明相连，数据流向可查`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width, height });
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      const hero = page.locator('.home-hero');
      const route = hero.locator('.audio-route');
      const cta = hero.locator('.hero-download');
      const flow = hero.locator('.flow-link');
      for (const item of [route, cta, flow]) await expect(item).toBeInViewport({ ratio: 1 });
      await expect(route).toContainText(provider);
      await expect(route.locator('strong')).toHaveText(routing);
      const audio = (await route.boundingBox())!;
      expect(audio.y + audio.height).toBeLessThan((await cta.boundingBox())!.y);
      await expect(hero.locator('.reply-answer')).toContainText(reply);
      const privacy = page.locator('.home-hero + #privacy');
      await expect(privacy.locator('.privacy-story')).toContainText(reply);
      const lines = await privacy
        .locator('h2')
        .evaluate(
          (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
        );
      expect(lines).toBeCloseTo(2, 1);
      await expect(privacy.locator('[data-privacy-point]')).toHaveCount(3);
      const links = privacy.locator('.privacy-links a');
      await expect(links).toHaveCount(3);
      const positions = await links.evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().top),
      );
      expect(new Set(positions).size).toBe(1);
      await expect(privacy.locator('a').first()).toHaveAttribute('href', `/${locale}/trust/`);
      await flow.click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/trust/$`));
      const routes = page.locator('.trust-routes');
      await expect(routes.locator('dt')).toHaveCount(2);
      await expect(routes.locator('dd').first()).toContainText(provider);
      await expect(routes.locator('dd').last()).toContainText('Pressay');
      await expect(page.locator('#data-use')).toBeVisible();
    });
  }
}
