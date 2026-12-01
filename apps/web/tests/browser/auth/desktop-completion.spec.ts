import { expect, test } from '../fixtures';
const completionScenarios = [
  {
    prefix: 'en',
    profile: 'development',
    heading: 'Google verification complete',
    openButton: 'Open Pressay',
  },
  {
    prefix: 'en',
    profile: 'production',
    heading: 'Google verification complete',
    openButton: 'Open Pressay',
  },
  {
    prefix: 'zh-hans',
    profile: 'development',
    heading: 'Google 验证完成',
    openButton: '打开 Pressay',
  },
  {
    prefix: 'zh-hans',
    profile: 'production',
    heading: 'Google 验证完成',
    openButton: '打开 Pressay',
  },
  {
    prefix: 'zh-hant',
    profile: 'development',
    heading: 'Google 驗證完成',
    openButton: '開啟 Pressay',
  },
  {
    prefix: 'zh-hant',
    profile: 'production',
    heading: 'Google 驗證完成',
    openButton: '開啟 Pressay',
  },
] as const;

for (const { prefix, profile, heading, openButton } of completionScenarios) {
  test(`${prefix} / ${profile} 的桌面登录完成页清除临时凭据，点击打开后页面保留且重载仍有打开入口`, async ({
    page,
  }) => {
    const completionUrl = `/${prefix}/login-complete/?app=${profile}`;
    const credentialFragment = `oauth_flow=${'f'.repeat(43)}&oauth_ticket=${'t'.repeat(43)}`;

    await page.goto(`${completionUrl}#${credentialFragment}`);

    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/${prefix}/login-complete/\\?app=${profile}$`, 'u'));
    await expect(page.getByRole('button', { name: openButton })).toBeVisible();
    await page.waitForTimeout(400);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    expect(await page.evaluate(() => [sessionStorage.length, localStorage.length])).toEqual([0, 0]);

    await page.getByRole('button', { name: openButton }).click();

    await expect(page).toHaveURL(new RegExp(`/${prefix}/login-complete/\\?app=${profile}$`, 'u'));

    await page.reload();

    await expect(page.getByRole('button', { name: openButton })).toBeVisible();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`390px 的简体中文登录完成页在 ${colorScheme} 模式下显示打开按钮且没有横向溢出`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `/zh-hans/login-complete/?app=development#oauth_flow=${'f'.repeat(43)}&oauth_ticket=${'t'.repeat(43)}`,
    );

    await expect(page.getByRole('button', { name: '打开 Pressay' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `../../artifacts/google-login/complete-${colorScheme}.png` });
  });
}
