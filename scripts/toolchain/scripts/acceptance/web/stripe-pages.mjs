/**
 * Everything the cases know about Stripe-hosted pages: Checkout, the Alipay Sandbox authorization
 * page and the Customer Portal.
 *
 * UNVERIFIED: every selector and visible text in this file. These pages belong to Stripe, are not in
 * this repository, and change without notice; nothing here could be grounded in source. They are
 * kept in this one module so a first real run can correct them in one place. The cases never treat
 * a missing element as a pass: an action that cannot find its control throws, and facts that the
 * Stripe API also exposes (payment method types, amounts, subscription state) are read from the API
 * as well. The pages are driven in English: the billing cases use the en-US site locale, which
 * the server passes to Checkout and the Portal.
 */

/** Stripe's published test cards (docs.stripe.com/testing, docs.stripe.com/billing/testing). */
export const CARDS = {
  success: '4242424242424242',
  declined: '4000000000000002',
  /** Attaches successfully, then fails when charged off-session (renewal). */
  failsOnRenewal: '4000000000000341',
  /** Visa debit, used by the checklist to recover a failed renewal. */
  recovery: '4000056655665556',
};

const ADDRESS = {
  name: 'Pressay Acceptance',
  country: 'US',
  line1: '354 Oyster Point Blvd',
  city: 'South San Francisco',
  state: 'CA',
  postalCode: '94080',
};

export const isCheckoutUrl = (url) => new URL(url).hostname === 'checkout.stripe.com';
export const isPortalUrl = (url) => new URL(url).hostname === 'billing.stripe.com';
/** The Sandbox page that stands in for the Alipay app (authorize or fail a test payment). */
export const isTestPaymentUrl = (url) =>
  /(^|\.)stripe\.com$/u.test(new URL(url).hostname) && /test_payment|\/authorize/u.test(url);

const first = async (page, selectors, timeout = 15_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const selector of selectors) {
      const locator = page.locator(selector).first();
      if (await locator.isVisible().catch(() => false)) return locator;
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`Stripe page control not found: ${selectors.join(' | ')}`);
};

const optional = async (page, selectors, timeout = 3000) =>
  first(page, selectors, timeout).catch(() => null);

export async function waitForCheckout(page, timeout = 90_000) {
  await page.waitForURL((url) => url.hostname === 'checkout.stripe.com', { timeout });
  await first(page, ['[data-testid="hosted-payment-submit-button"]', '.SubmitButton'], 60_000);
}

/** Visible text of the Checkout page: plan, interval, currency, totals and the tax line. */
export async function checkoutText(page) {
  return (await page.locator('body').innerText()).replace(/\u00a0/gu, ' ');
}

/** Which payment methods Checkout offers on the page. */
export async function checkoutMethods(page) {
  const text = await checkoutText(page);
  const has = async (selectors) => (await optional(page, selectors, 1500)) !== null;
  return {
    card:
      (await has(['#cardNumber', '[data-testid="card-accordion-item"]'])) || /\bCard\b/u.test(text),
    alipay:
      (await has(['[data-testid="alipay-accordion-item"]', '#alipay-tab'])) ||
      /Alipay/iu.test(text),
  };
}

async function chooseMethod(page, method) {
  const control = await optional(page, [
    `[data-testid="${method}-accordion-item-button"]`,
    `[data-testid="${method}-accordion-item"] button`,
    `#${method}-tab`,
  ]);
  // With a single method Checkout shows its form directly and has nothing to choose.
  if (control) await control.click();
  else if (method !== 'card') throw new Error(`Checkout does not offer ${method}`);
}

async function fillBillingAddress(page) {
  const name = await optional(page, ['#billingName']);
  if (name) await name.fill(ADDRESS.name);
  const country = await optional(page, ['#billingCountry']);
  if (country) await country.selectOption(ADDRESS.country);
  const manual = await optional(page, ['.AddressAutocomplete-manual-entry button'], 1500);
  if (manual) await manual.click();
  const line1 = await optional(page, ['#billingAddressLine1']);
  if (line1) await line1.fill(ADDRESS.line1);
  const city = await optional(page, ['#billingLocality'], 1500);
  if (city) await city.fill(ADDRESS.city);
  const state = await optional(page, ['#billingAdministrativeArea'], 1500);
  if (state) await state.selectOption(ADDRESS.state);
  const postal = await optional(page, ['#billingPostalCode'], 1500);
  if (postal) await postal.fill(ADDRESS.postalCode);
}

async function submitCheckout(page) {
  const submit = await first(page, [
    '[data-testid="hosted-payment-submit-button"]',
    '.SubmitButton',
  ]);
  await submit.click();
}

/** Pays the open Checkout with a card number; does not wait for the outcome. */
export async function payCheckoutWithCard(page, number) {
  await chooseMethod(page, 'card');
  await (await first(page, ['#cardNumber'])).fill(number);
  await (await first(page, ['#cardExpiry'])).fill('12 / 34');
  await (await first(page, ['#cardCvc'])).fill('123');
  await fillBillingAddress(page);
  await submitCheckout(page);
}

/** Chooses Alipay in the open Checkout and submits; the browser moves to the authorization page. */
export async function payCheckoutWithAlipay(page) {
  await chooseMethod(page, 'alipay');
  await fillBillingAddress(page);
  await submitCheckout(page);
  await page.waitForURL((url) => isTestPaymentUrl(url.href), { timeout: 60_000 });
}

/** The decline or failure message Checkout shows after a refused payment, or null. */
export async function checkoutFailureText(page, timeout = 45_000) {
  const message = await optional(
    page,
    ['.FieldError', '[role="alert"]', '.ConfirmPaymentButton--error', '.Notice--error'],
    timeout,
  );
  const text = message ? (await message.innerText()).trim() : '';
  return text || null;
}

/** Leaves Checkout through its own back link, which returns to the product's cancel address. */
export async function leaveCheckout(page) {
  const back = await first(page, [
    '[data-testid="business-link"]',
    'a.Header-businessLink',
    'a[aria-label^="Back"]',
  ]);
  await back.click();
  await page.waitForURL((url) => url.hostname !== 'checkout.stripe.com', { timeout: 60_000 });
}

const testPaymentButton = (page, pattern) =>
  page
    .getByRole('link', { name: pattern })
    .or(page.getByRole('button', { name: pattern }))
    .first();

/** Authorizes the test payment on the Alipay Sandbox page. */
export async function authorizeTestPayment(page) {
  await testPaymentButton(page, /authorize test payment/iu).click({ timeout: 30_000 });
}

/** Chooses `FAIL TEST PAYMENT` on the Alipay Sandbox page. */
export async function failTestPayment(page) {
  await testPaymentButton(page, /fail test payment/iu).click({ timeout: 30_000 });
}

export async function waitForPortal(page, timeout = 90_000) {
  await page.waitForURL((url) => url.hostname === 'billing.stripe.com', { timeout });
  await page.waitForLoadState('networkidle').catch(() => {});
}

export async function portalText(page) {
  return (await page.locator('body').innerText()).replace(/\u00a0/gu, ' ');
}

async function confirmPortal(page) {
  const confirm = await first(page, [
    '[data-testid="confirm"]',
    '[data-test="confirm"]',
    'button[type="submit"]',
  ]);
  await confirm.click();
  await page.waitForLoadState('networkidle').catch(() => {});
}

/** Cancels renewal of the subscription shown in the Portal (at period end, per configuration). */
export async function portalCancelRenewal(page) {
  const cancel = await first(page, [
    '[data-test="cancel-subscription"]',
    'a:has-text("Cancel subscription")',
    'button:has-text("Cancel subscription")',
  ]);
  await cancel.click();
  await confirmPortal(page);
}

/** Resumes renewal of a subscription that was set to end. */
export async function portalResumeRenewal(page) {
  const renew = await first(page, [
    '[data-test="renew-subscription"]',
    'a:has-text("Don\'t cancel subscription")',
    'button:has-text("Don\'t cancel subscription")',
    'a:has-text("Renew subscription")',
    'button:has-text("Renew subscription")',
  ]);
  await renew.click();
  await confirmPortal(page);
}

/** Adds a card in the Portal and makes it the default payment method. */
export async function portalSetDefaultCard(page, number) {
  const add = await first(page, [
    '[data-test="add-payment-method"]',
    'a:has-text("Add payment method")',
    'button:has-text("Add payment method")',
  ]);
  await add.click();
  // The Portal renders card entry inside a Payment Element frame.
  const frame = page.frameLocator('iframe[title*="Secure payment input frame"]').first();
  await frame.locator('#Field-numberInput').fill(number, { timeout: 30_000 });
  await frame.locator('#Field-expiryInput').fill('12 / 34');
  await frame.locator('#Field-cvcInput').fill('123');
  const country = frame.locator('#Field-countryInput');
  if (await country.isVisible().catch(() => false)) await country.selectOption(ADDRESS.country);
  const postal = frame.locator('#Field-postalCodeInput');
  if (await postal.isVisible().catch(() => false)) await postal.fill(ADDRESS.postalCode);
  const makeDefault = page.getByRole('checkbox', { name: /default/iu });
  if (await makeDefault.isVisible().catch(() => false)) await makeDefault.check();
  await confirmPortal(page);
}

/** Pays the open (past-due) invoice from the Portal with the default payment method. */
export async function portalPayOpenInvoice(page) {
  const pay = await first(page, [
    '[data-test="pay-invoice"]',
    'a:has-text("Pay invoice")',
    'button:has-text("Pay invoice")',
    'a:has-text("Pay now")',
    'button:has-text("Pay now")',
  ]);
  await pay.click();
  await page.waitForLoadState('networkidle').catch(() => {});
  const confirm = await optional(
    page,
    ['[data-testid="confirm"]', 'button[type="submit"]'],
    10_000,
  );
  if (confirm) await confirm.click();
  await page.waitForLoadState('networkidle').catch(() => {});
}

/** Returns from the Portal to the product through the Portal's own link. */
export async function leavePortal(page) {
  const back = await first(page, [
    '[data-testid="return-to-business-link"]',
    'a[data-test="return-to-business-link"]',
    'a:has-text("Return to")',
  ]);
  await back.click();
  await page.waitForURL((url) => url.hostname !== 'billing.stripe.com', { timeout: 60_000 });
}
