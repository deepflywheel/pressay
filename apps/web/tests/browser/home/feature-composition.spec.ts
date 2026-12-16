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
        const actions = page.locator('#commands .choices button');
        await expect(actions).toHaveCount(3);
        await actions.nth(2).click();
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
            .locator(
              id === 'translation' ? '#translation .scene-original' : `#${id} .choices button`,
            )
            .first()
            .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
          expect(title / feature).toBeGreaterThan(1.45);
        }

        await expect(page.locator('.feature-page, .cleanup-page')).toHaveCount(8);
        const devices = page.locator('.devices-grid');
        const heading = (await devices.locator('h2').boundingBox())!;
        const sceneBox = (await devices.locator('.devices-scene').boundingBox())!;
        const copy = (await devices.locator('.devices-copy').boundingBox())!;
        expect(heading.x).toBeCloseTo(sceneBox.x, 1);
        expect(heading.y + heading.height).toBeLessThan(sceneBox.y);
        expect(copy.y).toBeGreaterThan(sceneBox.y + sceneBox.height);
        expect(copy.width).toBeCloseTo(sceneBox.width, 1);
        const desktop = (await devices.locator('.device-desktop').boundingBox())!;
        const phone = (await devices.locator('.device-phone').boundingBox())!;
        if (width > 740) expect(desktop.x + desktop.width).toBeLessThan(phone.x);
        else expect(desktop.y + desktop.height).toBeLessThan(phone.y);
        for (const box of [desktop, phone]) {
          expect(box.x).toBeGreaterThan(sceneBox.x);
          expect(box.x + box.width).toBeLessThan(sceneBox.x + sceneBox.width);
          expect(box.y).toBeGreaterThan(sceneBox.y);
          expect(box.y + box.height).toBeLessThanOrEqual(sceneBox.y + sceneBox.height + 0.1);
        }
        const stage = page.locator('.cleanup-scene');
        const bounds = (await stage.boundingBox())!;
        const buttons = page.locator('#dictation .choices button');
        await expect(buttons).toHaveCount(4);
        for (const [index, button] of (await buttons.all()).entries()) {
          await button.click();
          await expect(button).toHaveAttribute('aria-pressed', 'true');
          const panel = stage.locator('.cleanup-page').nth(index);
          await expect(panel).toBeVisible();
          await expect(stage.locator('.cleanup-page:visible')).toHaveCount(1);
          const source = (await panel.locator('.cleanup-text').boundingBox())!;
          const draft = (await panel.locator('.compose').boundingBox())!;
          const current = (await stage.boundingBox())!;
          expect(current.height).toBeCloseTo(bounds.height, 1);
          if (width > 850) expect(source.x + source.width).toBeLessThan(draft.x);
          else expect(source.y + source.height).toBeLessThan(draft.y);
          for (const box of [source, draft]) {
            expect(box.x).toBeGreaterThanOrEqual(current.x);
            expect(box.x + box.width).toBeLessThanOrEqual(current.x + current.width);
            expect(box.y).toBeGreaterThan(current.y);
            expect(box.y + box.height).toBeLessThan(current.y + current.height);
          }
        }
        const commands = page.locator('.command-stage');
        const height = (await commands.boundingBox())!.height;
        for (const [index, scene] of (await page.locator('.command-scene').all()).entries()) {
          if (index > 0) {
            const action = actions.nth(index - 1);
            await action.click();
            await expect(action).toHaveAttribute('aria-pressed', 'true');
            await expect(commands.locator('.feature-page:visible')).toHaveCount(1);
            expect((await commands.boundingBox())!.height).toBeCloseTo(height, 1);
          }
          await expect(scene).toBeVisible();
          const bounds = (await scene.boundingBox())!;
          const source = (await scene.locator('.feature-source').boundingBox())!;
          const speech = (await scene.locator('.scene-speech').boundingBox())!;
          const arrow = (await scene.locator('.to').boundingBox())!;
          const result = (await scene.locator('.feature-result').boundingBox())!;
          if (index === 1 || index === 2) expect(source.y + source.height).toBeLessThan(speech.y);
          for (const box of [source, speech, arrow, result]) {
            expect(box.x).toBeGreaterThanOrEqual(bounds.x);
            expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 0.1);
            expect(box.y).toBeGreaterThan(bounds.y);
            expect(box.y + box.height).toBeLessThan(bounds.y + bounds.height);
          }
          if (width > 850) {
            expect(source.x + source.width).toBeLessThan(arrow.x);
            expect(arrow.x + arrow.width).toBeLessThan(result.x);
          } else {
            expect(speech.y + speech.height).toBeLessThan(arrow.y);
            expect(arrow.y + arrow.height).toBeLessThan(result.y);
          }
        }
        const translation = page.locator('.translate-screen-scene');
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
          await actions.nth(1).click();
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
    const sizes = await page.locator('.command-scene').evaluateAll((elements) =>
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
      expect(size.ratio).toBeGreaterThan(1.8);
      expect(Math.abs(size.content - original[index]!)).toBeLessThan(0.03);
    }
  }
});

// pressay-rf-2026-11-05-12: Check the feature example using the transformed actual font size, line height, and content width.
async function expectReadableSceneText(page: Page) {
  const text = await page
    .locator(
      '.cleanup-page :is(.cleanup-text, .draft), .feature-page :is(.scene-original, .scene-instruction, .scene-result, .app-window-body p, .translation-result p, .x-composer-body p)',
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
  expect(text).toHaveLength(19);
  for (const node of text) {
    expect(node.size, node.text ?? '').toBeGreaterThanOrEqual(15.9);
    expect(node.lineRatio, node.text ?? '').toBeGreaterThanOrEqual(1.69);
    expect(node.scrollWidth, node.text ?? '').toBeLessThanOrEqual(node.width + 1);
  }
}
