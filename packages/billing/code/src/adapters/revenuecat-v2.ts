import { RevenueCatProviderError, type RevenueCatFetchImplementation } from './revenuecat.js';

const ORIGIN = 'https://api.revenuecat.com';
const CUSTOMER_NOT_FOUND = Symbol('customer-not-found');
export type RevenueCatV2Environment = 'sandbox' | 'production';
export interface RevenueCatV2Subscription {
  readonly id: string;
  readonly customer_id: string;
  readonly original_customer_id: string;
  readonly product_id: string | null;
  readonly store: string;
  readonly environment: RevenueCatV2Environment;
  readonly store_subscription_identifier: string;
  readonly ownership: string;
  readonly current_period_starts_at: number;
  readonly current_period_ends_at: number | null;
  readonly ends_at: number | null;
  readonly status: string;
  readonly auto_renewal_status: string;
  readonly gives_access: boolean;
  readonly pending_payment: boolean;
  readonly pending_changes: {
    readonly product: { readonly store_identifier: string } | null;
  } | null;
}
export interface RevenueCatV2Product {
  readonly id: string;
  readonly app_id: string;
  readonly store_identifier: string;
  readonly type: string;
  readonly subscription: { readonly trial_duration: string | null } | null;
}
export interface RevenueCatV2Transaction {
  /** Original store transaction ID, not an identity generated within the RevenueCat project. */
  readonly id: string;
  readonly purchased_at: number;
  readonly product_store_identifier: string;
  readonly expiration_date: number | null;
  readonly effective_expiration_date: number | null;
  readonly revenue_in_local_currency: { readonly gross: number; readonly currency: string } | null;
}
export interface RevenueCatV2ProviderOptions {
  readonly projectId: string;
  readonly secretApiKey: string;
  readonly fetch?: RevenueCatFetchImplementation;
  readonly timeoutMs?: number;
  readonly maxPages?: number;
}

function failure(): RevenueCatProviderError {
  return new RevenueCatProviderError('invalid_response', { retryable: true });
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure();
  return value as Record<string, unknown>;
}
function identifier(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 1500 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw failure();
  return value;
}
function nullableId(value: unknown): string | null {
  return value == null ? null : identifier(value);
}
function timestamp(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 8_640_000_000_000_000
  )
    throw failure();
  return value;
}
function nullableTimestamp(value: unknown): number | null {
  return value == null ? null : timestamp(value);
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw failure();
  return value;
}
function parseSubscription(value: unknown): RevenueCatV2Subscription {
  const raw = object(value);
  const environment = raw['environment'];
  if (environment !== 'sandbox' && environment !== 'production') throw failure();
  const pending = raw['pending_changes'] == null ? null : object(raw['pending_changes']);
  const pendingProduct = pending?.['product'] == null ? null : object(pending['product']);
  return Object.freeze({
    id: identifier(raw['id']),
    customer_id: identifier(raw['customer_id']),
    original_customer_id: identifier(raw['original_customer_id']),
    product_id: nullableId(raw['product_id']),
    store: identifier(raw['store']),
    environment,
    store_subscription_identifier: identifier(raw['store_subscription_identifier']),
    ownership: identifier(raw['ownership']),
    current_period_starts_at: timestamp(raw['current_period_starts_at']),
    current_period_ends_at: nullableTimestamp(raw['current_period_ends_at']),
    ends_at: nullableTimestamp(raw['ends_at']),
    status: identifier(raw['status']),
    auto_renewal_status: identifier(raw['auto_renewal_status']),
    gives_access: boolean(raw['gives_access']),
    pending_payment: boolean(raw['pending_payment']),
    pending_changes: pending
      ? {
          product: pendingProduct
            ? { store_identifier: identifier(pendingProduct['store_identifier']) }
            : null,
        }
      : null,
  });
}
function parseProduct(value: unknown): RevenueCatV2Product {
  const raw = object(value);
  const subscription = raw['subscription'] == null ? null : object(raw['subscription']);
  return Object.freeze({
    id: identifier(raw['id']),
    app_id: identifier(raw['app_id']),
    store_identifier: identifier(raw['store_identifier']),
    type: identifier(raw['type']),
    subscription: subscription
      ? { trial_duration: nullableId(subscription['trial_duration']) }
      : null,
  });
}
function parseTransaction(value: unknown): RevenueCatV2Transaction {
  const raw = object(value);
  const money =
    raw['revenue_in_local_currency'] == null ? null : object(raw['revenue_in_local_currency']);
  if (
    money &&
    (typeof money['gross'] !== 'number' ||
      !Number.isFinite(money['gross']) ||
      typeof money['currency'] !== 'string' ||
      !/^[A-Z]{3}$/u.test(money['currency']))
  )
    throw failure();
  return Object.freeze({
    id: identifier(raw['id']),
    purchased_at: timestamp(raw['purchased_at']),
    product_store_identifier: identifier(raw['product_store_identifier']),
    expiration_date: nullableTimestamp(raw['expiration_date']),
    effective_expiration_date: nullableTimestamp(raw['effective_expiration_date']),
    revenue_in_local_currency: money
      ? { gross: money['gross'] as number, currency: money['currency'] as string }
      : null,
  });
}

/** Only the shape of the protocol is normalized; business qualifications, goods, and transaction ownership are verified by the consumer. */
export class RevenueCatV2Provider {
  readonly #prefix: string;
  readonly #key: string;
  readonly #fetch: RevenueCatFetchImplementation;
  readonly #timeout: number;
  readonly #maxPages: number;
  constructor(options: RevenueCatV2ProviderOptions) {
    const project = identifier(options.projectId);
    if (!/^[A-Za-z0-9_-]+$/u.test(project)) throw new TypeError('RevenueCat project ID is invalid');
    if (
      !options.secretApiKey ||
      options.secretApiKey.trim() !== options.secretApiKey ||
      /[\u0000-\u0020\u007f]/u.test(options.secretApiKey)
    ) {
      throw new TypeError('RevenueCat secret API key is invalid');
    }
    this.#prefix = `/v2/projects/${encodeURIComponent(project)}`;
    this.#key = options.secretApiKey;
    this.#fetch = options.fetch ?? fetch;
    this.#timeout = options.timeoutMs ?? 15_000;
    this.#maxPages = options.maxPages ?? 100;
    if (
      !Number.isSafeInteger(this.#timeout) ||
      this.#timeout < 1000 ||
      this.#timeout > 30_000 ||
      !Number.isSafeInteger(this.#maxPages) ||
      this.#maxPages < 1 ||
      this.#maxPages > 1000
    ) {
      throw new TypeError('RevenueCat request bounds are invalid');
    }
  }
  async #request(url: URL, missingIsEmpty = false): Promise<unknown | null> {
    if (
      url.origin !== ORIGIN ||
      !url.pathname.startsWith(`${this.#prefix}/`) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw failure();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeout);
    timer.unref?.();
    try {
      const response = await this.#fetch(url, {
        method: 'GET',
        redirect: 'error',
        headers: { Accept: 'application/json', Authorization: `Bearer ${this.#key}` },
        signal: controller.signal,
      });
      if (missingIsEmpty && response.status === 404) return CUSTOMER_NOT_FOUND;
      if (!response.ok) {
        const category =
          response.status === 429
            ? 'rate_limited'
            : response.status === 408 || response.status >= 500
              ? 'provider_unavailable'
              : 'rejected';
        throw new RevenueCatProviderError(category, { retryable: category !== 'rejected' });
      }
      try {
        return (await response.json()) as unknown;
      } catch {
        throw failure();
      }
    } catch (error) {
      if (error instanceof RevenueCatProviderError) throw error;
      throw new RevenueCatProviderError(controller.signal.aborted ? 'timeout' : 'network', {
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  }
  async #list<T>(
    path: string,
    parse: (value: unknown) => T,
    missingIsEmpty = false,
  ): Promise<readonly T[]> {
    const first = new URL(path, ORIGIN);
    const result: T[] = [];
    const visited = new Set<string>();
    let next: URL | null = first;
    while (next) {
      if (
        next.origin !== ORIGIN ||
        next.pathname !== first.pathname ||
        next.username ||
        next.password ||
        next.hash
      )
        throw failure();
      // The provider pagination can omit fixed filter parameters, but it cannot be changed to another environment or sorting.
      for (const key of ['environment', 'sort', 'direction']) {
        if (
          next.searchParams.has(key) &&
          next.searchParams.get(key) !== first.searchParams.get(key)
        )
          throw failure();
        const fixed = first.searchParams.get(key);
        if (fixed !== null) next.searchParams.set(key, fixed);
      }
      if (visited.has(next.href) || visited.size >= this.#maxPages) throw failure();
      visited.add(next.href);
      const page = await this.#request(next, missingIsEmpty && visited.size === 1);
      if (page === CUSTOMER_NOT_FOUND) return [];
      const raw = object(page);
      if (!Array.isArray(raw['items']) || raw['items'].length > 100) throw failure();
      result.push(...raw['items'].map(parse));
      const cursor = raw['next_page'];
      if (cursor == null) next = null;
      else {
        if (typeof cursor !== 'string' || !cursor || cursor.length > 5000) throw failure();
        try {
          next = new URL(cursor, ORIGIN);
        } catch {
          throw failure();
        }
      }
    }
    return Object.freeze(result);
  }
  listSubscriptions(
    appUserId: string,
    environment: RevenueCatV2Environment,
  ): Promise<readonly RevenueCatV2Subscription[]> {
    if (environment !== 'sandbox' && environment !== 'production')
      throw new TypeError('RevenueCat environment is invalid');
    return this.#list(
      `${this.#prefix}/customers/${encodeURIComponent(identifier(appUserId))}/subscriptions?environment=${environment}&limit=100`,
      parseSubscription,
      true,
    );
  }
  async getProduct(productId: string): Promise<RevenueCatV2Product> {
    const expected = identifier(productId);
    const product = parseProduct(
      await this.#request(
        new URL(`${this.#prefix}/products/${encodeURIComponent(expected)}`, ORIGIN),
      ),
    );
    if (product.id !== expected) throw failure();
    return product;
  }
  listTransactions(subscriptionId: string): Promise<readonly RevenueCatV2Transaction[]> {
    return this.#list(
      `${this.#prefix}/subscriptions/${encodeURIComponent(identifier(subscriptionId))}/transactions?limit=100&sort=purchased_at&direction=asc`,
      parseTransaction,
    );
  }
}
