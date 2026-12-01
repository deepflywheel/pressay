import { expect, test } from '../fixtures';

test('旧公测URL显示结束状态，未登录保留回跳，登录后不领取、签票或下单', async ({ page }) => {
  let signedIn = false;
  const writes: string[] = [];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') writes.push(url.pathname);
    if (url.pathname === '/api/v1/auth/website-sessions/current') {
      await route.fulfill(
        signedIn
          ? {
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                user: {
                  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                  email: 'owner@example.com',
                  createdAt: '2026-09-01T00:00:00.000Z',
                },
                entitlement: { source: 'free' },
              }),
            }
          : { status: 401, body: '{}' },
      );
    } else await route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('/en/claim-pro/');

  await expect(page).toHaveURL(/\/en\/login\/\?next=%2Fen%2Fclaim-pro%2F$/u);
  await page.waitForLoadState('networkidle');
  signedIn = true;
  await page.goto('/en/claim-pro/');

  await expect(page.locator('[data-claim-title]')).toHaveText('The free beta has ended');
  await expect(page.locator('[data-claim-pro]')).toContainText('owner@example.com');
  await expect(page.locator('[data-claim-message]')).toContainText(
    'Free includes unlimited words. You get a weekly quota of 5,000 words.',
  );
  await expect(page.locator('[data-claim-pro] a[href="/en/subscribe/"]')).toBeVisible();
  await expect(page.locator('[data-claim-pro] a[href="/en/download/"]')).toBeVisible();
  await expect(page.locator('a[href^="pressay"]')).toHaveCount(0);
  expect(writes).toEqual([]);
});
