/**
 * Browser, website and Stripe Sandbox access shared by the website acceptance cases.
 *
 * Nothing here may reach production: the website and backend addresses must be local or an
 * explicitly named test host, and the Stripe client refuses any key that is not a test key and any
 * account that answers in live mode. Secrets (the Stripe key, the development verification code)
 * are read at run time and never written to output, evidence or error messages.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TEST_LABELS = new Set(['staging', 'dev', 'test', 'qa', 'sandbox', 'preview']);

/** `local` for a development host, `test` for an explicitly named test environment, else `other`. */
export function hostKind(address, namedTestHosts = []) {
  const { hostname } = new URL(address);
  if (
    ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.test')
  )
    return 'local';
  // The top-level domain does not count as a marker (`.dev`, `.qa`), so only inner labels are read.
  const labels = hostname.split('.').slice(0, -1);
  const marked = labels.some((label) => label.split('-').some((part) => TEST_LABELS.has(part)));
  return marked && namedTestHosts.includes(hostname) ? 'test' : 'other';
}

/** Throws unless `address` is a development host or a test host named with `--test-host`. */
export function assertSafeAddress(option, address, namedTestHosts) {
  if (hostKind(address, namedTestHosts) === 'other')
    throw new Error(
      `${option} ${new URL(address).origin} is neither a local development host nor a test host named with --test-host; refusing to run`,
    );
}

/** Why the billing cases must not run with this environment, or null when they may. */
export function stripeRefusal(env) {
  const key = env.PRESSAY_STRIPE_SECRET_KEY ?? '';
  if (!key) return 'PRESSAY_STRIPE_SECRET_KEY is not set';
  if (!/^(sk|rk)_test_/u.test(key)) return 'PRESSAY_STRIPE_SECRET_KEY is not a test key';
  if ((env.PRESSAY_STRIPE_ENVIRONMENT ?? 'sandbox') !== 'sandbox')
    return 'PRESSAY_STRIPE_ENVIRONMENT is not sandbox';
  if (
    [env.NODE_ENV, env.DF_ENVIRONMENT, env.RUN_MODE].some((value) =>
      ['prod', 'production'].includes((value ?? '').toLowerCase()),
    )
  )
    return 'the process environment is marked production';
  return null;
}

/**
 * Loads what the cases need from the workspace packages that already own it: Playwright from the
 * website package, the website's own locale rules and billing copy, and the development test
 * accounts. Node strips the types of the two website source files on import.
 */
export async function loadWorkspace(root) {
  const fromWeb = createRequire(path.join(root, 'apps/web/package.json'));
  const fromServer = createRequire(path.join(root, 'apps/server/package.json'));
  const source = (relative) => import(pathToFileURL(path.join(root, relative)).href);
  const { chromium } = fromWeb('@playwright/test');
  const siteLocale = await source('apps/web/src/lib/site-locale.ts');
  const { BILLING_COPY } = await source('apps/web/src/content/billing.ts');
  const routing = await source('apps/web/scripts/check-locale-routing.mjs');
  const devAccount = fromServer('@deepflywheel/dev-account');
  return { chromium, siteLocale, billingCopy: BILLING_COPY, routing, devAccount };
}

/**
 * Stripe Sandbox client built from the server's own SDK and API version. Verifies against the
 * provider that the key answers in test mode for the expected account before returning.
 */
export async function createStripeClient(root, env) {
  const refusal = stripeRefusal(env);
  if (refusal) throw new Error(refusal);
  const fromServer = createRequire(path.join(root, 'apps/server/package.json'));
  const loaded = fromServer('stripe');
  const Stripe = loaded.default ?? loaded;
  let apiVersion;
  try {
    ({ STRIPE_API_VERSION: apiVersion } = await import(
      pathToFileURL(fromServer.resolve('@deepflywheel/billing/stripe')).href
    ));
  } catch {
    // UNVERIFIED: the company billing package resolves through its `default` export condition; when
    // it does not, the SDK's pinned default version is used.
  }
  let sdk;
  try {
    sdk = new Stripe(env.PRESSAY_STRIPE_SECRET_KEY, {
      ...(apiVersion ? { apiVersion } : {}),
      maxNetworkRetries: 2,
      timeout: 20_000,
    });
    if ((await sdk.balance.retrieve()).livemode !== false) throw new Error('live');
    const expected = env.PRESSAY_STRIPE_ACCOUNT_ID;
    if (expected && (await sdk.accounts.retrieveCurrent()).id !== expected)
      throw new Error('account');
  } catch (error) {
    // SDK errors can carry request details; only a fixed message leaves this function.
    const reason = error instanceof Error ? error.message : '';
    throw new Error(
      reason === 'live'
        ? 'the Stripe key answers in live mode; refusing to run'
        : reason === 'account'
          ? 'the Stripe key belongs to another account than PRESSAY_STRIPE_ACCOUNT_ID'
          : 'the Stripe Sandbox could not be reached with the configured key',
    );
  }
  return createStripeApi(sdk, env);
}

const idOf = (value) => (typeof value === 'string' ? value : (value?.id ?? null));

function createStripeApi(sdk, env) {
  /** Pressay Sandbox customers that carry this email (the server tags them with its metadata). */
  async function customersByEmail(email) {
    const found = [];
    for await (const customer of sdk.customers.list({ email, limit: 100 })) {
      if (
        !customer.deleted &&
        customer.livemode === false &&
        customer.metadata?.product === 'pressay' &&
        customer.metadata?.environment === 'sandbox'
      )
        found.push(customer);
    }
    return found;
  }
  /** The Checkout Session the server created for a Pressay order, with its customer. */
  async function checkoutForOrder(email, orderId) {
    for (const customer of await customersByEmail(email)) {
      for await (const session of sdk.checkout.sessions.list({
        customer: customer.id,
        limit: 100,
      })) {
        if (session.metadata?.initial_order_id === orderId) return { session, customer };
      }
    }
    return null;
  }
  async function clockReady(clockId) {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const clock = await sdk.testHelpers.testClocks.retrieve(clockId);
      if (clock.status === 'ready') return clock;
      if (clock.status !== 'advancing') throw new Error(`test clock is ${clock.status}`);
      await sleep(2000);
    }
    throw new Error('test clock did not finish advancing in 180 seconds');
  }
  return {
    alipayEnabled: env.PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED === 'true',
    automaticTaxEnabled: env.PRESSAY_STRIPE_AUTOMATIC_TAX_ENABLED === 'true',
    customersByEmail,
    checkoutForOrder,
    /** A Checkout Session with its line items (price and recurring interval). */
    session: (id) => sdk.checkout.sessions.retrieve(id, { expand: ['line_items'] }),
    /** The customer's subscriptions, newest first. */
    async subscriptions(customerId) {
      const found = [];
      for await (const subscription of sdk.subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: 100,
      }))
        found.push(subscription);
      return found.sort((a, b) => b.created - a.created);
    },
    subscription: (id) => sdk.subscriptions.retrieve(id),
    periodEnd: (subscription) => subscription.items.data[0].current_period_end,
    /** Stops or resumes renewal at the provider; only used to prepare a state, never to judge one. */
    setCancelAtPeriodEnd: (id, value) =>
      sdk.subscriptions.update(id, { cancel_at_period_end: value, proration_behavior: 'none' }),
    async invoices(subscriptionId) {
      const found = [];
      for await (const invoice of sdk.invoices.list({ subscription: subscriptionId, limit: 100 }))
        found.push(invoice);
      return found.sort((a, b) => b.created - a.created);
    },
    /** Payment method type of the charge that paid an invoice (`card`, `alipay`), or null. */
    async invoicePaymentType(invoiceId) {
      // UNVERIFIED: on the server's pinned API version an invoice lists its payments under
      // `payments`, each pointing at a PaymentIntent (provider.ts reads `paymentIntentId` the same way).
      const invoice = await sdk.invoices.retrieve(invoiceId, { expand: ['payments'] });
      for (const payment of invoice.payments?.data ?? []) {
        const intentId = idOf(payment.payment?.payment_intent);
        if (!intentId) continue;
        const intent = await sdk.paymentIntents.retrieve(intentId, {
          expand: ['latest_charge'],
        });
        const type = intent.latest_charge?.payment_method_details?.type;
        if (type) return type;
      }
      return null;
    },
    /** Test clock bound to a customer, or null when the customer lives in real time. */
    clockOf: (customer) => idOf(customer.test_clock),
    async clockTime(clockId) {
      return (await clockReady(clockId)).frozen_time;
    },
    async advanceClock(clockId, time) {
      await clockReady(clockId);
      await sdk.testHelpers.testClocks.advance(clockId, { frozen_time: time });
      await clockReady(clockId);
    },
  };
}

/**
 * The browser side. One Chromium is shared by the run; every `open` is a new context, which is a
 * new private session (no cookies, no storage) with its own preferred language.
 */
export function createWebHost({ base, api, headed, serverLayer, settleSeconds, workspace }) {
  const origin = new URL(base).origin;
  const apiOrigin = new URL(api).origin;
  const { chromium, siteLocale, devAccount } = workspace;
  const accounts = {
    a: devAccount.DF_DEV_TEST_ACCOUNT_EMAIL,
    b: devAccount.DF_DEV_BILLING_TEST_ACCOUNT_EMAIL,
  };
  let browser = null;
  const opened = new Set();

  async function open(locale, options = {}) {
    browser ??= await chromium.launch({ headless: !headed });
    const context = await browser.newContext({
      locale,
      ...(options.storageState ? { storageState: options.storageState } : {}),
    });
    opened.add(context);
    const page = await context.newPage();
    return { context, page, locale };
  }

  /** Waits until the address has stopped changing, so client-side language redirects have landed. */
  async function settled(page, quietMs = 1200, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    let last = page.url();
    let since = Date.now();
    while (Date.now() < deadline) {
      await sleep(150);
      const current = page.url();
      if (current !== last) {
        last = current;
        since = Date.now();
      } else if (Date.now() - since >= quietMs) break;
    }
    await page.waitForLoadState('load').catch(() => {});
    return page.url();
  }

  /**
   * Opens `target` and records every main-frame document the browser received on the way, with
   * its HTTP status, so a 404 that only flashes during a redirect is still seen.
   */
  async function visit(page, target) {
    const chain = [];
    const onResponse = (response) => {
      try {
        const request = response.request();
        if (request.isNavigationRequest() && request.frame() === page.mainFrame())
          chain.push({ url: response.url(), status: response.status() });
      } catch {
        // Responses without a frame (workers) are not page documents.
      }
    };
    page.on('response', onResponse);
    try {
      // A redirect script may replace the location while the first document is still loading.
      await page.goto(new URL(target, origin).href, { waitUntil: 'commit' }).catch((error) => {
        if (!/interrupted|ERR_ABORTED/u.test(String(error))) throw error;
      });
      const url = await settled(page);
      const final = new URL(url);
      const last = chain.findLast((entry) => new URL(entry.url).pathname === final.pathname);
      return {
        chain,
        url,
        path: final.pathname,
        search: final.search,
        hash: final.hash,
        status: last?.status ?? null,
        lang: await page.locator('html').getAttribute('lang'),
      };
    } finally {
      page.off('response', onResponse);
    }
  }

  /** Same-origin API call with the context's website session cookie. */
  async function call(page, method, pathname, body) {
    const response = await page.context().request.fetch(`${origin}${pathname}`, {
      method,
      ...(body === undefined ? {} : { data: body }),
      failOnStatusCode: false,
    });
    let json = null;
    try {
      json = await response.json();
    } catch {
      // Empty and non-JSON bodies stay null.
    }
    return { status: response.status(), body: json };
  }

  /**
   * Completes the email-code step on the login page that is already open. Only the two
   * development test accounts have a fixed code; it is read from the workspace package here and
   * kept out of every message.
   */
  async function completeEmailLogin(page, email) {
    if (!Object.values(accounts).includes(email))
      throw new Error('only the development test accounts can sign in by script');
    const field = page.locator('input[name="email"]:not([disabled])');
    await field.waitFor({ state: 'visible', timeout: 30_000 });
    await field.fill(email);
    await page.locator('[data-send]:not([disabled])').click();
    await page.locator('[data-code-form]').waitFor({ state: 'visible', timeout: 30_000 });
    try {
      await page.locator('input[name="code"]').fill(devAccount.DF_DEV_TEST_ACCOUNT_OTP);
    } catch {
      throw new Error('could not enter the verification code');
    }
    await page.locator('[data-code-form] button[type="submit"]').click();
    await page.waitForURL((url) => !/\/login\/$/u.test(url.pathname), { timeout: 30_000 });
    return settled(page);
  }

  /** Opens the login page of `prefix` (optionally with `next`) and signs in with the email code. */
  async function signIn(page, { prefix, email, next }) {
    const query = next ? `?next=${encodeURIComponent(next)}` : '';
    await visit(page, `/${prefix}/login/${query}`);
    return completeEmailLogin(page, email);
  }

  /** Polls `read` until `done(value)` or the settle window ends; returns the last value. */
  async function until(read, done, seconds = settleSeconds) {
    const deadline = Date.now() + seconds * 1000;
    let value = await read();
    while (!done(value) && Date.now() < deadline) {
      await sleep(3000);
      value = await read();
    }
    return value;
  }

  return {
    origin,
    apiOrigin,
    accounts,
    serverLayer,
    settleSeconds,
    prefixOf: (locale) => siteLocale.PREFIXES[locale],
    htmlLangOf: (locale) => siteLocale.localeTag(locale),
    storageKey: siteLocale.LOCALE_STORAGE_KEY,
    nativeName: (locale) => siteLocale.LOCALE_NATIVE_NAMES[locale],
    open,
    visit,
    settled,
    call,
    signIn,
    completeEmailLogin,
    until,
    /** What the desktop app puts in the fragment when it opens the handoff page (browser-login.ts). */
    desktopHandoff(method) {
      const verifier = randomBytes(32).toString('base64url');
      return new URLSearchParams({
        flow: randomBytes(32).toString('base64url'),
        challenge: createHash('sha256').update(verifier).digest('base64url'),
        ...(method ? { method } : {}),
      }).toString();
    },
    async backendReady() {
      const response = await fetch(`${apiOrigin}/readyz`).catch(() => null);
      return response?.ok === true;
    },
    async websiteReady() {
      const response = await fetch(`${origin}/`).catch(() => null);
      return response?.ok === true;
    },
    /** Closes the contexts a case opened; the browser stays for the next case. */
    async closeContexts() {
      for (const context of opened) await context.close().catch(() => {});
      opened.clear();
    },
    async close() {
      await browser?.close().catch(() => {});
      browser = null;
    },
  };
}
