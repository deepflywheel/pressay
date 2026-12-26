import { expect, test } from '../fixtures';
import { LEGAL_UPDATED } from '../../../src/content/legal';

test('邮箱验证码在宽屏和窄屏都分成两组，六个输入格与登录按钮左右对齐', async ({ page }) => {
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({ status: 401, json: { code: 'unauthorized' } }),
  );
  await page.route('**/api/v1/browser/auth/email-otp/challenges', (route) =>
    route.fulfill({ json: { challengeToken: 'layout', resendAfterSeconds: 60 } }),
  );
  await page.goto('/zh-hans/login/');
  await page.locator('[data-email]').fill('owner@example.com');
  await page.locator('[data-send]').click();
  await expect(page.locator('[data-code-form]')).toBeVisible();
  const slots = page.locator('[data-code-form] [data-slot="input-otp-slot"]');
  await expect(slots).toHaveCount(6);
  await expect(page.locator('[data-code-form] [data-slot="input-otp-group"]')).toHaveCount(2);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const first = (await slots.first().boundingBox())!;
    const last = (await slots.last().boundingBox())!;
    const button = (await page.locator('[data-verify]').boundingBox())!;
    expect(first.x).toBeCloseTo(button.x, 0);
    expect(last.x + last.width).toBeCloseTo(button.x + button.width, 0);
    expect(first.y).toBe(last.y);
    expect(last.x + last.width).toBeLessThanOrEqual(width);
  }
});

test('OTP access gate 执行挑战、输入清洗与可修正错误恢复', async ({ page }) => {
  await page.route('**/api/v1/auth/website-sessions/current', async (route) => {
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'unauthorized' }),
    });
  });
  await page.route('**/api/v1/browser/auth/email-otp/challenges', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({
      email: 'owner@example.com',
      locale: 'en-US',
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ challengeToken: 'challenge-1', resendAfterSeconds: 0 }),
    });
  });
  await page.route('**/api/v1/auth/website-sessions', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      grantType: 'email_otp',
      challengeToken: 'challenge-1',
      emailOtpCode: '123456',
      legalAcceptance: {
        termsVersion: LEGAL_UPDATED.terms,
        privacyVersion: LEGAL_UPDATED.privacy,
        locale: 'en-US',
      },
    });
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'otp_invalid' }),
    });
  });

  await page.goto('/en/login/');
  await page.locator('input[name="email"]').fill('  OWNER@EXAMPLE.COM  ');
  await page.locator('[data-email-form] button[type="submit"]').click();

  await expect(page.locator('[data-code-form]')).toBeVisible();
  const code = page.locator('input[name="code"]');
  // HeroUI InputOTP: Key-by-key rejection of non-digits. Inputs mixed characters, with only digits remaining after skipping.
  await code.pressSequentially('12a34b56');

  await expect(code).toHaveValue('123456');
  // Up to six digits: Pressing the spacebar after filling the field will not increase the number to seven digits (the space cursor in InputOTP stops at the last digit, and pressing the key will overwrite it). Using the backspace key can correct the last digit.
  await code.press('7');

  await expect(code).toHaveValue(/^12345\d$/u);
  await code.press('Backspace');
  await code.press('6');

  await expect(code).toHaveValue('123456');

  await page.locator('[data-code-form] button[type="submit"]').click();
  // Field error: HeroUI field error is visible close to the verification code. Each cell of the verification code has invalid entries.
  await expect(page.locator('[data-code-error]')).toBeVisible();
  await expect(page.locator('[data-code-error]')).toContainText(/incorrect/i);
  await expect(
    page.locator('[data-code-form] [data-slot="input-otp-slot"][data-invalid="true"]'),
  ).toHaveCount(6);
  await expect(page.locator('[data-message]')).toHaveText('');
  await expect(code).toHaveValue('');
  await expect(code).toBeFocused();
  await expect(page.locator('[data-code-form]')).toBeVisible();
});

test('邮箱验证码成功创建 Cookie 会话后回当前语言首页，页头切到已登录', async ({ page }) => {
  // The login page script and the header script check the session once each, in a random order: the session state is determined only by whether 'POST was successful', and does not depend on the number of reads.
  let signedIn = false;
  await page.route('**/api/v1/auth/website-sessions/current', async (route) => {
    expect(route.request().method()).toBe('GET');
    // Contract: GET current successfully returned `{ user: AUTH_USER }`, not session.
    await route.fulfill(
      signedIn
        ? {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              user: {
                id: 'a2f5c0de-6d1f-4c8e-9d5a-3b1f9e2c7a41',
                email: 'owner@example.com',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            }),
          }
        : {
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ code: 'unauthorized' }),
          },
    );
  });
  await page.route('**/api/v1/browser/auth/email-otp/challenges', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ email: 'owner@example.com', locale: 'en-US' });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ challengeToken: 'challenge-1', resendAfterSeconds: 0 }),
    });
  });
  await page.route('**/api/v1/auth/website-sessions', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({
      grantType: 'email_otp',
      challengeToken: 'challenge-1',
      emailOtpCode: '123456',
      legalAcceptance: {
        termsVersion: LEGAL_UPDATED.terms,
        privacyVersion: LEGAL_UPDATED.privacy,
        locale: 'en-US',
      },
    });
    // Contract: The POST website-sessions operation is successful with a status of 204 No Content. The token is only set in the Set-Cookie header.
    signedIn = true;
    await route.fulfill({ status: 204 });
  });

  await page.goto('/en/login/');
  await page.locator('input[name="email"]').fill('owner@example.com');
  await page.locator('[data-email-form] button[type="submit"]').click();
  await page.locator('input[name="code"]').fill('123456');
  await page.locator('[data-code-form] button[type="submit"]').click();

  // No? When moving to the next page, the current language will be returned. The page header will switch to the logged-in state for the new session.
  await expect(page).toHaveURL(/\/en\/$/u);
  await expect(page.locator('[data-session-menu]')).toBeVisible();
  await expect(page.locator('header [data-mac-download]')).toBeHidden();
});

test.describe('窄屏账户菜单', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } });

  test('已登录用户轻触头像后，长邮箱完整换行，账单和登出操作均在屏内', async ({ page }) => {
    const email = 'pressay-long-account-for-mobile-layout-testing@example.com';
    await page.route('**/api/v1/auth/website-sessions/current', (route) =>
      route.fulfill({
        json: {
          user: {
            id: 'a2f5c0de-6d1f-4c8e-9d5a-3b1f9e2c7a41',
            email,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        },
      }),
    );
    await page.goto('/zh-hans/pricing/');
    const trigger = page.getByRole('button', { name: '账户', exact: true });
    await trigger.tap();
    const menu = page.getByRole('menu', { name: '账户' });
    const address = menu.locator('[data-session-email]');
    await expect(address).toHaveText(email);
    await expect(page.locator('[data-slot="dropdown-popover"]')).not.toHaveAttribute(
      'data-entering',
      'true',
    );
    await expect(menu).toBeInViewport({ ratio: 1 });
    expect(
      await address.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.clientHeight > 1.5 * parseFloat(getComputedStyle(el).lineHeight),
      ),
    ).toBe(true);
    const billing = menu.getByRole('menuitem', { name: '账单与订阅', exact: true });
    await expect(billing).toHaveAttribute('href', '/zh-hans/billing-subscription/');
    for (const item of [billing, menu.getByRole('menuitem', { name: '登出', exact: true })]) {
      await expect(item).toBeInViewport({ ratio: 1 });
      expect((await item.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await page.touchscreen.tap(8, 360);
    await expect(menu).toBeHidden();
  });
});

for (const scenario of [
  {
    name: 'light-wide',
    colorScheme: 'light',
    width: 1280,
    reducedMotion: 'no-preference',
    keyboard: false,
  },
  {
    name: 'dark-wide',
    colorScheme: 'dark',
    width: 1280,
    reducedMotion: 'no-preference',
    keyboard: false,
  },
  {
    name: 'light-narrow',
    colorScheme: 'light',
    width: 430,
    reducedMotion: 'no-preference',
    keyboard: false,
  },
  {
    name: 'dark-narrow-reduced-keyboard',
    colorScheme: 'dark',
    width: 430,
    reducedMotion: 'reduce',
    keyboard: true,
  },
] as const) {
  test(`已登录时页头显示邮箱与注销，确认后用契约 DELETE 退出并留在当前页 ${scenario.name}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 720 });
    await page.emulateMedia({
      colorScheme: scenario.colorScheme,
      reducedMotion: scenario.reducedMotion,
    });
    const methods: string[] = [];
    let signedOut = false;
    await page.route('**/api/v1/auth/website-sessions/current', async (route) => {
      const method = route.request().method();
      methods.push(method);
      if (method === 'GET') {
        await route.fulfill(
          signedOut
            ? {
                status: 401,
                contentType: 'application/json',
                body: JSON.stringify({ code: 'unauthorized' }),
              }
            : {
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                  user: {
                    id: 'a2f5c0de-6d1f-4c8e-9d5a-3b1f9e2c7a41',
                    email: 'owner@example.com',
                    createdAt: '2026-01-01T00:00:00.000Z',
                  },
                }),
              },
        );
        return;
      }
      expect(method).toBe('DELETE');
      signedOut = true;
      await route.fulfill({ status: 204 });
    });

    await page.goto('/en/pricing/');

    await expect(page.locator('[data-session-menu]')).toBeVisible();
    await expect(page.locator('header [data-mac-download]')).toBeHidden();
    const trigger = page.locator('[data-session-menu] button');
    if (scenario.keyboard) await trigger.press('ArrowDown');
    else await trigger.hover();

    await expect(page.locator('[data-session-email]')).toBeVisible();
    await expect(page.locator('[data-session-email]')).toHaveText('owner@example.com');
    await expect(page.locator('[data-slot="dropdown-popover"]')).not.toHaveAttribute(
      'data-entering',
      'true',
    );
    if (scenario.keyboard) {
      await expect(
        page.getByRole('menuitem', { name: 'Billing & subscription', exact: true }),
      ).toBeFocused();
      await page
        .getByRole('menuitem', { name: 'Billing & subscription', exact: true })
        .press('ArrowDown');
      await expect(page.locator('[data-sign-out]')).toBeFocused();
    }
    if (scenario.keyboard) await page.locator('[data-sign-out]').press('Enter');
    else await page.locator('[data-sign-out]').click();

    await expect(page.locator('[data-sign-out-dialog]')).toBeVisible();
    await expect(page.locator('[data-slot="alert-dialog-backdrop"]')).not.toHaveAttribute(
      'data-entering',
      'true',
    );
    await page.screenshot({
      path: testInfo.outputPath('sign-out-dialog.png'),
      animations: 'disabled',
    });
    await page.locator('[data-sign-out-confirm]').click();

    // After logging out, stay on the current page, and return to the unlogged state after refreshing.
    await expect(page).toHaveURL(/\/en\/pricing\/$/u);
    await expect(page.locator('[data-session-menu]')).toBeHidden();
    await expect(page.locator('header [data-mac-download]')).toBeVisible();
    // The header and pricing pages are checked once each, and DELETE is only issued once, occurring at least after one GET request.
    expect(methods.filter((method) => method === 'DELETE')).toHaveLength(1);
    expect(methods.indexOf('DELETE')).toBeGreaterThan(0);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Google 登录从首屏跳转并清除回调票据（${colorScheme}）`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme });
    await page.route('**/api/v1/auth/website-sessions/current', (route) =>
      route.fulfill({ status: 401, body: '{}' }),
    );
    let flowId = '';
    await page.route('**/api/v1/auth/oauth/google/start', async (route) => {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        client: 'web',
        legalAcceptance: {
          locale: 'en-US',
          termsVersion: LEGAL_UPDATED.terms,
          privacyVersion: LEGAL_UPDATED.privacy,
        },
      });
      expect(body.returnUrl).toBe(`${new URL(route.request().url()).origin}/en/login/`);
      expect(body.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(body).not.toHaveProperty('codeVerifier');
      flowId = body.flowId;
      await route.fulfill({
        json: {
          authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=browser-test',
        },
      });
    });
    await page.route('https://accounts.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Google authorization fixture</h1>' }),
    );
    await page.route('**/api/v1/auth/website-sessions', async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        grantType: 'google_oauth',
        ticket: 't'.repeat(43),
      });
      expect(await page.evaluate(() => location.hash)).toBe('');
      expect(await page.evaluate(() => sessionStorage.getItem('pressay.google'))).toBeNull();
      await route.fulfill({ status: 204 });
    });
    await page.goto('/en/login');

    await expect(
      page.getByRole('button', { name: 'Continue with Google', exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`login-${colorScheme}.png`),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Continue with Google', exact: true }).click();

    await expect(page).toHaveURL(/^https:\/\/accounts.google.com\//);

    await page.goto(`/en/login/#oauth_flow=${flowId}&oauth_ticket=${'t'.repeat(43)}`);

    await expect(page).toHaveURL(/\/en\/$/);
  });
}
