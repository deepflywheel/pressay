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
      const header = page.locator('.site-header');
      const headerColor = await header.evaluate((el) => getComputedStyle(el).backgroundColor);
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
      await expect(privacy.locator('.privacy-reason strong')).toHaveText(
        locale === 'en' ? 'It bypasses Pressay’s servers.' : routing,
      );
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
      if (width < 768) {
        await expect(header).toHaveAttribute('data-scrolled');
        await expect(header).toHaveCSS('background-color', headerColor);
      }
      await expect
        .poll(async () => Math.round((await privacy.boundingBox())!.y))
        .toBe(Math.round((await header.boundingBox())!.height));
      const routeParts = await privacy.locator('.dictation-route > div').evaluateAll(
        (items, vertical) =>
          items.map((item) => {
            const rect = item.getBoundingClientRect();
            return vertical ? [rect.top, rect.bottom] : [rect.left, rect.right];
          }),
        width < 700,
      );
      expect(routeParts).toHaveLength(5);
      const captions = privacy.locator('.route-node small');
      await expect(captions).toHaveCount(3);
      for (const caption of await captions.all()) await expect(caption).toBeVisible();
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
        /两家服务都可用时|兩家服務都可用時|When both services are available/u,
      );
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

for (const [width, direction] of [
  [1440, '先向左传音频，再向右传文字'],
  [390, '先向上传音频，再向下传文字'],
] as const) {
  test(`${width}px 允许动效时，口述图从设备出发，${direction}，停顿后重新循环`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/zh-hans/#privacy');
    const route = page.locator('.dictation-route');
    await expect(route).toHaveAttribute('data-in-view');
    const packets = route.locator('.route-packet');
    await expect(packets).toHaveCount(2);
    for (const packet of await packets.all()) {
      await expect(packet).toHaveCSS('animation-play-state', 'running');
      await expect(packet).toHaveCSS('animation-duration', '5.6s');
      await expect(packet).toHaveCSS('animation-iteration-count', 'infinite');
    }

    // Seek both paused animations on the same clock. The sign is the side of
    // the rendered arrow midpoint (left/up negative); null means invisible.
    const [audio, text] = await packets.evaluateAll((items, vertical) => {
      const center = (node: Element) => {
        const box = node.getBoundingClientRect();
        return vertical ? box.top + box.height / 2 : box.left + box.width / 2;
      };
      return items.map((item) => {
        const animation = item.getAnimations()[0]!;
        animation.pause();
        const midpoint = center(item.closest('i')!);
        return [600, 1600, 2950, 3950, 5100, 6200].map((ms) => {
          animation.currentTime = ms;
          if (Number(getComputedStyle(item).opacity) === 0) return null;
          return Math.sign(center(item) - midpoint);
        });
      });
    }, width < 700);
    expect(audio).toEqual([1, -1, null, null, null, 1]);
    expect(text).toEqual([null, null, -1, 1, null, null]);
  });
}

test('口述图自动播放且无控制按钮，离屏停止、重入恢复，减弱动态效果时保留静态路径', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/#privacy');
  const route = page.locator('.dictation-route');
  await expect(page.locator('#privacy button')).toHaveCount(0);
  const states = () =>
    route
      .locator('.route-packet')
      .evaluateAll((items) =>
        items.flatMap((packet) => packet.getAnimations().map((animation) => animation.playState)),
      );
  await expect.poll(states).toEqual(['running', 'running']);
  await page.locator('#devices').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await expect.poll(states).toEqual([]);
  await route.scrollIntoViewIfNeeded();
  await expect.poll(states).toEqual(['running', 'running']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(states).toEqual([]);
  for (const kind of ['audio', 'context']) {
    await expect(route.locator(`[data-transfer="${kind}"] i`)).toBeVisible();
  }
});
