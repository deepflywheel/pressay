import { expect, test, type BrowserContext } from '../fixtures';

async function captureCounts(context: BrowserContext, responseStatus = 204) {
  const counts: string[] = [];
  const external: string[] = [];
  await context.route(/https:\/\/[^/]*(?:posthog\.com|delve\.co)\//u, async (route) => {
    external.push(route.request().url());
    await route.abort();
  });
  // The header reads the session for the account menu as usual, and the results are not counted if not used.
  await context.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({ status: 401 }),
  );
  await context.route('**/api/v1/website-traffic', async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    expect(request.method()).toBe('POST');
    expect(headers.origin).toBe(new URL(request.url()).origin);
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    const event = request.postDataJSON().event;
    expect(['page_view', 'download_click']).toContain(event);
    expect(request.postDataJSON()).toEqual({ event });
    counts.push(event);
    await route.fulfill({ status: responseStatus });
  });
  return { counts, external };
}

for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
  test(`${prefix} 无弹窗，只发无凭据总体计数并清理旧访客缓存`, async ({
    page,
    context,
    baseURL,
  }) => {
    const analyticsRequests = await captureCounts(context);
    await context.addCookies([{ name: 'pressay_session', value: 'synthetic', url: baseURL! }]);
    await context.addInitScript(() => {
      localStorage.setItem('pressay.website-analytics', '{"distinct_id":"legacy"}');
      localStorage.setItem('pressay.website-analytics-consent', '{"choice":"accepted"}');
    });
    await page.goto(`/${prefix}/?utm_term=synthetic&ticket=synthetic#synthetic`, {
      referer: 'https://synthetic.example/private',
    });
    await expect.poll(() => analyticsRequests.counts).toEqual(['page_view']);

    await expect(page.locator('[data-analytics-panel]')).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((key) => key.startsWith('pressay.website-analytics')),
      ),
    ).toEqual([]);
    expect(analyticsRequests.external).toEqual([]);
  });
}

test('仅计算真实下载点击和手动重试，计数失败时仍可下载', async ({ page, context }) => {
  const analyticsRequests = await captureCounts(context, 503);
  await page.goto('/en/');
  await expect.poll(() => analyticsRequests.counts).toEqual(['page_view']);
  await page.locator('#modes').scrollIntoViewIfNeeded();
  await page.locator('header a[href="/en/download/"]:visible').click();

  await expect(page).toHaveURL(/\/en\/download\/$/u);
  await expect.poll(() => analyticsRequests.counts).toEqual(['page_view', 'page_view']);

  const mac = page.locator('[data-download-ready-href="/en/download/ready/"]');
  const installer = new URL((await mac.getAttribute('href'))!, page.url()).href;
  let installerRequests = 0;
  await page.route(installer, async (route) => {
    await route.fulfill({
      body: 'synthetic installer',
      contentType: 'application/octet-stream',
      headers: { 'content-disposition': 'attachment; filename="Pressay.dmg"' },
    });
    installerRequests++;
  });
  await page.evaluate(() => {
    const link = document.querySelector<HTMLAnchorElement>('[data-download-file]')!;
    link.addEventListener('click', (event) => event.preventDefault(), {
      capture: true,
      once: true,
    });
    link.click();
  });

  await mac.click();
  await expect.poll(() => installerRequests).toBe(1);

  await expect(page).toHaveURL(/\/en\/download\/ready\/$/u);
  await expect
    .poll(() => analyticsRequests.counts)
    .toEqual(['page_view', 'page_view', 'download_click']);

  await page.locator('[data-download-file]').click();
  await expect.poll(() => installerRequests).toBe(2);
  await expect
    .poll(() => analyticsRequests.counts)
    .toEqual(['page_view', 'page_view', 'download_click', 'download_click']);

  expect(analyticsRequests.external).toEqual([]);
});

test('外部脚本不可用时，安装指引首次手动重试仍只计一次下载', async ({ page, context }) => {
  const { counts } = await captureCounts(context);
  await page.route('**/*.js', (route) => route.abort());
  await page.goto('/en/download/ready/');
  const retry = page.locator('[data-download-file]');
  const installer = new URL((await retry.getAttribute('href'))!, page.url()).href;
  await page.route(installer, (route) =>
    route.fulfill({
      body: 'synthetic installer',
      contentType: 'application/octet-stream',
      headers: { 'content-disposition': 'attachment; filename="Pressay.dmg"' },
    }),
  );

  const download = page.waitForEvent('download');
  await retry.click();
  expect((await download).url()).toBe(installer);
  await expect.poll(() => counts).toEqual(['download_click']);
});
