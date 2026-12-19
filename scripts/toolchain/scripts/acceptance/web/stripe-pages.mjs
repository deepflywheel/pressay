/**
 * Everything the cases know about Stripe-hosted pages: Checkout, the Alipay Sandbox authorization
 * page and the Customer Portal.
 *
 * These pages belong to Stripe and change without notice, so everything known about them is kept
 * in this one module. Checkout and the Alipay Sandbox page were calibrated against the Sandbox on
 * 2026-12-12 (Checkout renders its whole payment form inside the `elements-inner-habanero` frame).
 * UNVERIFIED: the Customer Portal selectors, which no run has reached yet. Checkout's bot check
 * refuses card payments from an automated browser; the cases report that instead of answering it. The cases never treat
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
  /** Only used when Checkout asks for a contact address it was not given. */
  email: 'acceptance@df.test',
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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Stripe page control not found: ${selectors.join(' | ')}`);
};

const optional = async (page, selectors, timeout = 3000) =>
  first(page, selectors, timeout).catch(() => null);

/** The frame that holds Checkout's payment form (contact, method, billing details, submit). */
async function checkoutForm(page, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const frame = page.frames().find((item) => /elements-inner-habanero/u.test(item.url()));
    if (frame) return frame;
    await page.waitForTimeout(250);
  }
  throw new Error('Stripe Checkout payment form frame not found');
}

export async function waitForCheckout(page, timeout = 90_000) {
  await page.waitForURL((url) => url.hostname === 'checkout.stripe.com', { timeout });
  const form = await checkoutForm(page);
  await first(form, ['[data-testid="payment-form-submit-button"]'], 60_000);
}

/** Visible text of the Checkout page: plan, interval, currency, totals and the tax line. */
export async function checkoutText(page) {
  const form = await checkoutForm(page, 5000).catch(() => null);
  // The order summary is rendered after the form: wait until it shows an amount.
  const summary = page.locator('body');
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !/\d[.,]\d{2}/u.test(await summary.innerText())) {
    await page.waitForTimeout(300);
  }
  const parts = [await summary.innerText()];
  // The country list of the billing form would drown the rest; the form's own text stops before it.
  if (form) parts.push((await form.locator('body').innerText()).split('Country or region')[0]);
  return parts.join('\n').replace(/\u00a0/gu, ' ');
}

/** Which payment methods Checkout offers on the page. */
export async function checkoutMethods(page) {
  const form = await checkoutForm(page);
  const labels = await form.locator('.p-AccordionButton').allInnerTexts();
  const offered = (pattern) => labels.some((label) => pattern.test(label));
  return {
    // With a single method Checkout shows the card fields without an accordion.
    card: offered(/\bCard\b/u) || (await form.locator('#payment-numberInput').count()) > 0,
    alipay: offered(/Alipay/iu),
  };
}

async function chooseMethod(page, method) {
  const form = await checkoutForm(page);
  const label = method === 'card' ? 'Card' : 'Alipay';
  const control = await optional(form, [`.p-AccordionButton:has-text("${label}")`]);
  // With a single method Checkout shows its form directly and has nothing to choose.
  if (control) await control.click();
  else if (method !== 'card') throw new Error(`Checkout does not offer ${method}`);
}

async function fillBillingAddress(page) {
  const form = await checkoutForm(page);
  const field = (name) => form.locator(`#billingAddress-${name}Input`);
  const fill = async (name, value) => {
    const input = field(name);
    if (await input.isVisible().catch(() => false)) await input.fill(value);
  };
  const email = form.locator('#paymentForm-emailInput');
  if (
    (await email.isVisible().catch(() => false)) &&
    (await email.isEditable().catch(() => false))
  ) {
    if (!(await email.inputValue())) await email.fill(ADDRESS.email);
  }
  await fill('name', ADDRESS.name);
  if (
    await field('country')
      .isVisible()
      .catch(() => false)
  ) {
    await field('country').selectOption(ADDRESS.country);
    await page.waitForTimeout(800);
  }
  await fill('addressLine1', ADDRESS.line1);
  await fill('locality', ADDRESS.city);
  if (
    await field('administrativeArea')
      .isVisible()
      .catch(() => false)
  ) {
    await field('administrativeArea').selectOption(ADDRESS.state);
  }
  await fill('postalCode', ADDRESS.postalCode);
  // The address suggestions can stay open over the submit button.
  await form
    .locator('body')
    .press('Escape')
    .catch(() => {});
}

async function submitCheckout(page) {
  const form = await checkoutForm(page);
  // The total is recalculated after the address (tax); the button is disabled meanwhile.
  const submit = await first(
    form,
    ['[data-testid="payment-form-submit-button"]:not([disabled])'],
    30_000,
  );
  await submit.click();
}

/** Pays the open Checkout with a card number; does not wait for the outcome. */
export async function payCheckoutWithCard(page, number) {
  await chooseMethod(page, 'card');
  const form = await checkoutForm(page);
  await (await first(form, ['#payment-numberInput'])).fill(number);
  await (await first(form, ['#payment-expiryInput'])).fill('12 / 34');
  await (await first(form, ['#payment-cvcInput'])).fill('123');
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

/**
 * The decline or failure message Checkout shows after a refused payment, or null. A bot challenge
 * that Checkout raises instead is reported as such: the script does not answer it.
 */
export async function checkoutFailureText(page, timeout = 45_000) {
  const form = await checkoutForm(page);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const selector of ['.p-FieldError', '.Error', '[role="alert"]', '.p-Notice--error']) {
      const texts = await form
        .locator(selector)
        .allInnerTexts()
        .catch(() => []);
      const text = texts.map((item) => item.trim()).find(Boolean);
      if (text) return text;
    }
    await page.waitForTimeout(500);
  }
  return null;
}

/** Whether Checkout's bot check has raised a challenge or reported an error on this page. */
export async function botChallenged(page) {
  for (const frame of page.frames()) {
    if (!/hcaptcha\.com/u.test(frame.url())) continue;
    const text = await frame
      .locator('body')
      .innerText()
      .catch(() => '');
    if (/try again|verify/iu.test(text)) return true;
  }
  return false;
}

/**
 * What became of a submitted payment that should succeed: the browser left Checkout, or Checkout
 * refused it. A refusal next to a bot challenge is Stripe declining the automated browser, not
 * the card; the script does not answer the challenge.
 */
export async function checkoutSettled(page, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!isCheckoutUrl(page.url())) return { left: true };
    const refusal = await checkoutFailureText(page, 1000);
    if (refusal) return { left: false, refusal, challenged: await botChallenged(page) };
    await page.waitForTimeout(500);
  }
  return { left: false, refusal: null, challenged: await botChallenged(page) };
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
