import { expect, test } from '../fixtures';

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [1440, 390]) {
    test(`pressay-rf-2026-11-05：${colorScheme} ${width}px 口述结束保留静止胶囊`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
      // Pause the actual progression and only advance through runFor; otherwise, the rearrangement and image decoding will exceed the 200ms idle window.
      const now = new Date('2026-11-05T00:00:00Z');
      await page.clock.install({ time: new Date(now.getTime() - 60_000) });
      await page.clock.pauseAt(now);
      await page.goto('/en/');
      const demo = page.locator('[data-voice-demo]');
      const capsule = demo.locator('.voice-capsule');
      const bars = capsule.locator('.waveform i');
      await capsule.scrollIntoViewIfNeeded();
      // Wait for the viewport observer before advancing the mocked animation clock.
      await expect(page.locator('[data-speed-demo]')).toHaveAttribute('data-playing', 'true');
      await page.clock.runFor(400);

      await expect(demo).toHaveAttribute('data-phase', 'listening');
      const listeningBox = (await capsule.boundingBox())!;
      const expectStableCapsule = async () => {
        const box = (await capsule.boundingBox())!;
        // A layout with a rounding error of less than one pixel does not result in a visible displacement.
        for (const key of ['x', 'y', 'width', 'height'] as const) {
          expect(Math.abs(box[key] - listeningBox[key])).toBeLessThan(1);
        }
      };

      await expect(bars.first()).toHaveCSS('animation-name', 'home-voice');

      await page.clock.runFor(3000);

      await expect(demo).toHaveAttribute('data-phase', 'complete');
      await expect(demo.locator('.voice-demo-capsule')).toHaveCSS('opacity', '1');
      await expect(capsule).toBeVisible();
      await expectStableCapsule();
      const idleBars = await bars.evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return { height: style.height, width: style.width, animation: style.animationName };
        }),
      );

      expect(idleBars.length).toBeGreaterThan(0);
      for (const bar of idleBars) {
        expect(bar.height).toBe(bar.width);
        expect(bar.animation).toBe('none');
      }
      await page.clock.runFor(200);
      await expectStableCapsule();

      await page.clock.runFor(1500);
      await expect(demo).toHaveAttribute('data-phase', 'complete');
      await expect(page.locator('[data-speed-demo]')).not.toHaveAttribute('data-fading');
      await page.clock.runFor(200);
      await expect(page.locator('[data-speed-demo]')).toHaveAttribute('data-fading');
      await page.clock.runFor(240);

      await expect(demo).toHaveAttribute('data-phase', 'idle');
      await expect(demo.locator('.voice-demo-capsule')).toHaveCSS('opacity', '1');
      await expect(bars.first()).toHaveCSS('animation-name', 'none');

      await page.clock.runFor(300);

      await expect(demo).toHaveAttribute('data-phase', 'listening');
      await expect(bars.first()).toHaveCSS('animation-name', 'home-voice');

      await page.emulateMedia({ reducedMotion: 'reduce' });

      await expect(demo).toHaveAttribute('data-phase', 'complete');
      await expect(demo.locator('.voice-demo-capsule')).toHaveCSS('opacity', '1');
      await expect(bars.first()).toHaveCSS('animation-name', 'none');
      await expectStableCapsule();
      const screenshot = testInfo.outputPath('complete.png');
      await page.locator('.voice-panel').screenshot({ path: screenshot });
      await testInfo.attach('口述完成', { path: screenshot, contentType: 'image/png' });
    });
  }
}

for (const locale of ['zh-hans', 'zh-hant', 'en']) {
  test(`${locale} 同一条消息在宽屏并排对比、窄屏先打字后口述，设备与正文不重叠`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/' + locale + '/');
    const demo = page.locator('#speed');
    await expect(demo.getByRole('button')).toHaveCount(0);
    const sentence = await demo.locator('[data-type-text]').innerText();
    const message = await demo.locator('[data-voice-text]').innerText();
    expect(message.startsWith(sentence)).toBe(true);
    expect(message.length).toBeGreaterThan(4 * sentence.length);
    for (const width of [320, 390, 700, 701, 881, 1001, 1024, 1440, 1728]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await demo
          .locator('.speed-heading, .speed-panel, .speed-metric')
          .evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
      ).toBe(true);
      await expect(demo.locator('.speed-pace')).toHaveCount(0);
      await expect(demo.locator('.scene-backdrop')).toHaveCount(1);
      const typing = (await demo.locator('.typing-panel').boundingBox())!;
      const voice = (await demo.locator('.voice-panel').boundingBox())!;
      if (width <= 700) {
        expect(voice.width).toEqual(typing.width);
        expect(voice.y).toBeGreaterThan(typing.y + typing.height);
      } else {
        expect(voice.width).toBeGreaterThan(typing.width);
        expect(voice.x).toBeGreaterThan(typing.x + typing.width);
        expect(voice.y).toBeCloseTo(typing.y, 0);
        expect(voice.height).toBeCloseTo(typing.height, 0);
        const left = (await demo.locator('[data-type-text]').boundingBox())!;
        const right = (await demo.locator('[data-voice-text]').boundingBox())!;
        expect(left.y).toBeCloseTo(right.y, 0);
      }
      for (const panel of await demo.locator('.speed-panel').all()) {
        const label = (await panel.locator('h2').boundingBox())!;
        const rate = (await panel.locator('.speed-metric').boundingBox())!;
        const device = (await panel.locator('.typing-keyboard, .voice-capsule').boundingBox())!;
        const output = panel.locator('.text-field');
        const box = (await output.boundingBox())!;
        await expect(output).toHaveCSS('box-shadow', 'none');
        await expect(output).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        expect(label.x).toBeCloseTo(box.x, 0);
        expect(rate.x).toBeCloseTo(box.x, 0);
        expect(box.y).toBeGreaterThan(rate.y + rate.height);
        expect(device.y).toBeGreaterThan(box.y + box.height);
        expect(device.x + device.width / 2).toBeCloseTo(box.x + box.width / 2, 0);
        expect(device.width).toBeLessThanOrEqual(box.width + 1);
        const bounds = (await panel.boundingBox())!;
        expect(device.y + device.height).toBeLessThan(bounds.y + bounds.height);
      }
    }
  });
}

test.describe('无脚本静态展示', () => {
  test.use({ javaScriptEnabled: false });
  test('首屏以下仍能看到两种输入的完整内容、键盘和静止胶囊', async ({ page }) => {
    await page.goto('/zh-hans/');
    const demo = page.locator('[data-speed-demo]');
    await expect(demo).toHaveAttribute('data-playing', 'false');
    await expect(demo.locator('[data-type-text]')).toHaveText('明天的会改到下午三点。');
    await expect(demo.locator('[data-voice-text]')).toHaveText(
      /明天的会改到下午三点。.+把设计稿发到群里。$/u,
    );
    await expect(demo.locator('.typing-keyboard')).toBeVisible();
    await expect(demo.locator('.voice-capsule')).toBeVisible();
    await expect(demo.locator('.waveform i').first()).toHaveCSS('animation-name', 'none');
  });
});
