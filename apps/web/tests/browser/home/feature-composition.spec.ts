import { expect, test } from '../fixtures';
import type { Locator } from '@playwright/test';

const modes = ['dictation', 'translation', 'commands'];

for (const locale of ['zh-hans', 'en', 'zh-hant']) {
  for (const width of [
    1728, 1600, 1599, 1440, 1280, 1100, 1024, 1001, 1000, 901, 900, 850, 768, 390, 320,
  ]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${locale} ${width}px ${colorScheme} 切换三种语音模式时，示例高度稳定且文字在面板内完整可读`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${locale}/`);
        await page.evaluate(() => document.fonts.ready);
        const studio = page.locator('#modes.interactive');
        await expect(studio.locator('.mode-stage > article')).toHaveCount(8);
        const title = await studio
          .locator('h2')
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        const intro = (await studio.locator('.mode-intro').boundingBox())!;
        const stage = (await studio.locator('.mode-canvas').boundingBox())!;
        if (width > 900) expect(intro.x + intro.width).toBeLessThan(stage.x);
        else expect(intro.y + intro.height).toBeLessThan(stage.y);
        for (const [index, mode] of modes.entries()) {
          const option = studio.locator('.mode-choices button').nth(index);
          await option.click();
          await expect(option).toHaveAttribute('aria-pressed', 'true');
          const label = await option.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
          expect(title / label).toBeGreaterThan(1.45);
          const panel = studio.locator('#' + mode);
          await expect(panel).toBeVisible();
          const controls = panel.locator('.mode-examples button');
          const examples = panel.locator('.mode-stage > article');
          await expect(controls).toHaveCount([4, 0, 3][index]!);
          const initial = (await panel.boundingBox())!;
          expect(initial.height).toBeCloseTo(stage.height, 1);
          for (const [n, example] of (await examples.all()).entries()) {
            if (mode !== 'translation') {
              const button = controls.nth(n);
              await button.click();
              await expect(button).toHaveAttribute('aria-pressed', 'true');
              await expect(button).toHaveAttribute(
                'aria-controls',
                (await example.getAttribute('id'))!,
              );
            }
            await expect(example).toBeVisible();
            await expect(panel.locator('.mode-stage > article:visible')).toHaveCount(1);
            const bounds = (await panel.boundingBox())!;
            expect(bounds.height).toBeCloseTo(initial.height, 1);
            const speech = (await example.locator('[data-spoken-source]').boundingBox())!;
            const output = (await example.locator('[data-feature-result]').boundingBox())!;
            expect(speech.y + speech.height).toBeLessThan(output.y);
            for (const box of [speech, output]) {
              expect(box.x).toBeGreaterThan(bounds.x);
              expect(box.x + box.width).toBeLessThan(bounds.x + bounds.width);
              expect(box.y).toBeGreaterThan(bounds.y);
              expect(box.y + box.height).toBeLessThan(bounds.y + bounds.height);
            }
            if (mode === 'commands' && n < 2) {
              const source = (await example.locator('.feature-source').boundingBox())!;
              expect(source.y + source.height).toBeLessThan(speech.y);
            }
            if (
              locale === 'zh-hans' &&
              [1728, 390].includes(width) &&
              (n === 0 || mode === 'commands')
            ) {
              await panel.screenshot({
                path: testInfo.outputPath(`${mode}-${n}.png`),
                animations: 'disabled',
                style: '.site-header { visibility: hidden !important; }',
              });
            }
          }
          await expectReadableSceneText(panel, [8, 2, 9][index]!);
        }
        const draft = page.locator('[data-command-page="create"]');
        const request = draft.locator('.scene-instruction');
        const email = draft.locator('.scene-result');
        await expect(request.locator('del')).toHaveText(/五十[张張]，不[对對]，|50, sorry,/u);
        await expect(request).toContainText(/八十[张張]|80 posters/u);
        await expect(email).not.toContainText(/五十|50/u);
        const parts = (await email.innerText()).split('\n\n');
        expect(parts).toHaveLength(3);
        expect(parts[0]).toBe(locale === 'en' ? 'Hi Alex,' : '小林你好，');
        expect(parts[1]).toMatch(/80 [张張].*[周週]五|80 posters.*pickup on Friday/u);
        expect(parts[1]).toMatch(/今天.*打.*[样樣]|proof today/u);
        expect(parts[2]).toMatch(/^(谢谢，\n李明|謝謝，\n李明|Thanks,\nLi Ming)$/u);
        await expect(email).toHaveCSS('white-space', 'pre-line');
        await page.locator('#commands .mode-examples button').nth(1).click();
        const icon = page.locator('.translate-screen-scene img[src="/app-icons/chrome.webp"]');
        await icon.scrollIntoViewIfNeeded();
        await expect
          .poll(() => icon.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
          .toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
      });
    }
  }
}

test('切换桌面和手机宽度时，保持选择的指令和清晰的草稿排版', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/en/#commands');
  await page.evaluate(() => document.fonts.ready);
  const panel = page.locator('#commands');
  await panel.locator('.mode-examples button').last().click();
  let original: number | undefined;
  for (const width of [1728, 1280, 1024, 901, 900, 851, 850, 768, 640, 390, 320, 1728]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(panel.locator('#command-create')).toBeVisible();
    await expectReadableSceneText(panel, 9);
    if (width < 1600) continue;
    const height = (await panel.boundingBox())!.height;
    original ??= height;
    expect(height).toBeCloseTo(original, 1);
  }
});

async function expectReadableSceneText(panel: Locator, count: number) {
  const text = await panel
    .locator(
      '.cleanup-text, .draft, .scene-original, .scene-instruction, .scene-result, .translation-result p, .x-composer-tags',
    )
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const el = node as HTMLElement;
        const style = getComputedStyle(el);
        const scale = el.getBoundingClientRect().width / el.offsetWidth;
        return {
          text: el.textContent,
          size: parseFloat(style.fontSize) * scale,
          lineRatio: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
          width: el.clientWidth,
          scrollWidth: el.scrollWidth,
        };
      }),
    );
  expect(text).toHaveLength(count);
  for (const node of text) {
    expect(node.size, node.text ?? '').toBeGreaterThanOrEqual(15.9);
    expect(node.lineRatio, node.text ?? '').toBeGreaterThanOrEqual(1.69);
    expect(node.scrollWidth, node.text ?? '').toBeLessThanOrEqual(node.width + 1);
  }
}
