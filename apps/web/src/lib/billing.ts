import {
  clientActionFor,
  externalApiPath,
  toRequestInit,
  getBillingPlansContract,
  getBillingOffersContract,
  getBillingAccountContract,
  createBillingOrderContract,
  getBillingOrderContract,
  reconcileBillingOrderContract,
  createBrowserEmailOtpChallengeContract,
  EMAIL_OTP_PURPOSE_HEADER,
  type EmailOtpPurpose,
  deletionAuthContract,
  type DeletionAuthBody,
  type DeletionAuthResponse,
  deleteMeContract,
  deleteWebsiteSessionContract,
  createBillingPortalSessionContract,
  getWebsiteSessionContract,
  type EndpointMeta,
  type ClientAction,
  type BillingOrderView,
  type BillingOffer,
  type GetBillingAccountResponse,
  type CreateBillingOrderBody,
  type DeleteMeBody,
  type DisplayLocale,
} from '@pressay/contracts';

/** A store subscription that uses the same pricing and billing system while still being manageable. */
export function currentStoreSubscriptions(account: GetBillingAccountResponse) {
  return (account.storeSubscriptions ?? []).filter(
    (sub) =>
      sub.status !== 'ended' &&
      !(
        sub.status === 'active' &&
        sub.autoRenews === false &&
        (!sub.accessExpiresAt || Date.parse(sub.accessExpiresAt) <= Date.now())
      ),
  );
}

/** Website quotation uses a common currency and amount format; the divisor is only used for displaying period conversion and does not change the transaction amount. */
export function money(offer: BillingOffer, locale: string, divisor = 1) {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: offer.currency,
    currencyDisplay: 'narrowSymbol',
  }).format(offer.amountMinor / 100 / divisor);
}

/** At Billing's same-origin boundary, validate requests and responses and keep order data, payment URLs, and server payloads out of logs. */
export class BillingError extends Error {
  constructor(
    readonly action: ClientAction,
    readonly status: number,
  ) {
    super('Billing request failed');
  }
}
type Contract<T> = {
  meta: EndpointMeta;
  request: { parse(value: unknown): unknown };
  response: { parse(value: unknown): T };
};
export async function billingRequest<T>(
  contract: Contract<T>,
  signal?: AbortSignal,
  body?: unknown,
  params?: Record<string, string>,
): Promise<T> {
  contract.request.parse({
    ...(body === undefined ? {} : { body }),
    ...(params ? { params } : {}),
  });
  const request = toRequestInit(contract.meta, {
    body,
    params,
    // Billing only sends codes to verify identity before account deletion.
    headers:
      contract.meta.key === createBrowserEmailOtpChallengeContract.meta.key
        ? { [EMAIL_OTP_PURPOSE_HEADER]: 'delete_account' satisfies EmailOtpPurpose }
        : undefined,
  });
  const response = await fetch(externalApiPath(request.path), {
    method: request.method,
    headers: request.headers,
    body: request.body,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { code?: unknown } | null;
    const reported = clientActionFor(typeof payload?.code === 'string' ? payload.code : null);
    // Only a protected request can end the current session, even for a bare gateway response.
    const action =
      contract.meta.auth !== 'public' && response.status === 401
        ? 'reauth'
        : reported === 'reauth'
          ? clientActionFor(null)
          : reported;
    throw new BillingError(action, response.status);
  }
  return contract.response.parse(response.status === 204 ? null : await response.json());
}
export const billingApi = {
  session: (signal?: AbortSignal) => billingRequest(getWebsiteSessionContract, signal),
  plans: (signal?: AbortSignal) => billingRequest(getBillingPlansContract, signal),
  offers: (signal?: AbortSignal) => billingRequest(getBillingOffersContract, signal),
  account: (signal?: AbortSignal) => billingRequest(getBillingAccountContract, signal),
  createOrder: (body: CreateBillingOrderBody, signal?: AbortSignal) =>
    billingRequest(createBillingOrderContract, signal, body),
  order: (orderId: string, signal?: AbortSignal) =>
    billingRequest(getBillingOrderContract, signal, undefined, { orderId }),
  reconcile: (orderId: string, signal?: AbortSignal) =>
    billingRequest(reconcileBillingOrderContract, signal, undefined, { orderId }),
  challenge: (email: string, locale: DisplayLocale, signal: AbortSignal) =>
    billingRequest(createBrowserEmailOtpChallengeContract, signal, { email, locale }),
  deletionAuth: (body: DeletionAuthBody, signal: AbortSignal): Promise<DeletionAuthResponse> =>
    billingRequest(deletionAuthContract, signal, body),
  deleteAccount: (body: DeleteMeBody, signal: AbortSignal) =>
    billingRequest(deleteMeContract, signal, body),
  signOut: (signal: AbortSignal) => billingRequest(deleteWebsiteSessionContract, signal),
  portal: (locale: DisplayLocale, signal?: AbortSignal) =>
    billingRequest(createBillingPortalSessionContract, signal, { locale }),
};

export const BILLING_WAIT_MS = 30_000;
/** Only managed Stripe HTTPS pages are accepted; the API body cannot use any protocol navigation. */
export function stripeUrl(value: string | null, kind: 'checkout' | 'portal'): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = kind === 'checkout' ? 'checkout.stripe.com' : 'billing.stripe.com';
    return url.protocol === 'https:' &&
      url.hostname === host &&
      !url.username &&
      !url.password &&
      !url.port
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function openCheckout(order: BillingOrderView, now = Date.now()): string | null {
  return order.status === 'pending' &&
    order.checkoutState === 'open' &&
    order.checkoutExpiresAt !== null &&
    Date.parse(order.checkoutExpiresAt) > now
    ? stripeUrl(order.checkoutUrl, 'checkout')
    : null;
}
export function localOrderId(search: string): string | null {
  const value = new URLSearchParams(search).get('orderId');
  return value &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
    ? value
    : null;
}
/** Wait without crossing accounts or infinite retries, the caller retains the final actual state for manual refresh. */
export async function pollBilling<T>(
  read: (signal: AbortSignal) => Promise<T>,
  done: (value: T) => boolean,
  receive: (value: T) => void,
  signal: AbortSignal,
  deadline = Date.now() + BILLING_WAIT_MS,
): Promise<void> {
  const timeout = new AbortController();
  const requestSignal = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), Math.max(0, deadline - Date.now()));
  const stopped = Symbol('stopped');
  try {
    while (!requestSignal.aborted && Date.now() < deadline) {
      let onAbort!: () => void;
      const cancelled = new Promise<typeof stopped>((resolve) => {
        onAbort = () => resolve(stopped);
        requestSignal.addEventListener('abort', onAbort, { once: true });
      });
      let value: T | typeof stopped;
      try {
        value = await Promise.race([read(requestSignal), cancelled]);
      } finally {
        requestSignal.removeEventListener('abort', onAbort);
      }
      if (requestSignal.aborted || value === stopped) return;
      receive(value);
      if (done(value)) return;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(wait);
          requestSignal.removeEventListener('abort', finish);
          resolve();
        };
        const wait = setTimeout(finish, Math.min(1500, Math.max(0, deadline - Date.now())));
        requestSignal.addEventListener('abort', finish, { once: true });
        if (requestSignal.aborted) finish();
      });
    }
  } catch (error) {
    if (!requestSignal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    timeout.abort();
  }
}
