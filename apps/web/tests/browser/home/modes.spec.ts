import { expect, test } from '../fixtures';
import { PREFIXES, SITE_LOCALES } from '../../../src/lib/site-locale';
import { HOME_EXAMPLES } from '../../../src/content/home-examples';

for (const locale of SITE_LOCALES) {
  for (const [width, colorScheme] of [
    [1440, 'light'],
    [1440, 'dark'],
    [1000, 'light'],
    [390, 'light'],
    [390, 'dark'],
  ] as const) {
    test(`${locale} ${width}px ${colorScheme} 写邮件默认选中，键盘可循环切换示例且焦点保持在当前选项`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(`/${PREFIXES[locale]}/#modes`);
      const modes = page.locator('#modes');
      await expect(modes.getByRole('tablist')).toHaveAccessibleName(HOME_EXAMPLES.title[locale]);
      const active = modes.getByRole('tab', { selected: true });
      await expect(active).toHaveAttribute('aria-controls', 'commands');
      await active.focus();
      for (const [key, index] of [
        ['Home', 0],
        ['ArrowLeft', 2],
        ['ArrowRight', 0],
        ['End', 2],
        ['ArrowLeft', 1],
      ] as const) {
        await page.keyboard.press(key);
        const scene = HOME_EXAMPLES.scenes[index];
        await expect(active).toHaveAccessibleName(scene.title[locale]);
        await expect(active).toBeFocused();
        await expect(active).toHaveCSS('outline-style', 'solid');
        await expect(active).toHaveAttribute('aria-controls', scene.id);
        await expect(modes.getByRole('tabpanel')).toHaveCount(1);
        await expect(modes.getByRole('tabpanel')).toHaveAccessibleName(scene.title[locale]);
        await expect(modes.locator('.mode-panel:visible')).toHaveCount(1);
        await expect(modes.locator('.mode-panel:visible .scene-instruction')).toHaveText(
          scene.speech[locale],
        );
      }
      await modes.getByRole('tab').first().press('Space');
      await expect(active).toHaveAttribute('aria-controls', 'dictation');
      await modes.getByRole('tab').last().press('Enter');
      await expect(active).toHaveAttribute('aria-controls', 'translation');
      await page.keyboard.press('Tab');
      await expect(modes.getByRole('tabpanel')).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    });
  }

  test(`${locale} 访问帮助中心的快捷键锚点时，Mac 和 Windows 的指令组合键均可阅读`, async ({
    page,
  }) => {
    await page.goto(`/${PREFIXES[locale]}/help/#hotkey`);
    await expect(page.locator('#hotkey')).toContainText('Fn + Space');
    await expect(page.locator('#hotkey')).toContainText('Alt + Space');
  });

  test(`${locale} 停用 JavaScript 后不出现无效操作，仍可阅读全部三组口述和写入结果`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      await page.goto(`/${PREFIXES[locale]}/`);
      await expect(page.locator('.reply-play')).toBeHidden();
      await expect(page.locator('.reply-speech')).toBeVisible();
      await expect(page.locator('.reply-answer')).toBeVisible();
      await expect(page.locator('#modes .mode-choices')).toBeHidden();
      await expect(page.locator('.mode-panel:visible')).toHaveCount(3);
      for (const scene of HOME_EXAMPLES.scenes) {
        const panel = page.locator('#' + scene.id);
        await expect(panel.locator('h3')).toHaveText(scene.title[locale]);
        await expect(panel.locator('h3')).toBeVisible();
        await expect(panel.locator('.scene-instruction')).toHaveText(scene.speech[locale]);
        await expect(panel.locator('.scene-result')).toHaveText(/.+/u);
        await expect(panel.locator('.scene-result')).toBeVisible();
      }
    } finally {
      await context.close();
    }
  });
}

test('直接打开旧邮件链接后选项仍位于可视区，浏览器后退恢复原场景', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/zh-hans/#command-create');
  const tabs = page.locator('.mode-choices');
  await expect(tabs).toBeInViewport();
  await expect(page.locator('#command-create .scene-result')).toBeVisible();
  await page.goto('/zh-hans/#cleanup-repetition');
  await expect(page.locator('#dictation')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#command-create .scene-result')).toBeVisible();
  await expect(tabs).toBeInViewport();
  await page.goto('/en/#translation');
  await expect(tabs).toBeInViewport();
  await expect(page.locator('#translation')).toBeVisible();
});

test('允许动画时仅在切换示例时短暂入场，减少动态效果时直接显示，不再自动切页', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/#modes');
  await page.getByRole('tab', { name: '回消息' }).click();
  const draft = page.locator('#dictation .scene-draft');
  await expect(draft).toHaveCSS('animation-name', 'example-arrival');
  await expect(draft).toHaveCSS('animation-iteration-count', '1');
  await expect(page.locator('#modes .playback, #modes .mode-examples')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(draft).toHaveCSS('animation-name', 'none');
  await expect(draft).toBeVisible();
});
