import { expect, test } from '../fixtures';

for (const [prefix, microphone, privacy] of [
  ['zh-hans', '麦克风', '语音隐私'],
  ['en', 'MICROPHONE', 'voice privacy'],
  ['zh-hant', '麥克風', '語音隱私'],
] as const) {
  test(`${prefix} 帮助搜索按问题优先排序，可用键盘清空和跳转，查询留在当前页`, async ({ page }) => {
    await page.setViewportSize({ width: prefix === 'en' ? 320 : 1280, height: 840 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const path = `/${prefix}/help/`;
    await page.goto(path);
    const input = page.getByRole('searchbox');
    const matches = page.locator('#help-matches .match-list a');
    const queries: string[] = [];
    page.on('request', (request) => {
      if ((request.url() + request.postData()).includes('no-such-help-query'))
        queries.push(request.url());
    });
    await input.fill('no-such-help-query');
    await expect(page.locator('#help-matches [role=status]')).not.toBeEmpty();
    await expect(page.locator('#help-matches a:visible')).toHaveAttribute(
      'href',
      `/${prefix}/contact/`,
    );
    await expect(page.locator('#how-to-install')).toBeVisible();
    await input.fill('  ＡＲＭ６４  ');
    await expect(matches.first()).toHaveAttribute('href', '#how-to-install');
    await input.fill(privacy);
    await expect(matches.first()).toHaveAttribute('href', '#speech-routing');
    await input.press('Escape');
    await expect(input).toHaveValue('');
    await expect(matches).toHaveCount(0);
    await expect(page.locator('.help-shortcuts')).toBeVisible();
    await input.fill(microphone);
    await expect(matches.first()).toHaveAttribute('href', '#silent-microphone');
    await expect(matches.nth(1)).toHaveAttribute('href', '#how-to-install');
    await input.press('Tab');
    await expect(matches.first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await input.press('Enter');
    await expect(page).toHaveURL(path + '#silent-microphone');
    const index = page.locator('.reading-index');
    await expect(index.locator('[aria-current]')).toHaveAttribute('href', '#troubleshoot');
    await expect(page.locator('#silent-microphone')).toBeInViewport();
    const nav = (await index.boundingBox())!;
    expect((await page.locator('#silent-microphone').boundingBox())!.y).toBeGreaterThan(
      nav.y + nav.height,
    );
    expect(queries).toEqual([]);
  });

  test.describe(`${prefix} 无脚本帮助`, () => {
    test.use({ javaScriptEnabled: false });
    test('快捷入口均可直达文章，下载、账单和政策链接保留当前语言', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 840 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`/${prefix}/help/`);
      await expect(page.locator('.help-search')).toBeHidden();
      for (const id of ['default-shortcut', 'silent-microphone', 'speech-routing']) {
        await page.locator(`.help-shortcuts a[href="#${id}"]`).click();
        await expect(page.locator('#' + id)).toBeInViewport();
      }
      for (const [id, slug] of [
        ['how-to-install', 'download'],
        ['buy-pro', 'pricing'],
        ['cancel-subscription', 'billing-subscription'],
        ['request-refund', 'refund'],
        ['stored-speech', 'trust'],
      ]) {
        await expect(page.locator(`#${id} ~ .answer-action`)).toHaveAttribute(
          'href',
          `/${prefix}/${slug}/`,
        );
      }
      await expect(page.locator('#contact + p a')).toHaveAttribute('href', /^mailto:/u);
    });
  });
}
