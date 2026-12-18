import { expect, test } from '../fixtures';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  test(`${locale} 口述字词连续淡入，标点跟随前一个字，末字在纠错前显示完整，停止重播从头开始`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`/${locale}/`);
    const demo = page.locator('.reply-demo[data-ready]');
    const readTiming = () =>
      demo.evaluate((root) => {
        root.querySelector('button')!.click();
        return [...root.querySelectorAll('.reply-speech b')].map((word) => {
          const animations = word.getAnimations();
          const timing = animations[0]!.effect!.getComputedTiming();
          return {
            text: word.textContent!,
            count: animations.length,
            start: timing.delay,
            end: timing.endTime,
          };
        });
      });
    const words = await readTiming();
    expect(words.length).toBeGreaterThan(10);
    expect(words[0]!.start).toBeGreaterThan(145);
    for (const [i, word] of words.entries()) {
      expect(word.count).toBe(1);
      expect(word.text).toMatch(/[\p{L}]/u);
      const next = words[i + 1];
      if (!next) break;
      const gap = next.start - word.start;
      expect(gap).toBeGreaterThan(150);
      expect(gap).toBeLessThan(480);
      if (!/\p{P}$/u.test(word.text)) expect(next.start).toBeLessThan(word.end);
    }
    expect(words.at(-1)!.end).toBeLessThan(4800);
    await demo.getByRole('button').click();
    await expect(demo).toHaveAttribute('data-reply', 'idle');
    expect(await readTiming()).toEqual(words);
  });

  for (const width of [320, 390, 640, 768, 980, 1024, 1280, 1440, 1728]) {
    test(`各章节按阅读顺序排列且不超出页面 ${locale} ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({
        reducedMotion: 'reduce',
        colorScheme: width < 1000 ? 'dark' : 'light',
      });
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      const sections = ['.home-hero', '#privacy', '#open-source', '#modes', '#devices'];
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
        expect(gap).toBeCloseTo(0, 0);
      }
      for (const selector of [
        '#home-title',
        '.intro-copy',
        '.reply-demo',
        '.hero-lede',
        '.privacy-content',
        '.dictation-route',
        '.source-repository',
        '.hero-download',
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
        await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
        const now = new Date('2026-12-17T12:00:00Z');
        await page.clock.install({ time: new Date(now.getTime() - 60_000) });
        await page.clock.pauseAt(now);
        await page.goto(`/${locale}/`);
        const sample = page.locator('.reply-demo');
        const button = sample.getByRole('button');
        const incoming = sample.locator('.reply-question');
        const placeholder = sample.locator('.reply-placeholder');
        const response = sample.locator('.reply-answer');
        const speech = sample.locator('.reply-speech');
        await expect(button).toHaveAccessibleName(/.+/u);
        await expect(button).toHaveAttribute('aria-controls', 'reply-example');
        await expect(button).toHaveAttribute('aria-expanded', 'false');
        await expect(sample).toHaveAttribute('data-reply', 'idle');
        await expect(speech).toBeHidden();
        await expect(response).toBeHidden();
        await page.evaluate(() => document.fonts.ready);
        await button.focus();
        const start = await sample.boundingBox();
        const field = await sample.locator('.reply-stage').boundingBox();
        const control = await button.boundingBox();
        await page.keyboard.press('Enter');
        await expect(sample).toHaveAttribute('data-reply', 'listening');
        await expect(button).toHaveAttribute('aria-expanded', 'true');
        await expect(response).toBeHidden();
        await expect(incoming).toBeVisible();
        await expect(incoming).toHaveText(/你到哪儿了|你到哪裡了|Where are you/u);
        await expect(placeholder).toBeVisible();
        const composer = sample.locator('.reply-input');
        const inputSize = await composer.evaluate((el) => [el.clientWidth, el.clientHeight]);
        await expect(speech.locator('span:visible')).toHaveCount(1);
        await expect(speech.locator('s').first()).toHaveCSS('text-decoration-line', 'none');
        await page.clock.runFor(3600);
        await expect(speech.locator('span:visible')).toHaveCount(4);
        await expect(speech).toHaveText(/南[門门]|south gate/u);
        await expect(speech).toHaveText(/西[門门]|west gate/u);
        await expect(button.locator('i').first()).not.toHaveCSS('animation-name', 'none');
        expect(await sample.locator('.reply-stage').boundingBox()).toEqual(field);
        await page.clock.runFor(1300);
        await expect(sample).toHaveAttribute('data-reply', 'writing');
        await page.clock.runFor(500);
        await expect(sample).toHaveAttribute('data-reply', 'complete');
        await expect(response).toBeVisible();
        await expect(placeholder).toBeHidden();
        await expect(incoming).toBeVisible();
        expect(await composer.evaluate((el) => [el.clientWidth, el.clientHeight])).toEqual(
          inputSize,
        );
        await expect(response).not.toHaveText(/南[門门]|south gate/u);
        await expect(response).toHaveText(/西[門门]|west gate/u);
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
        await expect(button).toBeFocused();
        expect(await button.boundingBox()).toEqual(control);
        expect(await sample.boundingBox()).toEqual(start);
        await page.keyboard.press('Enter');
        await expect(sample).toHaveAttribute('data-reply', 'listening');
        await page.keyboard.press('Escape');
        await expect(sample).toHaveAttribute('data-reply', 'idle');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        await expect(speech).toBeHidden();
        await page.keyboard.press('Enter');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(sample).toHaveAttribute('data-reply', 'idle');
        await page.keyboard.press('Enter');
        await expect(sample).toHaveAttribute('data-reply', 'complete');
        await expect(speech.locator('span:visible')).toHaveCount(4);
        await expect(response).toBeVisible();
        await expect(button.locator('i').first()).toHaveCSS('animation-name', 'none');
        await page.keyboard.press('Enter');
        await page.clock.runFor(5500);
        await expect(sample).toHaveAttribute('data-reply', 'idle');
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
  [320, 640],
  [390, 844],
  [1280, 720],
  [1366, 768],
  [1440, 900],
] as const) {
  test(`首屏 ${width} × ${height} 可完整阅读口述结果`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const locale of ['en', 'zh-hans', 'zh-hant']) {
      await page.goto(`/${locale}/`);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('.hero-download')).toBeInViewport({ ratio: 1 });
      const button = page.locator('.reply-play');
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.click();
      await expect(page.locator('.reply-input')).toBeVisible();
      await expect(page.locator('.reply-input')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.reply-play')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.reply-speech')).toBeInViewport({ ratio: 1 });
      const field = await page.locator('.reply-input').boundingBox();
      expect(field!.y + field!.height).toBeLessThan(height - 8);
      if (width === 320) {
        for (const selector of ['#privacy', '#open-source', '#modes']) {
          const section = page.locator(selector);
          await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await expect(section).toBeInViewport({ ratio: 0.995 });
        }
      }
    }
  });
}
