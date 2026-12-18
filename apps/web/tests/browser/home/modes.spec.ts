import { expect, test } from '../fixtures';
import { PREFIXES, SITE_LOCALES } from '../../../src/lib/site-locale';

const titles = {
  'zh-CN': '从一句回复，到一封邮件',
  'en-US': 'From a quick reply to a full email',
  'zh-TW': '從一句回覆，到一封郵件',
};

for (const locale of SITE_LOCALES) {
  test(`${locale} 键盘可切换口述、翻译和指令模式，结果与说明完整可读`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [width, colorScheme] of [
      [1440, 'light'],
      [1440, 'dark'],
      [1000, 'light'],
      [390, 'light'],
      [390, 'dark'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await page.goto(`/${PREFIXES[locale]}/`);
      const modes = page.locator('#modes');
      await expect(modes.locator('h2')).toHaveText(titles[locale]);
      for (const [i, id] of ['dictation', 'translation', 'commands'].entries()) {
        const control = modes.locator('.mode-choices button').nth(i);
        const panel = modes.locator('#' + id);
        await expect(control).toHaveAttribute('aria-controls', id);
        await control.press('Enter');
        await expect(control).toHaveAttribute('aria-pressed', 'true');
        await expect(modes.locator('.mode-panel:visible')).toHaveCount(1);
        await expect(panel).toBeVisible();
        await expect(control.locator(width > 900 ? '.mode-name' : '.mode-action')).toBeVisible();
        await expect(control.locator('.mode-name')).toHaveText(/Mode|模式/u);
        const description =
          width > 900
            ? control.locator('.mode-description')
            : panel.locator('.mode-section-heading p');
        await expect(description).toBeVisible();
        await expect(description).toHaveText(/Pressay/u);
        if (id !== 'translation') await expect(panel.locator('.playback .play')).toBeVisible();
        if (id === 'translation') {
          await expect(panel.locator('.selection-ink, .scene-instruction')).toHaveCount(0);
          await expect(panel.locator('[data-spoken-source]')).toHaveText(/.+/u);
          await expect(panel.locator('.scene-result')).toHaveText(/.+/u);
        }
      }
      await modes.locator('#commands .mode-examples button').last().press('Space');
      await expect(modes.locator('[data-scene="create"] .selection-ink')).toHaveCount(0);
      await expect(modes.locator('[data-scene="create"] .scene-result')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.goto(`/${PREFIXES[locale]}/help/#hotkey`);
      await expect(page.locator('#hotkey')).toBeVisible();
      await expect(page.locator('#hotkey')).toContainText('Fn + Space');
      await expect(page.locator('#hotkey')).toContainText('Alt + Space');
    }
  });

  test(`${locale} 停用 JavaScript 时所有示例保留说明，交互控件不显示`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      await page.goto(`/${PREFIXES[locale]}/`);
      await expect(page.locator('#modes .mode-choices')).toBeHidden();
      await expect(page.locator('#commands .feature-page:visible')).toHaveCount(3);
      await expect(page.locator('#commands .mode-transport')).toBeHidden();
      await expect(page.locator('.cleanup-page:visible')).toHaveCount(4);
      await expect(page.locator('#dictation .mode-transport')).toBeHidden();
      for (const id of ['dictation', 'translation', 'commands']) {
        await expect(page.locator(`#${id} > .mode-section-heading p`)).toHaveText(/Pressay/u);
      }
      await expect(page.locator('[data-scene="create"] .scene-instruction')).toHaveText(/.+/u);
      await expect(page.locator('[data-scene="create"] .scene-result')).toHaveText(/.+/u);
    } finally {
      await context.close();
    }
  });
}

test('口述轮播进入视口后自动播放，手动选择和系统减少动效时暂停', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/#dictation');
  const stage = page.locator('#dictation');
  await stage.scrollIntoViewIfNeeded();
  const controls = stage.locator('.mode-examples button');
  await expect(controls.nth(1)).toHaveAttribute('aria-pressed', 'true', { timeout: 12000 });
  await controls.nth(2).click();
  await expect(stage.locator('.playback')).toHaveAccessibleName('播放轮播');
  await expect(stage.locator('.cleanup-page:visible .draft')).toContainText('下午两点');
  await stage.locator('.playback').click();
  await expect(stage.locator('.playback')).toHaveAccessibleName('暂停轮播');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(stage.locator('.playback')).toHaveAccessibleName('播放轮播');
});

test('邮件示例支持链接直达与重复打开，浏览器后退恢复先前的口述示例', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/zh-hans/#cleanup-formatting');
  const formatting = page.locator('#cleanup-formatting .draft');
  const draft = page.locator('#command-create .scene-result');
  await expect(formatting).toBeVisible();
  const shortcut = page.getByRole('link', { name: '看邮件示例' });
  await expect(shortcut).toHaveAttribute('href', '#command-create');
  await shortcut.click();
  await expect(page).toHaveURL(/#command-create$/u);
  await expect(draft).toBeVisible();
  await page.locator('.mode-choices button').first().click();
  await expect(formatting).toBeVisible();
  await shortcut.press('Enter');
  await expect(draft).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#cleanup-formatting$/u);
  await expect(formatting).toBeVisible();
  await page.goto('/en/#command-create');
  await expect(draft).toBeVisible();
});

test('指令场景可用锚点访问，切换模式后保留手动选中的指令', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/zh-hans/#commands');
  const stage = page.locator('#commands');
  await stage.scrollIntoViewIfNeeded();
  const controls = stage.locator('.mode-examples button');
  await expect(controls.nth(1)).toHaveAttribute('aria-pressed', 'true', { timeout: 12000 });
  await expect(stage.locator('.translation-result')).toBeVisible();
  await controls.nth(2).click();
  await expect(stage.locator('.playback')).toHaveAccessibleName('播放轮播');
  await expect(stage.locator('#command-create .scene-result')).toBeVisible();
  await page.goto('/zh-hans/#dictation');
  await expect(page.locator('#dictation .playback')).toHaveAccessibleName('暂停轮播');
  await page.locator('.mode-choices button').last().click();
  await expect(stage.locator('#command-create .scene-result')).toBeVisible();
  await page.goto('/zh-hans/#cleanup-formatting');
  await expect(page.locator('#cleanup-formatting .draft')).toBeVisible();
});
