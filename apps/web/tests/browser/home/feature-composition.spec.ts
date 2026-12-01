import { expect, test } from '../fixtures';
import type { Page } from '@playwright/test';

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [1728, 1600, 1599, 1440, 1280, 1100, 1024, 1001, 1000, 850, 768, 390, 320]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-6 / pressay-rf-2026-11-05-7：${locale} ${width}px ${colorScheme} 功能标题与演示有清楚层级`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        // pressay-rf-2026-11-05-create-email: The email address, body text, and signature should be written in three languages with real lines separated.
        const email = page.locator('[data-command-page="create"] .scene-result');
        const emailParts = (await email.innerText()).split('\n\n');

        expect(emailParts).toHaveLength(3);
        expect(emailParts[0]).toBe(locale === 'en' ? 'Hi,' : '你好，');
        expect(emailParts[1]).toMatch(/明天下午|tomorrow afternoon/u);
        expect(emailParts[1]).toMatch(/期待你的回[复覆]|Looking forward/u);
        expect(emailParts[2]).toBe(locale === 'en' ? 'Best,\nLi Ming' : '祝好，\n李明');
        await expect(email).toHaveCSS('white-space', 'pre-line');
        for (const id of ['dictation', 'translation', 'commands']) {
          const title = await page
            .locator(`#${id} .mode-section-heading h2`)
            .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
          const feature = await page
            .locator(`#${id} .feature-page h3`)
            .first()
            .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
          expect(title / feature).toBeGreaterThan(1.45);
        }

        await expect(page.locator('.feature-page')).toHaveCount(8);
        for (const row of await page.locator('.feature-page, .devices-grid').all()) {
          const copy = (await row
            .locator('.cleanup-copy, .command-copy, .devices-copy')
            .boundingBox())!;
          const scene = (await row
            .locator('.cleanup-scene, .command-scene, .devices-scene')
            .boundingBox())!;
          const devices = (await row.getAttribute('class'))!.includes('devices-grid');
          if (devices && width >= 1200) {
            // web「Homepage」: Desktop single screen with two columns centered vertically.
            expect(Math.abs(copy.y + copy.height / 2 - scene.y - scene.height / 2)).toBeLessThan(1);
          } else if (width > (devices ? 1000 : 850)) {
            expect(Math.abs(copy.y - scene.y)).toBeLessThan(1);
          } else {
            expect(Math.abs(scene.y - copy.y - copy.height - (devices ? 44 : 28))).toBeLessThan(1);
          }
        }
        for (const row of await page.locator('.cleanup-page').all()) {
          const scene = (await row.locator('.cleanup-scene').boundingBox())!;
          const stack = (await row.locator('.feature-stack').boundingBox())!;
          const source = (await row.locator('.feature-source').boundingBox())!;
          const result = (await row.locator('.feature-result').boundingBox())!;
          const rawText = (await row.locator('.cleanup-text').boundingBox())!;
          const resultText = (await row.locator('.scene-result').boundingBox())!;
          expect(stack.height / scene.height).toBeGreaterThan(0.4);
          expect(source.x).toBeGreaterThan(result.x);
          expect(result.y).toBeLessThan(source.y + source.height);
          expect(resultText.y).toBeGreaterThanOrEqual(rawText.y + rawText.height);
          expect(stack.y).toBeGreaterThan(scene.y);
          expect(stack.y + stack.height).toBeLessThan(scene.y + scene.height);
          if (width >= 1600) {
            const line = await row
              .locator('.cleanup-text')
              .evaluate((node) => parseFloat(getComputedStyle(node).lineHeight));
            expect(rawText.height).toBeGreaterThan(((line * scene.width) / 800) * 1.9);
          }
        }
        for (const scene of await page.locator('.cleanup-scene, .command-scene').all()) {
          const bounds = (await scene.boundingBox())!;
          const source = (await scene.locator('.feature-source').boundingBox())!;
          {
            if (width >= 1600)
              expect(Math.abs(bounds.width / bounds.height - 20 / 13)).toBeLessThan(0.001);
            const stack = (await scene.locator('.feature-stack').boundingBox())!;
            const top = stack.y - bounds.y;
            const bottom = bounds.y + bounds.height - stack.y - stack.height;
            expect(Math.abs(top - bottom)).toBeLessThan(1);
          }
          for (const label of await scene
            .locator(
              '.feature-result .app-window-header span, .feature-result .x-composer-header span',
            )
            .all()) {
            expect((await label.boundingBox())!.y).toBeGreaterThanOrEqual(source.y + source.height);
          }
          for (const surface of await scene.locator('.feature-source, .feature-result').all()) {
            const inner = (await surface.boundingBox())!;
            expect(inner.x).toBeGreaterThanOrEqual(bounds.x);
            expect(inner.x + inner.width).toBeLessThanOrEqual(bounds.x + bounds.width);
            expect(inner.y).toBeGreaterThanOrEqual(bounds.y);
            expect(inner.y + inner.height).toBeLessThanOrEqual(bounds.y + bounds.height + 0.1);
          }
        }
        const translation = page.locator('.translate-screen-scene');
        const speech = (await translation.locator('.feature-stack > .scene-speech').boundingBox())!;
        const source = (await translation.locator('.feature-source').boundingBox())!;
        const result = (await translation.locator('.feature-result').boundingBox())!;
        const selected = (await translation.locator('.scene-original').boundingBox())!;
        const header = (await translation.locator('.app-window-header span').boundingBox())!;
        const resultHeader = (await translation.locator('.result-header').boundingBox())!;

        expect(speech.y).toBeLessThan(source.y);
        expect(source.y).toBeLessThan(speech.y + speech.height);
        expect(header.y).toBeGreaterThanOrEqual(speech.y + speech.height);
        expect(result.y).toBeGreaterThanOrEqual(selected.y + selected.height);
        expect(result.y).toBeLessThan(source.y + source.height);
        expect(result.x).toBeLessThan(source.x);
        expect(source.x + source.width).toBeLessThan(speech.x + speech.width);
        expect(
          (resultHeader.y - result.y) / (result.width / (width >= 1600 ? 728 : result.width)),
        ).toBeLessThan(32);

        await expectReadableSceneText(page);

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if ([1728, 390].includes(width)) {
          // The scene has completed the layout assertion. Please refer to the screenshot of the document coordinates to avoid repeated scrolling of evidence images that are off-screen elements, and wait for stability.
          const clip = await page
            .locator('[data-command-page="create"] .command-scene')
            .evaluate((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return { x: x + window.scrollX, y: y + window.scrollY, width, height };
            });
          await page.screenshot({
            path: testInfo.outputPath('create-email.png'),
            fullPage: true,
            clip,
            animations: 'disabled',
          });
        }
        if (locale === 'zh-hans' && [1728, 390].includes(width)) {
          await translation.scrollIntoViewIfNeeded();
          const appIcon = translation.locator('img[src="/app-icons/chrome.webp"]');
          await expect(appIcon).toHaveCount(1);
          await expect
            .poll(() =>
              appIcon.evaluate(
                (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
              ),
            )
            .toBe(true);
          await translation.screenshot({
            path: testInfo.outputPath('selection-translation.png'),
            animations: 'disabled',
          });
          for (const id of ['dictation', 'translation', 'commands', 'devices']) {
            await page.locator(`#${id}`).screenshot({
              path: testInfo.outputPath(`${id}.png`),
              animations: 'disabled',
              style: '.site-header { visibility: hidden !important; }',
            });
          }
        }
      });
    }
  }
}

// Continuous zooming across different breakpoints on the same page: The narrow-screen text remains readable, while the wide-screen layout maintains a fixed composition.
test('pressay-rf-2026-11-05-mobile-scene-reading：连续调整窗口保持可读且恢复宽屏构图', async ({
  page,
}) => {
  await page.goto('/en/');
  await page.evaluate(() => document.fonts.ready);
  let original: number[] | undefined;
  for (const width of [1728, 1280, 1024, 851, 850, 768, 640, 390, 320, 1728]) {
    await page.setViewportSize({ width, height: 1000 });
    const sizes = await page.locator('.cleanup-scene, .command-scene').evaluateAll((elements) =>
      elements.map((element) => {
        const canvas = element.getBoundingClientRect();
        const stack = element.querySelector('.feature-stack')!.getBoundingClientRect();
        return { ratio: canvas.width / canvas.height, content: stack.height / canvas.height };
      }),
    );
    await expectReadableSceneText(page);
    if (width < 1600) {
      continue;
    }
    original ??= sizes.map((size) => size.content);
    for (const [index, size] of sizes.entries()) {
      expect(Math.abs(size.ratio - 20 / 13)).toBeLessThan(0.001);
      expect(Math.abs(size.content - original[index]!)).toBeLessThan(0.03);
    }
  }
});

// pressay-rf-2026-11-05-12: Check the feature example using the transformed actual font size, line height, and content width.
async function expectReadableSceneText(page: Page) {
  const text = await page
    .locator(
      '.feature-page :is(.scene-original, .scene-instruction, .cleanup-text, .scene-result, .app-window-body p, .translation-result p, .x-composer-body p)',
    )
    .evaluateAll((nodes) =>
      nodes
        .map((node) => {
          const element = node as HTMLElement;
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const scale = box.width / element.offsetWidth;
          return {
            text: element.textContent,
            size: parseFloat(style.fontSize) * scale,
            lineRatio: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
            width: element.clientWidth,
            scrollWidth: element.scrollWidth,
          };
        })
        .filter((node) => node.width > 0),
    );
  expect(text).toHaveLength(20);
  for (const node of text) {
    expect(node.size, node.text ?? '').toBeGreaterThanOrEqual(15.9);
    expect(node.lineRatio, node.text ?? '').toBeGreaterThanOrEqual(1.69);
    expect(node.scrollWidth, node.text ?? '').toBeLessThanOrEqual(node.width + 1);
  }
}
