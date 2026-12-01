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
      await page.clock.install({ time: now });
      await page.clock.pauseAt(now);
      await page.goto('/en/');
      const demo = page.locator('[data-voice-demo]');
      const capsule = demo.locator('.voice-capsule');
      const bars = capsule.locator('.waveform i');
      await capsule.scrollIntoViewIfNeeded();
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

      await page.clock.runFor(500);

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
