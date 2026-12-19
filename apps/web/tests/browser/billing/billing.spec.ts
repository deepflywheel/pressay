import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  BILLING_ORDER_VIEW_SCHEMA,
  CREATE_BILLING_ORDER_REQUEST_SCHEMA,
  GET_BILLING_ACCOUNT_RESPONSE_SCHEMA,
  GET_BILLING_OFFERS_RESPONSE_SCHEMA,
  GET_WEBSITE_SESSION_RESPONSE_SCHEMA,
} from '@pressay/contracts';
import { BILLING_COPY } from '../../../src/content/billing';
import { expect, test } from '../fixtures';
import { billingAccount, billingCatalog, billingId, mockBilling } from '../billing-fixture';
const screenshotRoot = path.resolve('../../artifacts/billing-ui');
for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
  for (const narrow of [false, true]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${prefix} ${narrow ? 'narrow' : 'wide'}-${colorScheme} Billing展示和主动确认`, async ({
        page,
      }) => {
        await mockBilling(page);
        await page.setViewportSize({ width: narrow ? 390 : 1280, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(`/${prefix}/subscribe/`);
        const panel = page.locator('[data-billing-page]');
        const radios = page.getByRole('radio');

        await expect(radios).toHaveCount(2);
        const locale = prefix === 'en' ? 'en-US' : prefix === 'zh-hans' ? 'zh-CN' : 'zh-TW';
        await expect(panel).toContainText('billing-test@example.com');
        await expect(panel).toContainText(BILLING_COPY.account[locale]);
        await expect(
          panel.getByRole('button', { name: BILLING_COPY.changeAccount[locale] }),
        ).toBeVisible();
        await expect(panel).toContainText(BILLING_COPY.renewalNotice[locale]);
        await expect(panel).not.toContainText('Deleting your account');
        await expect(radios.nth(0)).toHaveValue('pressay_pro_yearly_usd_v2');
        await expect(radios.nth(1)).toHaveValue('pressay_pro_monthly_usd_v2');
        await expect(radios.nth(0)).toBeChecked();
        await expect(radios.nth(1)).not.toBeChecked();
        await expect(panel.locator('[data-subscribe-monthly]').first()).toContainText('$10.00 USD');
        await expect(panel.locator('[data-subscribe-total]').first()).toContainText('$120.00 USD');
        await expect(panel.locator('[data-subscribe-monthly]').last()).toContainText('$15.00 USD');
        await expect(panel.locator('[data-subscribe-total]').last()).toContainText('$15.00 USD');
        const consent = page.locator('[data-slot="checkbox-content"]');

        await expect(consent.getByRole('link')).toHaveCount(2);
        const terms = consent.locator(`a[href="/${prefix}/terms/"]`);

        await expect(consent.locator(`a[href="/${prefix}/refund/"]`)).toBeVisible();
        await terms.focus();
        const opened = page.waitForEvent('popup');
        await page.keyboard.press('Enter');
        const legalPage = await opened;
        await legalPage.waitForLoadState('domcontentloaded');

        expect(new URL(legalPage.url()).pathname).toBe(`/${prefix}/terms/`);

        await legalPage.close();

        await expect(page.getByRole('checkbox')).not.toBeChecked();
        const submit = panel.locator('button.button--primary');

        await expect(submit).toBeDisabled();
        await radios.nth(0).focus();
        await page.keyboard.press('ArrowDown');

        await expect(radios.nth(1)).toBeChecked();
        await expect(submit).toBeDisabled();

        await page.keyboard.press('ArrowUp');

        await expect(radios.nth(0)).toBeChecked();
        await page.getByRole('checkbox').focus();
        await page.keyboard.press('Space');

        await expect(page.getByRole('checkbox')).toBeChecked();
        await expect(submit).toBeEnabled();
        await expect(panel).toContainText('33%');
        await expect(panel.locator('[data-billing-tax]')).toBeVisible();
        const taxCopy = {
          en: 'applicable tax',
          'zh-hans': '另加适用税费',
          'zh-hant': '另加適用稅費',
        }[prefix]!;

        await expect(panel.locator('[data-subscribe-total]').first()).toContainText(taxCopy);
        await expect(panel.locator('[data-subscribe-total]').last()).toContainText(taxCopy);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        ).toBe(true);
        const indicator = page.locator('[data-slot="checkbox-control"]');

        expect((await indicator.boundingBox())!.height).toBeLessThanOrEqual(32);
        expect(
          (await page.locator('[data-slot="radio-control"]').first().boundingBox())!.height,
        ).toBeLessThanOrEqual(32);
        const groupBox = (await page.getByRole('radiogroup').boundingBox())!;
        const firstRow = (await page.locator('[data-slot="radio-content"]').first().boundingBox())!;
        const secondRow = (await page.locator('[data-slot="radio-content"]').last().boundingBox())!;

        expect(Math.abs(firstRow.y - groupBox.y)).toBeLessThan(2);
        expect(Math.abs(secondRow.y - firstRow.y - firstRow.height)).toBeLessThan(2);

        await page.keyboard.press('Space');

        await expect(page.getByRole('checkbox')).not.toBeChecked();
        await panel.getByRole('heading', { level: 1 }).click();
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

        await expect(page.locator('header')).not.toHaveAttribute('data-scrolled');
        await mkdir(screenshotRoot, { recursive: true });
        await page.screenshot({
          path: path.join(
            screenshotRoot,
            `subscribe-${prefix}-${narrow ? 'narrow' : 'wide'}-${colorScheme}.png`,
          ),
          fullPage: true,
        });
      });
    }
  }
}
test('320 像素英文选购页仅月付可购且报价含税时，不提示另加税费，手选月付并同意后才能继续', async ({
  page,
}) => {
  await mockBilling(page);
  const month = { ...billingCatalog.offers[0]!, taxInclusive: true };
  const account = GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse({
    ...billingAccount,
    purchasableOfferIds: [month.id],
  });
  const catalog = GET_BILLING_OFFERS_RESPONSE_SCHEMA.parse({
    ...billingCatalog,
    offers: [month, billingCatalog.offers[1]],
  });
  await page.route('**/api/v1/billing/account', (route) => route.fulfill({ json: account }));
  await page.route('**/api/v1/billing/offers', (route) => route.fulfill({ json: catalog }));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/en/subscribe/');
  const panel = page.locator('[data-billing-page]');
  const radio = panel.getByRole('radio');
  const consent = panel.getByRole('checkbox');
  const submit = panel.getByRole('button', { name: BILLING_COPY.continue['en-US'], exact: true });
  await expect(radio).toHaveCount(1);
  await expect(radio).toHaveValue(month.id);
  await expect(radio).not.toBeChecked();
  await expect(consent).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await expect(panel.locator('[data-subscribe-total]')).toContainText('$15.00 USD');
  await expect(panel).not.toContainText('applicable tax');
  await expect(panel.locator('[data-billing-tax]')).toHaveCount(0);
  await radio.press('Space');
  await expect(radio).toBeChecked();
  await expect(submit).toBeDisabled();
  await consent.press('Space');
  await expect(submit).toBeEnabled();
  await submit.scrollIntoViewIfNeeded();
  await expect(submit).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

const openOrder = BILLING_ORDER_VIEW_SCHEMA.parse({
  id: billingId,
  offer: billingCatalog.offers[0],
  status: 'pending',
  checkoutState: 'open',
  checkoutUrl: 'https://checkout.stripe.com/c/pay/original',
  checkoutExpiresAt: '2099-01-01T00:00:00Z',
  paidAt: null,
  serviceStartsAt: null,
  serviceEndsAt: null,
  refundedAmountMinor: 0,
  createdAt: '2026-11-02T00:00:00Z',
});

test('320 像素英文付款确认页的长邮箱不撑宽页面，主动继续时重新读取原订单并使用最新付款地址', async ({
  page,
}) => {
  await mockBilling(page);
  const email = 'billing.confirmation+annual-subscription-notifications@example.com';
  const session = GET_WEBSITE_SESSION_RESPONSE_SCHEMA.parse({
    user: { id: billingId, email, createdAt: openOrder.createdAt },
    entitlement: { source: 'free' },
  });
  await page.route('**/api/v1/auth/website-sessions/current', (route) =>
    route.fulfill({ json: session }),
  );
  const latest = BILLING_ORDER_VIEW_SCHEMA.parse({
    ...openOrder,
    checkoutUrl: 'https://checkout.stripe.com/c/pay/refreshed',
  });
  let reads = 0;
  await page.route(`**/api/v1/billing/orders/${billingId}/reconcile`, (route) =>
    route.fulfill({ json: openOrder }),
  );
  await page.route(`**/api/v1/billing/orders/${billingId}`, (route) =>
    route.fulfill({ json: ++reads === 1 ? openOrder : latest }),
  );
  await page.route('https://checkout.stripe.com/**', (route) =>
    route.fulfill({ body: 'Checkout' }),
  );
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto(`/en/billing/return/?orderId=${billingId}`);
  const panel = page.locator('[data-billing-page]');
  const resume = panel.getByRole('button', { name: BILLING_COPY.continue['en-US'], exact: true });
  await expect(resume).toBeEnabled();
  await expect(panel).toContainText(BILLING_COPY.month['en-US']);
  await expect(panel.locator('[data-subscribe-total]')).toContainText('$15.00 USD');
  await expect(panel.getByText(email, { exact: true })).toBeVisible();
  await expect(
    panel.getByRole('button', { name: BILLING_COPY.changeAccount['en-US'] }),
  ).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(reads).toBe(1);
  await resume.click();
  await expect(page).toHaveURL(latest.checkoutUrl!);
  expect(reads).toBe(2);
});

test('付款确认页首次读取有效订单号返回 404 时，仅显示一个刷新入口，不再提示正在确认或允许付款', async ({
  page,
}) => {
  await mockBilling(page);
  await page.route(`**/api/v1/billing/orders/${billingId}/reconcile`, (route) =>
    route.fulfill({ json: openOrder }),
  );
  await page.route(`**/api/v1/billing/orders/${billingId}`, (route) =>
    route.fulfill({ status: 404, json: { code: 'not_found' } }),
  );
  await page.goto(`/zh-hans/billing/return/?orderId=${billingId}`);
  const panel = page.locator('[data-billing-page]');
  await expect(panel).toContainText(BILLING_COPY.inaccessible['zh-CN']);
  await expect(panel).not.toContainText(BILLING_COPY.pending['zh-CN']);
  await expect(panel.getByRole('button', { name: BILLING_COPY.continue['zh-CN'] })).toHaveCount(0);
  const refresh = panel.getByRole('button', { name: BILLING_COPY.refresh['zh-CN'], exact: true });
  await expect(refresh).toHaveCount(1);
  await expect(refresh).toBeEnabled();
});

test('定价页三张卡真实截图，Pro展示年付与月付价格', async ({ page }) => {
  await mockBilling(page);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/zh-hans/pricing/');

  await expect(page.locator('[data-price-primary]')).toHaveText('$10.00');
  await expect(page.locator('[data-price-monthly]')).toContainText('$15.00');
  await expect(page.locator('[data-plan-cta="enterprise"]')).toHaveRole('button');

  await page.locator('[data-plan-cta="enterprise"]').click();

  await expect(page.getByRole('dialog')).toContainText('工作邮箱');
  await page.keyboard.press('Escape');
  await mkdir(screenshotRoot, { recursive: true });
  await page.screenshot({
    path: path.join(screenshotRoot, 'pricing-zh-hans-wide.png'),
    fullPage: true,
  });
});

test('取消回跳与重新打开账单都恢复原待支付订单，明确继续后才前往Checkout', async ({
  page,
  baseURL,
}) => {
  await mockBilling(page);
  const order = BILLING_ORDER_VIEW_SCHEMA.parse({
    ...openOrder,
    checkoutUrl: 'https://checkout.stripe.com/c/pay/fixture',
  });
  const account = GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse({
    ...billingAccount,
    pendingOrderId: billingId,
    purchasableOfferIds: [],
  });
  await page.route('**/api/v1/billing/account', (route) => route.fulfill({ json: account }));
  let creates = 0;
  let reconciles = 0;
  await page.route('**/api/v1/billing/orders', (route) => {
    creates++;
    return route.fulfill({ status: 500 });
  });
  await page.route('**/api/v1/billing/orders/**', (route) => {
    if (route.request().url().endsWith('/reconcile')) reconciles++;
    return route.fulfill({ json: order });
  });
  const returnPath = `/en/billing/return/?orderId=${billingId}`;
  await page.route('https://checkout.stripe.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<a href="${baseURL}${returnPath}">Return to Pressay</a>`,
    }),
  );
  await page.goto('/en/billing-subscription/');
  await page.getByRole('link', { name: 'Continue to payment', exact: true }).click();

  await expect(page).toHaveURL(`${baseURL}${returnPath}`);
  await expect(
    page.getByRole('button', { name: 'Continue to payment', exact: true }),
  ).toBeEnabled();
  await expect(page.locator('[data-billing-page]')).toContainText('Payment is not complete');
  await expect(page.locator('[data-billing-page] .button--primary')).toHaveCount(1);
  expect(reconciles).toBe(1);
  expect(creates).toBe(0);

  await page.reload();

  await expect(
    page.getByRole('button', { name: 'Continue to payment', exact: true }),
  ).toBeEnabled();

  await page.getByRole('button', { name: 'Continue to payment', exact: true }).click();

  await expect(page).toHaveURL('https://checkout.stripe.com/c/pay/fixture');

  await page.getByRole('link', { name: 'Return to Pressay', exact: true }).click();

  await expect(
    page.getByRole('button', { name: 'Continue to payment', exact: true }),
  ).toBeEnabled();
  await expect(page).toHaveURL(`${baseURL}${returnPath}`);
  expect(reconciles).toBe(3);
  expect(creates).toBe(0);
  account.availability = 'disabled';
  await page.goto('/en/subscribe/');

  await expect(
    page.getByRole('link', { name: 'Continue to payment', exact: true }),
  ).toHaveAttribute('href', returnPath);
  await expect(page.getByRole('radio')).toHaveCount(0);
  expect(creates).toBe(0);
});

test('恢复页的preparing继续查原订单；过期订单没有继续付款入口', async ({ page }) => {
  await mockBilling(page);
  const preparing = BILLING_ORDER_VIEW_SCHEMA.parse({
    ...openOrder,
    checkoutState: 'preparing',
    checkoutUrl: null,
    checkoutExpiresAt: null,
  });
  let reads = 0;
  await page.route('**/api/v1/billing/orders/**', (route) => {
    if (route.request().method() === 'POST') return route.fulfill({ json: preparing });
    reads++;
    return route.fulfill({
      json: reads === 1 ? preparing : { ...preparing, status: 'expired', checkoutState: 'expired' },
    });
  });
  await page.goto(`/en/billing/return/?orderId=${billingId}`);

  await expect(page.locator('[data-billing-page]')).toContainText('This payment link has expired');
  expect(reads).toBe(2);
  await expect(page.getByRole('button', { name: 'Continue to payment', exact: true })).toHaveCount(
    0,
  );
});

for (const narrow of [false, true]) {
  test(`[pressay-rf-2026-11-03-9] 未付款后从Pricing重选年付（${narrow ? '窄屏深色' : '宽屏浅色'}）`, async ({
    page,
  }) => {
    await mockBilling(page);
    await page.setViewportSize({ width: narrow ? 390 : 1280, height: 1000 });
    await page.emulateMedia({ colorScheme: narrow ? 'dark' : 'light', reducedMotion: 'reduce' });
    const account = GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse({
      ...billingAccount,
      pendingOrderId: billingId,
    });
    await page.route('**/api/v1/billing/account', (route) => route.fulfill({ json: account }));
    const order = BILLING_ORDER_VIEW_SCHEMA.parse({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      offer: billingCatalog.offers[1],
      status: 'pending',
      checkoutState: 'open',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/yearly',
      checkoutExpiresAt: '2099-01-01T00:00:00Z',
      paidAt: null,
      serviceStartsAt: null,
      serviceEndsAt: null,
      refundedAmountMinor: 0,
      createdAt: '2026-11-03T00:00:00Z',
    });
    let creates = 0;
    await page.route('**/api/v1/billing/orders', (route) => {
      const request = CREATE_BILLING_ORDER_REQUEST_SCHEMA.parse({
        body: route.request().postDataJSON(),
      });
      expect(request.body.offerId).toBe(billingCatalog.offers[1]!.id);
      expect(request.body.expectedUserId).toBe(billingId);
      creates++;
      return route.fulfill({ status: 202, json: order });
    });
    await page.route('https://checkout.stripe.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Yearly subscription: USD 120' }),
    );
    await page.goto('/en/pricing/');
    await page.locator('[data-plan-cta="pro"]').click();

    await expect(page).toHaveURL(/\/en\/subscribe\/$/);
    const radios = page.getByRole('radio');

    await expect(radios).toHaveCount(2);
    await expect(radios.nth(0)).toHaveValue(billingCatalog.offers[1]!.id);
    await expect(radios.nth(0)).toBeChecked();
    await expect(radios.nth(1)).not.toBeChecked();
    await expect(page.locator('[data-billing-page]')).toContainText('$15.00');
    await expect(page.locator('[data-billing-page]')).toContainText('$120.00');
    expect(creates).toBe(0);
    // Arrow navigation uses the same HeroUI radio group as a first purchase.
    await radios.first().focus();
    await page.keyboard.press('ArrowDown');

    await expect(radios.nth(1)).toBeChecked();

    await page.keyboard.press('ArrowUp');

    await expect(radios.nth(0)).toBeChecked();
    await page.getByRole('checkbox').focus();
    await page.keyboard.press('Space');

    await expect(page.getByRole('checkbox')).toBeChecked();
    await expect(
      page.getByRole('button', { name: 'Continue to payment', exact: true }),
    ).toBeEnabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await mkdir(screenshotRoot, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotRoot, `reselect-${narrow ? 'narrow-dark' : 'wide-light'}.png`),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Continue to payment', exact: true }).click();

    await expect(page).toHaveURL(order.checkoutUrl!);
    expect(creates).toBe(1);
  });
}
