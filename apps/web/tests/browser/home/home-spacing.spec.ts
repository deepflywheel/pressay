import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [320, 390, 640, 768, 980, 1024, 1280, 1440, 1728]) {
    test(`各章节按阅读顺序排列且不超出页面 ${locale} ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({
        reducedMotion: 'reduce',
        colorScheme: width < 1000 ? 'dark' : 'light',
      });
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      const sections = [
        '.home-hero',
        '#privacy',
        '#open-source',
        '#everywhere',
        '#modes',
        '#devices',
      ];
      const boxes = await page.locator('main > section, main > #devices').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { top, bottom, width, x } = node.getBoundingClientRect();
          return { top, bottom, width, x, id: node.id || '.home-hero' };
        }),
      );
      expect(boxes.map(({ id }) => id)).toEqual(
        sections.map((selector) => selector.replace('#', '')),
      );
      for (const [i, box] of boxes.entries()) {
        expect(box.x).toBeGreaterThanOrEqual(-1);
        expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
        const previous = boxes[i - 1];
        if (!previous) continue;
        const gap = box.top - previous.bottom;
        const spacing = box.id === 'privacy' ? 0 : Math.min(136, Math.max(76, width * 0.088));
        expect(gap).toBeCloseTo(spacing, 0);
      }
      for (const selector of [
        '#home-title',
        '.intro-copy',
        '.reply-demo',
        '.hero-platforms',
        '.privacy-content',
        '.dictation-route',
        '.source-links',
        '.hero-actions',
      ]) {
        const block = page.locator(selector);
        await expect(block).toBeVisible();
        expect(await block.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), selector).toBe(
          true,
        );
      }
      const header = page.locator('header');
      const nav = header.locator('.home-nav');
      if (width >= 1080) {
        const links = await nav
          .locator('a')
          .evaluateAll((nodes) => nodes.map((el) => el.getAttribute('href')));
        expect(links).toEqual(['#modes', '#privacy', `/${locale}/pricing/`]);
        const menu = (await nav.boundingBox())!;
        expect(menu.x + menu.width).toBeLessThan(
          (await header.locator('.header-utilities').boundingBox())!.x,
        );
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  }
  for (const colorScheme of ['dark', 'light'] as const) {
    for (const width of [390, 1280, 1440, 1728]) {
      test(`键盘播放口述演示，改口后只写入最终地点，按钮和输入框保持稳定 ${locale} ${width}px ${colorScheme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        const now = new Date('2026-12-17T12:00:00Z');
        await page.clock.install({ time: new Date(now.getTime() - 60_000) });
        await page.clock.pauseAt(now);
        await page.goto(`/${locale}/`);
        const sample = page.locator('.reply-demo');
        const button = sample.getByRole('button');
        const response = sample.locator('.reply-answer');
        const speech = sample.locator('.reply-speech');
        const capsule = sample.locator('.voice-capsule');
        await expect(button).toHaveAccessibleName(/.+/u);
        await expect(page.locator('.hero-actions .flow-link')).toHaveAttribute('href', '#privacy');
        await expect(speech).toBeVisible();
        await expect(speech.locator('s')).toHaveCount(2);
        await expect(speech.locator('s').last()).toHaveText(/南[門门]|south gate/u);
        await expect(speech.locator('s').last()).toHaveCSS('text-decoration-line', 'line-through');
        const kept = await speech.evaluate((el) =>
          [...el.children]
            .filter((part) => !part.querySelector('s'))
            .map((part) => part.textContent)
            .join(''),
        );
        expect(kept).toBe(await response.textContent());
        if (width === 390) {
          await expect(speech).toBeInViewport({ ratio: 1 });
          await expect(response).toBeInViewport({ ratio: 1 });
        }
        await sample.scrollIntoViewIfNeeded();
        await button.focus();
        await expect(response).toBeVisible();
        await expect(capsule).toBeHidden();
        const start = await sample.boundingBox();
        const field = await sample.locator('.reply-input').boundingBox();
        await page.keyboard.press('Enter');
        await expect(sample).toHaveAttribute('data-reply', 'listening');
        await expect(capsule).toBeVisible();
        await expect(response).toBeHidden();
        await expect(speech.locator('span:visible')).toHaveCount(1);
        await expect(speech.locator('s').first()).toHaveCSS('text-decoration-line', 'none');
        await page.clock.runFor(3600);
        await expect(speech.locator('span:visible')).toHaveCount(4);
        await expect(speech).toHaveText(/南[門门]|south gate/u);
        await expect(speech).toHaveText(/西[門门]|west gate/u);
        await expect(capsule.locator('i').first()).toHaveCSS('animation-name', 'none');
        expect(await sample.locator('.reply-input').boundingBox()).toEqual(field);
        await page.clock.runFor(1300);
        await expect(sample).toHaveAttribute('data-reply', 'writing');
        await page.clock.runFor(500);
        await expect(sample).toHaveAttribute('data-reply', 'complete');
        await expect(capsule).toBeHidden();
        await expect(response).toBeVisible();
        await expect(response).not.toHaveText(/南[門门]|south gate/u);
        await expect(response).toHaveText(/西[門门]|west gate/u);
        await expect(button).toBeFocused();
        await button.click();
        await expect(capsule).toBeVisible();
        await button.click();
        await expect(capsule).toBeHidden();
        expect(await sample.boundingBox()).toEqual(start);
        await expect(speech.locator('span:visible')).toHaveCount(4);
        await expect(speech.locator('s').last()).toHaveCSS('text-decoration-line', 'line-through');
        for (const selector of ['#privacy', '#open-source', '#download-cta']) {
          const section = page.locator(selector);
          await section.scrollIntoViewIfNeeded();
          await expect(section).toBeInViewport();
          if (width >= 1280) expect((await section.boundingBox())!.height).toBeLessThan(804);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      });
    }
  }
}

for (const width of [320, 390, 768, 980, 1440]) {
  test(`滚动后页头可以跳转隐私章节 ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 890 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/en/');
    await page.evaluate(() => scrollTo(0, 570));
    const nav = page.locator('.home-nav');
    if (width >= 1080) {
      await nav.getByText('Open Source & Privacy').click();
    } else {
      const trigger = page.locator('[data-home-menu]');
      await expect(trigger).toBeEnabled();
      await trigger.click();
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem')).toHaveText([
        'Features',
        'Open Source & Privacy',
        'Pricing',
      ]);
      await menu.getByText('Open Source & Privacy').click();
      await expect(menu).not.toBeVisible();
    }
    await expect(page).toHaveURL(/\/en\/#privacy$/u);
    await expect(page.locator('#privacy-title')).toBeInViewport();
  });
}

for (const [width, height] of [
  [1280, 720],
  [1366, 768],
  [1440, 900],
] as const) {
  test(`笔记本首屏 ${width} × ${height} 可完整阅读口述结果`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const locale of ['en', 'zh-hans', 'zh-hant']) {
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('.hero-download')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.reply-input')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.reply-play')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.reply-speech')).toBeInViewport({ ratio: 1 });
      const field = await page.locator('.reply-input').boundingBox();
      expect(field!.y + field!.height).toBeLessThan(height - 8);
    }
  });
}
