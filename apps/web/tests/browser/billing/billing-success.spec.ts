import { BILLING_ORDER_VIEW_SCHEMA } from '@pressay/contracts';
import { BILLING_COPY } from '../../../src/content/billing';
import { expect, test } from '../fixtures';
import { billingCatalog, billingId, mockBilling } from '../billing-fixture';

const paidOrder = (yearly: boolean) =>
  BILLING_ORDER_VIEW_SCHEMA.parse({
    id: billingId,
    offer: billingCatalog.offers[yearly ? 1 : 0],
    status: 'paid',
    checkoutState: 'completed',
    checkoutUrl: null,
    checkoutExpiresAt: null,
    paidAt: '2026-11-03T00:00:00Z',
    serviceStartsAt: '2026-11-03T00:00:00Z',
    serviceEndsAt: '2027-01-02T00:00:00Z',
    refundedAmountMinor: 0,
    createdAt: '2026-11-02T00:00:00Z',
  });

for (const [prefix, locale] of [
  ['en', 'en-US'],
  ['zh-hans', 'zh-CN'],
  ['zh-hant', 'zh-TW'],
] as const) {
  for (const narrow of [false, true])
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${prefix} ${narrow ? 'narrow-yearly' : 'wide-monthly'} ${colorScheme} 支付成功跳到账单并弹窗`, async ({
        page,
      }, testInfo) => {
        await mockBilling(page, true);
        await page.setViewportSize({ width: narrow ? 390 : 1280, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        let reconciles = 0;
        let reads = 0;
        await page.route('**/api/v1/billing/orders/**', (route) => {
          if (route.request().method() === 'POST') reconciles++;
          else reads++;
          return route.fulfill({ json: paidOrder(narrow) });
        });
        await page.goto(`/${prefix}/pricing/`);
        await page.goto(`/${prefix}/billing/return/?orderId=${billingId}`);

        await expect(page).toHaveURL(new RegExp(`/${prefix}/billing-subscription/$`));
        const dialog = page.getByRole('dialog', { name: BILLING_COPY.paymentSuccess[locale] });

        await expect(dialog).toBeVisible();
        await expect(dialog.locator('svg[viewBox="0 0 100 100"]')).toBeVisible();
        await expect(dialog).toContainText(
          (narrow ? BILLING_COPY.upgradedYearly : BILLING_COPY.upgradedMonthly)[locale],
        );
        await expect(dialog).toContainText('billing-test@example.com');
        await expect(dialog).not.toContainText('Typeless');
        await expect(
          dialog.getByRole('link', { name: BILLING_COPY.openDesktop[locale] }),
        ).toHaveAttribute('href', 'pressay-dev://home');
        expect(reconciles).toBe(1);
        expect(reads).toBe(2);
        const box = (await dialog.boundingBox())!;

        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(narrow ? 390 : 1280);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(900);
        expect(Math.abs(box.y + box.height / 2 - 450)).toBeLessThan(2);
        expect(Math.abs(box.x + box.width / 2 - (narrow ? 195 : 640))).toBeLessThan(2);
        await expect(page.locator('[data-slot="modal-backdrop"]')).toHaveCSS('position', 'fixed');
        expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath('payment-success.png'), fullPage: true });
        if (narrow) await page.keyboard.press('Escape');
        else
          await dialog
            .getByRole('button', { name: BILLING_COPY.close[locale], exact: true })
            .click();

        await expect(dialog).toHaveCount(0);
        await expect(page.locator('[data-billing-page]')).toHaveAttribute(
          'data-billing-page',
          'billing',
        );

        await page.reload();

        await expect(page.locator('[data-billing-page]')).toContainText(
          BILLING_COPY.payment[locale],
        );
        await expect(dialog).toHaveCount(0);

        await page.goBack();

        await expect(page).toHaveURL(new RegExp(`/${prefix}/pricing/$`));
      });
    }
}

test('伪造成功标记仍须核验本人订单，未付款不弹窗', async ({ page }) => {
  await mockBilling(page, true);
  await page.route('**/api/v1/billing/orders/**', (route) =>
    route.fulfill({ json: { ...paidOrder(false), status: 'pending' } }),
  );
  const read = page.waitForResponse((response) => response.url().endsWith(`/orders/${billingId}`));
  await page.goto(`/en/billing-subscription/#orderId=${billingId}`);
  await read;

  await expect(page).toHaveURL(/\/en\/billing-subscription\/$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Android付款成功引导切回App，不调用桌面协议', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    userAgent:
      'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36',
  });
  try {
    const page = await context.newPage();
    await mockBilling(page, true);
    await page.route('**/api/v1/billing/orders/**', (route) =>
      route.fulfill({ json: paidOrder(false) }),
    );
    await page.goto(`/en/billing-subscription/#orderId=${billingId}`);
    const dialog = page.getByRole('dialog', { name: BILLING_COPY.paymentSuccess['en-US'] });

    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(BILLING_COPY.returnMobile['en-US']);
    await expect(dialog.getByRole('link', { name: BILLING_COPY.openDesktop['en-US'] })).toHaveCount(
      0,
    );
  } finally {
    await context.close();
  }
});
