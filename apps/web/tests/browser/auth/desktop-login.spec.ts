import { expect, test } from '../fixtures';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const flow = 'f'.repeat(43);
const challenge = 'c'.repeat(43);
const hash = `#flow=${flow}&challenge=${challenge}`;
const receipt = { 'X-Pressay-Login-Receipt': 'a'.repeat(64) };
for (const [prefix, title] of [
  ['en', 'Continue in Pressay'],
  ['zh-hans', '返回 Pressay'],
  ['zh-hant', '返回 Pressay'],
]) {
  test(`${prefix}: 登录前保留上下文，邮箱登录后即签票回 App，重载后改为点击确认`, async ({
    page,
  }) => {
    let signedIn = false;
    const issues: unknown[] = [];
    await page.route('**/api/v1/auth/website-sessions/current', (route) => {
      if (route.request().method() === 'DELETE') {
        signedIn = false;
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({
        status: signedIn ? 200 : 401,
        headers: signedIn ? receipt : {},
        contentType: 'application/json',
        body: signedIn
          ? JSON.stringify({
              user: {
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                email: 'test@example.com',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            })
          : '{}',
      });
    });
    await page.route('**/api/v1/browser/auth/email-otp/challenges', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"challengeToken":"test","resendAfterSeconds":0}',
      }),
    );
    await page.route('**/api/v1/auth/website-sessions', (route) => {
      signedIn = route.request().method() !== 'DELETE';
      return route.fulfill({ status: 204, headers: receipt });
    });
    await page.route('**/api/v1/auth/handoff-tickets', (route) => {
      issues.push(route.request().postDataJSON());
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ticket: 't'.repeat(43),
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }),
      });
    });
    await page.goto(`/${prefix}/desktop-login/${hash}`);

    await expect(page).toHaveURL(new RegExp(`/${prefix}/login/`));
    await page.locator('[data-email]').fill('test@example.com');
    await page.locator('[data-email-form] button[type=submit]').click();
    await page.locator('[data-code]').fill('123456');
    await page.locator('[data-code-form] button[type=submit]').click();

    await expect(page).toHaveURL(new RegExp(`/${prefix}/desktop-login/$`));
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('[data-status]')).toContainText('test@example.com');
    // The session is created during this process. You can return to the confirmation page to sign up for the ticket, without having to click any buttons. The manual buttons remain active, serving as a backup option in case the automatic activation fails.
    const issued = {
      codeChallenge: challenge,
      expectedUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    };
    await expect.poll(() => issues).toEqual([issued]);

    await expect(page.locator('[data-open]')).toBeVisible();

    await page.locator('[data-change-account]').click();

    await expect(page).toHaveURL(new RegExp(`/${prefix}/login/`));
    await page.locator('[data-email]').fill('test@example.com');
    await page.locator('[data-email-form] button[type=submit]').click();
    await page.locator('[data-code]').fill('123456');
    await page.locator('[data-code-form] button[type=submit]').click();

    await expect(page).toHaveURL(new RegExp(`/${prefix}/desktop-login/$`));

    await expect.poll(() => issues).toEqual([issued, issued]);
    // The automatically invoked external protocol jump may conflict with the reopening process (ERR_ABORTED), and retrying should be performed until the page is actually loaded.
    await expect(async () => {
      await page.goto(`/${prefix}/desktop-login/`);
    }).toPass();
    await expect(page.locator('[data-open]')).toBeVisible();
    expect(issues).toHaveLength(2);
    await page.locator('[data-open]').click();
    await expect.poll(() => issues).toEqual([issued, issued, issued]);
  });
}
test('交接页未登录时发起跳转，其他标签页先登录后刷新原页仍需确认', async ({ page, context }) => {
  const issues: unknown[] = [];
  let otherLogin = false;
  await context.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill(
      otherLogin
        ? {
            status: 200,
            headers: receipt,
            json: {
              user: {
                id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                email: 'other@example.com',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            },
          }
        : { status: 401, json: {} },
    ),
  );
  await context.route('**/api/v1/browser/auth/email-otp/challenges', (route) =>
    route.fulfill({ json: { challengeToken: 'test', resendAfterSeconds: 0 } }),
  );
  await context.route('**/api/v1/auth/website-sessions', (route) => {
    otherLogin = true;
    return route.fulfill({ status: 204, headers: receipt });
  });
  await context.route('**/api/v1/auth/handoff-tickets', (route) => {
    issues.push(route.request().postDataJSON());
    return route.fulfill({ json: { ticket: 't'.repeat(43) } });
  });
  await page.goto(`/en/desktop-login/${hash}`);
  // Wait for the login page's own session check before signing in elsewhere.
  await expect(page.locator('[data-email]')).toBeFocused();
  const other = await context.newPage();
  await other.goto('/en/login/');
  await other.locator('[data-email]').fill('other@example.com');
  await other.locator('[data-email-form] button[type=submit]').click();
  await other.locator('[data-code]').fill('123456');
  await other.locator('[data-code-form] button[type=submit]').click();
  await expect(other).toHaveURL(/\/en\/$/u);
  await other.close();
  await page.reload();
  await expect(page.locator('[data-status]')).toContainText('other@example.com');
  await expect(page.locator('[data-open]')).toBeEnabled();
  expect(issues).toHaveLength(0);
  await page.locator('[data-open]').click();
  await expect
    .poll(() => issues)
    .toEqual([
      { codeChallenge: challenge, expectedUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    ]);
});

for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
  test(`${prefix}: 会话检查聚焦滚动即时完成，邮箱首次按压保持命中`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 360 });
    let release!: () => void;
    const session = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/auth/website-sessions/current', async (route) => {
      await session;
      await route.fulfill({ status: 401, json: {} });
    });
    await page.goto(`/${prefix}/login/`);

    await expect(page.locator('[data-send]')).toBeEnabled();
    // The first screen should be scrolled away before the conversation query is completed; the focus should immediately scroll back to the visible area, without continuing to the next press.
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'instant' }));

    await expect(page.locator('.site-header')).toHaveAttribute('data-scrolled', '');

    await page
      .locator('.site-header-bar')
      .evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );

    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
    release();

    await expect(page.locator('[data-email]')).toBeFocused();
    const position = await page.evaluate(() => window.scrollY);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );

    expect(await page.evaluate(() => window.scrollY)).toBe(position);
    await expect(page.locator('[data-email-form]')).toBeVisible();
    await expect(page.locator('[data-email]')).toBeFocused();
    await expect(page.locator('[data-email]')).toBeInViewport();
  });
}

test('缺少交接上下文不给票据；窄屏深色正常呈现', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/zh-hans/desktop-login/');

  await expect(page.locator('[data-status]')).toContainText('登录未能继续');
  await expect(page.locator('[data-open]')).toBeHidden();
  const output = resolve('../../artifacts/web/browser-login');
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: resolve(output, 'desktop-login-dark.png'), fullPage: true });
});

test('Google 跨站往返保留 App 流程，回到交接页即签发票据', async ({ page }) => {
  let signedIn = false;
  let oauthFlow = '';
  const issues: unknown[] = [];
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({
      status: signedIn ? 200 : 401,
      headers: signedIn ? receipt : {},
      json: signedIn
        ? {
            user: {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              email: 'google@example.com',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          }
        : {},
    }),
  );
  await page.route('**/api/v1/auth/oauth/google/start', (route) => {
    oauthFlow = route.request().postDataJSON().flowId;
    return route.fulfill({
      json: { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=desktop-test' },
    });
  });
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Google fixture</h1>' }),
  );
  await page.route('**/api/v1/auth/website-sessions', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ grantType: 'google_oauth' });
    signedIn = true;
    return route.fulfill({ status: 204, headers: receipt });
  });
  await page.route('**/api/v1/auth/handoff-tickets', (route) => {
    issues.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ticket: 't'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString() },
    });
  });
  await page.goto(`/en/desktop-login/${hash}`);
  await page.getByRole('button', { name: 'Continue with Google', exact: true }).click();

  await expect(page).toHaveURL(/^https:\/\/accounts.google.com\//u);

  await page.goto(`/en/login/#oauth_flow=${oauthFlow}&oauth_ticket=${'t'.repeat(43)}`);

  await expect(page).toHaveURL(/\/en\/desktop-login\/$/u);
  await expect(page.locator('[data-status]')).toContainText('google@example.com');
  await expect
    .poll(() => issues)
    .toEqual([
      { codeChallenge: challenge, expectedUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    ]);
});

test('移动端首屏选了 Google 或邮箱：未登录时官网直接进入对应步骤；普通登录链接不能替用户点入口', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  const starts: unknown[] = [];
  await page.route('**/api/v1/auth/oauth/google/start', (route) => {
    starts.push(route.request().postDataJSON());
    return route.fulfill({
      json: { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=mobile-test' },
    });
  });
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Google fixture</h1>' }),
  );
  await page.goto(`/zh-hans/desktop-login/${hash}&method=google`);

  await expect(page).toHaveURL(/^https:\/\/accounts.google.com\//u);
  expect(starts).toEqual([
    expect.objectContaining({
      client: 'web',
      legalAcceptance: expect.objectContaining({ locale: 'zh-CN' }),
    }),
  ]);

  await page.goto(`/en/desktop-login/${hash}&method=email`);

  await expect(page).toHaveURL(/\/en\/login\/\?next=%2Fen%2Fdesktop-login%2F&method=email$/u);
  await expect(page.locator('[data-email-form]')).toBeVisible();
  await expect(page.locator('[data-google]')).toBeHidden();

  await page.goto('/en/login/?method=google');

  await expect(
    page.getByRole('button', { name: 'Continue with Google', exact: true }),
  ).toBeEnabled();
  await expect(page.locator('[data-methods]')).toBeVisible();
  expect(starts).toHaveLength(1);
});

test('登录组件激活前三个入口都不可点击、点了也不吞成别的状态，激活后邮箱往返不影响 Google，首次点击即可跳转', async ({
  page,
}) => {
  let releaseScript!: () => void;
  const scriptReady = new Promise<void>((resolve) => {
    releaseScript = resolve;
  });
  // The login process as a whole is an interactive component: when the script that blocks it is activated, the page remains in a "rendered, not activated" state, which is what slow-network users see.
  await page.route(/\/_astro\/login-flow\.[^/]+\.js$/u, async (route) => {
    await scriptReady;
    await route.continue();
  });
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.route('**/api/v1/auth/oauth/google/start', (route) =>
    route.fulfill({
      json: { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=ready-test' },
    }),
  );
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Google fixture</h1>' }),
  );
  try {
    await page.goto('/en/login/', { waitUntil: 'commit' });
    const google = page.getByRole('button', { name: 'Continue with Google', exact: true });
    const email = page.locator('[data-send]');

    await expect(google).toBeVisible();
    for (const entry of [google, page.locator('[data-apple]'), email])
      await expect(entry).toBeDisabled();
    // Pre-activation forced click, send button remains disabled, no entry to verification page.
    await email.click({ force: true });

    await expect(page.locator('[data-code-form]')).toBeHidden();
    await expect(google).toBeDisabled();
    releaseScript();

    await expect(email).toBeEnabled();
    await expect(page.locator('[data-email-form]')).toBeVisible();

    await google.click();

    await expect(page).toHaveURL(/^https:\/\/accounts.google.com\//u);
  } finally {
    releaseScript();
  }
});

test('Apple 跨站往返保留 App 流程，回到交接页即签发票据', async ({ page }) => {
  let signedIn = false;
  let oauthFlow = '';
  const issues: unknown[] = [];
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({
      status: signedIn ? 200 : 401,
      headers: signedIn ? receipt : {},
      json: signedIn
        ? {
            user: {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              email: 'apple@example.com',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          }
        : {},
    }),
  );
  await page.route('**/api/v1/auth/oauth/apple/start', (route) => {
    oauthFlow = route.request().postDataJSON().flowId;
    return route.fulfill({
      json: { authorizationUrl: 'https://appleid.apple.com/auth/authorize?state=desktop-test' },
    });
  });
  await page.route('https://appleid.apple.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Apple fixture</h1>' }),
  );
  await page.route('**/api/v1/auth/website-sessions', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ grantType: 'apple_oauth' });
    signedIn = true;
    return route.fulfill({ status: 204, headers: receipt });
  });
  await page.route('**/api/v1/auth/handoff-tickets', (route) => {
    issues.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ticket: 't'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString() },
    });
  });
  await page.goto(`/en/desktop-login/${hash}`);
  await page.getByRole('button', { name: 'Continue with Apple', exact: true }).click();

  await expect(page).toHaveURL(/^https:\/\/appleid.apple.com\//u);

  await page.goto(`/en/login/#oauth_flow=${oauthFlow}&oauth_ticket=${'t'.repeat(43)}`);

  await expect(page).toHaveURL(/\/en\/desktop-login\/$/u);
  await expect(page.locator('[data-status]')).toContainText('apple@example.com');
  await expect
    .poll(() => issues)
    .toEqual([
      { codeChallenge: challenge, expectedUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    ]);
});

for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`邮箱优先、第三方入口并排与窄屏外观 ${prefix} ${scheme}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.route('**/api/v1/auth/website-sessions/current', (route) =>
        route.fulfill({ status: 401, json: {} }),
      );
      await page.goto(`/${prefix}/login/`);

      await expect(page.locator('[data-google]')).toBeEnabled();
      await expect(page.locator('[data-apple]')).toBeEnabled();

      const order = await page
        .locator('[data-methods] button')
        .evaluateAll((buttons) =>
          buttons.map((button) =>
            ['send', 'google', 'apple'].find((name) => button.hasAttribute(`data-${name}`)),
          ),
        );

      expect(order).toEqual(['send', 'google', 'apple']);
      const google = await page.locator('[data-google]').boundingBox();
      const apple = await page.locator('[data-apple]').boundingBox();

      expect(google?.y).toBe(apple?.y);
      expect(google?.width).toBeCloseTo(apple!.width, 0);
      const output = resolve('../../artifacts/web/browser-login');
      mkdirSync(output, { recursive: true });
      await page.screenshot({
        path: resolve(output, `apple-login-${prefix}-${scheme}.png`),
        fullPage: true,
      });
    });
  }
}
test('移动端 Apple 入口通过官网直接发起授权', async ({ page }) => {
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.route('**/api/v1/auth/oauth/apple/start', (route) =>
    route.fulfill({
      json: { authorizationUrl: 'https://appleid.apple.com/auth/authorize?state=mobile-test' },
    }),
  );
  await page.route('https://appleid.apple.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Apple fixture</h1>' }),
  );
  await page.goto(`/zh-hans/desktop-login/${hash}&method=apple`);

  await expect(page).toHaveURL(/^https:\/\/appleid.apple.com\//u);
});
