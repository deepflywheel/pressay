import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';
import { BILLING_COPY } from '../../../src/content/billing';

for (const [prefix, locale] of [
  ['en', 'en-US'],
  ['zh-hans', 'zh-CN'],
  ['zh-hant', 'zh-TW'],
] as const) {
  for (const narrow of [false, true])
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`账单三卡 ${prefix} ${narrow ? 'narrow' : 'wide'} ${colorScheme}`, async ({
        page,
      }, info) => {
        const account = await mockBilling(page, true);
        await page.route('**/api/v1/billing/account', (route) =>
          route.fulfill({
            json: {
              ...account,
              storeSubscriptions: [
                ...[
                  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                ].map((id) => ({
                  id,
                  provider: 'apple',
                  interval: 'year',
                  productId: 'pressay_pro_yearly_v1',
                  basePlanId: null,
                  status: 'ended',
                  autoRenews: false,
                  accessExpiresAt: null,
                  managementUrl: 'https://apps.apple.com/account/subscriptions',
                  canSwitchInterval: false,
                })),
                {
                  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                  provider: 'google_play',
                  interval: 'month',
                  productId: 'pressay_pro',
                  basePlanId: 'monthly',
                  status: 'ended',
                  autoRenews: false,
                  accessExpiresAt: null,
                  managementUrl: 'https://play.google.com/store/account/subscriptions',
                  canSwitchInterval: false,
                },
              ],
            },
          }),
        );
        await page.setViewportSize({ width: narrow ? 390 : 1280, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${prefix}/billing-subscription/`);
        const panel = page.locator('[data-billing-page]');
        const cards = panel.locator('[data-slot="card"]');

        await expect(cards).toHaveCount(3);
        await expect(cards.nth(0)).toContainText('billing-test@example.com');
        await expect(
          cards.nth(0).getByRole('button', { name: BILLING_COPY.signOut[locale], exact: true }),
        ).toBeVisible();
        await expect(
          cards
            .nth(0)
            .getByRole('button', { name: BILLING_COPY.deleteAccount[locale], exact: true }),
        ).toBeVisible();
        await expect(cards.nth(1).getByRole('heading')).toHaveText(BILLING_COPY.payment[locale]);
        await expect(cards.nth(1).getByRole('button')).toHaveText(BILLING_COPY.receipt[locale]);
        await expect(cards.nth(1).locator('time')).toContainText('UTC');
        await expect(cards.nth(1).locator('time')).toHaveAttribute(
          'datetime',
          '2027-01-02T00:00:00Z',
        );
        await expect(cards.nth(2).getByRole('heading')).toHaveText(
          BILLING_COPY.subscriptionHeading[locale],
        );
        await expect(cards.nth(2).getByRole('button')).toHaveText(
          BILLING_COPY.subscription[locale],
        );
        await expect(panel.getByRole('button')).toHaveCount(4);
        // pressay-rf-2026-11-09-2: Multiple store histories should not generate management or purchase record entries.
        await expect(panel.locator('a[href*="apple.com"], a[href*="google.com"]')).toHaveCount(0);
        const refund = panel.locator(`a[href="/${prefix}/refund/"]`);

        await expect(cards.nth(0).locator(`a[href="/${prefix}/refund/"]`)).toHaveCount(1);
        await expect(refund).toHaveText(BILLING_COPY.refundVerb[locale]);
        const deleteButton = cards
          .nth(0)
          .getByRole('button', { name: BILLING_COPY.deleteAccount[locale], exact: true });

        expect((await refund.boundingBox())!.y).toBeGreaterThan(
          (await deleteButton.boundingBox())!.y,
        );
        if (prefix !== 'en') {
          await page.locator('[data-session-menu] button').click();
          await expect(page.getByRole('menuitem', { name: '登出', exact: true })).toBeVisible();
          await expect(page.getByRole('menuitem', { name: '注销', exact: true })).toHaveCount(0);
          await page.keyboard.press('Escape');
        }

        await expect(refund.locator('..').locator('..')).toHaveJSProperty('tagName', 'P');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({ path: info.outputPath('billing-management.png'), fullPage: true });
      });
    }
}

test('320 像素英文账单页完整显示免费方案和选购入口，长邮箱不撑宽页面', async ({ page }) => {
  await mockBilling(page);
  const email = 'pressay.billing-and-subscription.receipts+notification@example.com';
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({
      json: {
        user: {
          id: 'a2f5c0de-6d1f-4c8e-9d5a-3b1f9e2c7a41',
          email,
          createdAt: '2026-01-01T00:00:00Z',
        },
        entitlement: { source: 'free' },
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/en/billing-subscription/');
  const panel = page.locator('[data-billing-page]');
  await expect(panel.locator('[data-current-plan]')).toContainText('Pressay Free');
  await expect(panel.locator('[data-user-content]')).toHaveText(email);
  const choose = panel.getByRole('link', { name: BILLING_COPY.subscribe['en-US'], exact: true });
  await expect(choose).toHaveAttribute('href', '/en/subscribe/');
  await choose.scrollIntoViewIfNeeded();
  await expect(choose).toBeInViewport({ ratio: 1 });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('查看收据与管理订阅均即时生成本人 Portal，外站返回后重新获取地址', async ({
  page,
  baseURL,
}) => {
  await mockBilling(page, true);
  let requests = 0;
  await page.route('**/api/v1/billing/portal-sessions', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ locale: 'en-US' });
    requests++;
    return route.fulfill({ json: { url: 'https://billing.stripe.com/p/session/test' } });
  });
  await page.route('https://billing.stripe.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<a href="${baseURL}/en/billing-subscription/">Return to Pressay</a>`,
    }),
  );
  await page.goto('/en/billing-subscription/');
  for (const name of ['View receipts', 'Manage subscription']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page).toHaveURL('https://billing.stripe.com/p/session/test');
    await page.getByRole('link', { name: 'Return to Pressay' }).click();
    await expect(page).toHaveURL(`${baseURL}/en/billing-subscription/`);
  }

  expect(requests).toBe(2);
});

test('登出确认可取消；网络失败保留账户，重试成功返回首页', async ({ page, baseURL }) => {
  await mockBilling(page, true);
  let signouts = 0;
  await page.route('**/api/v1/auth/website-sessions/current', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    signouts++;
    return route.fulfill({
      status: signouts === 1 ? 503 : 204,
      body: signouts === 1 ? '{"code":"upstream_unavailable"}' : '',
    });
  });
  await page.goto('/en/billing-subscription/');
  const open = page
    .locator('[data-billing-page]')
    .getByRole('button', { name: 'Sign out', exact: true });
  await open.click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  expect(signouts).toBe(0);
  await open.click();
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();

  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page.locator('[data-billing-page]')).toContainText('billing-test@example.com');

  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();

  await expect(page).toHaveURL(`${baseURL}/en/`);
  expect(signouts).toBe(2);
});

async function mockDeletion(page: Page) {
  await page.route('**/api/v1/me/deletion-auth', (route) => {
    const request = route.request().postDataJSON();
    if (request.action === 'options')
      return route.fulfill({
        json: { kind: 'options', methods: ['email_otp'], current: 'email_otp' },
      });
    expect(request).toEqual({
      action: 'email',
      challengeToken: 'test-challenge',
      emailOtpCode: '123456',
    });
    return route.fulfill({ json: { kind: 'verified', proof: 'p'.repeat(43) } });
  });
}

test('删号向当前邮箱发送验证码，焦点切换保留步骤，复验后单独确认并可重试', async ({
  page,
  baseURL,
}) => {
  await mockBilling(page, true);
  await mockDeletion(page);
  let sends = 0;
  let deletes = 0;
  await page.route('**/api/v1/browser/auth/email-otp/challenges', (route) => {
    sends++;
    expect(route.request().postDataJSON()).toEqual({
      email: 'billing-test@example.com',
      locale: 'en-US',
    });
    return route.fulfill({ json: { challengeToken: 'test-challenge', resendAfterSeconds: 60 } });
  });
  await page.route('**/api/v1/me', (route) => {
    deletes++;
    expect(route.request().method()).toBe('DELETE');
    expect(route.request().postDataJSON()).toEqual({ proof: 'p'.repeat(43) });
    return route.fulfill({
      status: deletes === 1 ? 503 : 204,
      body: deletes === 1 ? '{"code":"upstream_unavailable"}' : '',
    });
  });
  await page.goto('/en/billing-subscription/');
  await page
    .locator('[data-billing-page]')
    .getByRole('button', { name: 'Delete account', exact: true })
    .click();
  const dialog = page.getByRole('alertdialog');
  const send = dialog.getByRole('button', { name: /Send verification code/ });
  const verify = dialog.getByRole('button', { name: 'Verify', exact: true });
  const confirm = dialog.getByRole('button', { name: 'Permanently delete account', exact: true });
  await expect(dialog.locator('[data-user-content]')).toHaveText('billing-test@example.com');
  await expect(dialog.locator('input[type=email]')).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
  await send.click();

  await expect(dialog.getByLabel('Verification code', { exact: true })).toBeVisible();
  await expect(send).toBeDisabled();
  expect(sends).toBe(1);
  const revalidated = page.waitForResponse((response) =>
    response.url().endsWith('/billing/account'),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await revalidated;

  await expect(dialog.getByLabel('Verification code', { exact: true })).toBeEnabled();

  await dialog.getByLabel('Verification code', { exact: true }).fill('12345');

  await expect(verify).toBeDisabled();
  await dialog.getByLabel('Verification code', { exact: true }).fill('123456');
  await verify.click();
  await expect(confirm).toBeEnabled();
  expect(deletes).toBe(0);
  await confirm.click();

  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(`${baseURL}/en/billing-subscription/`);

  await confirm.click();

  await expect(page).toHaveURL(`${baseURL}/en/`);
  expect(deletes).toBe(2);
});

test('验证码在途请求被焦点重验取消后可重试；账户变化关闭旧确认', async ({ page }) => {
  await mockBilling(page, true);
  await mockDeletion(page);
  let sends = 0;
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/browser/auth/email-otp/challenges', async (route) => {
    if (++sends === 1) await delayed;
    await route.fulfill({ json: { challengeToken: 'test-challenge', resendAfterSeconds: 60 } });
  });
  await page.goto('/en/billing-subscription/');
  await page
    .locator('[data-billing-page]')
    .getByRole('button', { name: 'Delete account', exact: true })
    .click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.locator('[data-user-content]')).toHaveText('billing-test@example.com');
  const sent = page.waitForRequest('**/api/v1/browser/auth/email-otp/challenges');
  const send = dialog.getByRole('button', { name: /Send verification code/ });
  await send.click();
  await sent;
  const refresh = page.waitForResponse((response) => response.url().endsWith('/billing/account'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refresh;

  await expect(send).toBeEnabled();
  release();
  await send.click();

  await expect(dialog.getByLabel('Verification code', { exact: true })).toBeVisible();
  expect(sends).toBe(2);
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({
      json: {
        user: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          email: 'other@example.com',
          createdAt: '2026-11-02T00:00:00Z',
        },
        entitlement: { source: 'free' },
      },
    }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('pressay:auth-changed')));

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-billing-page]')).toContainText('other@example.com');
});
