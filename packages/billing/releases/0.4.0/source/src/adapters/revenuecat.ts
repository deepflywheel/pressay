/** Provider-neutral RevenueCat HTTP adapter. */
const REVENUECAT_API_ORIGIN = 'https://api.revenuecat.com' as const;
const DEFAULT_TIMEOUT_MS = 10_000;
const ISO_DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/u;

export type RevenueCatFailureCategory =
  | 'timeout'
  | 'network'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'rejected'
  | 'invalid_response';

export class RevenueCatProviderError extends Error {
  readonly category: RevenueCatFailureCategory;
  readonly retryable: boolean;

  constructor(
    category: RevenueCatFailureCategory,
    options: { readonly retryable: boolean; readonly cause?: unknown },
  ) {
    super(
      `RevenueCat request failed: ${category}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'RevenueCatProviderError';
    this.category = category;
    this.retryable = options.retryable;
  }
}

export interface RevenueCatReceiptImportInput {
  readonly appUserId: string;
  readonly fetchToken: string;
  readonly presentedOfferingIdentifier: string;
}

export interface RevenueCatEntitlementSnapshot {
  readonly productIdentifier: string;
  readonly purchaseDate: string;
  readonly expiresDate: string | null;
  readonly gracePeriodExpiresDate: string | null;
  readonly store: string;
}

export interface RevenueCatSubscriptionSnapshot {
  readonly purchaseDate: string;
  readonly expiresDate: string | null;
  readonly originalPurchaseDate: string;
  readonly store: string;
  readonly isSandbox: boolean;
  readonly storeTransactionId: string | null;
  readonly refundedAt: string | null;
  readonly unsubscribeDetectedAt: string | null;
}

export interface RevenueCatNonSubscriptionSnapshot {
  readonly id: string;
  readonly purchaseDate: string;
  readonly store: string;
  readonly isSandbox: boolean;
  readonly storeTransactionId: string | null;
}

export interface RevenueCatCustomerSnapshot {
  readonly requestDate: string;
  readonly originalAppUserId: string;
  readonly entitlements: Readonly<
    Record<string, RevenueCatEntitlementSnapshot>
  >;
  readonly subscriptions: Readonly<
    Record<string, RevenueCatSubscriptionSnapshot>
  >;
  readonly nonSubscriptions: Readonly<
    Record<string, readonly RevenueCatNonSubscriptionSnapshot[]>
  >;
}

export interface RevenueCatBillingProvider {
  importReceipt(input: RevenueCatReceiptImportInput): Promise<void>;
}

export interface RevenueCatCustomerProvider {
  getCustomerSnapshot(appUserId: string): Promise<RevenueCatCustomerSnapshot>;
}

export interface RevenueCatIntegrationPolicy {
  readonly isValidPublicApiKey: (value: string) => boolean;
  readonly isValidCanonicalAppUserId: (value: string) => boolean;
  readonly receiptPlatform: string;
}

export type RevenueCatFetchImplementation = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface RevenueCatProviderOptions {
  readonly publicApiKey: string;
  readonly integration: RevenueCatIntegrationPolicy;
  readonly fetch?: RevenueCatFetchImplementation;
  readonly timeoutMs?: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function invalidResponse(cause?: unknown): RevenueCatProviderError {
  return new RevenueCatProviderError('invalid_response', {
    retryable: true,
    ...(cause === undefined ? {} : { cause }),
  });
}

function nonEmptyString(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalidResponse();
  }
  return value;
}

function isoDate(value: unknown): string {
  if (typeof value !== 'string') throw invalidResponse();
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) throw invalidResponse();
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = Number(match[7] ?? 0);
  const offsetMinute = Number(match[8] ?? 0);
  const daysInMonth = month >= 1 && month <= 12
    ? new Date(Date.UTC(year, month, 0)).getUTCDate()
    : 0;
  if (
    day < 1 ||
    day > daysInMonth ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59 ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw invalidResponse();
  }
  return value;
}

function nullableIsoDate(value: unknown): string | null {
  return value === null ? null : isoDate(value);
}

function optionalNullableIsoDate(value: unknown): string | null {
  return value === undefined || value === null ? null : isoDate(value);
}

function optionalNonEmptyString(value: unknown): string | null {
  return value === undefined || value === null ? null : nonEmptyString(value);
}

function productEntries(
  value: unknown,
): readonly (readonly [string, unknown])[] {
  const productMap = record(value);
  if (!productMap) throw invalidResponse();
  return Object.entries(productMap).map(([identifier, item]) => {
    if (identifier.trim() === '') throw invalidResponse();
    return [identifier, item] as const;
  });
}

function frozenRecord<T>(
  entries: readonly (readonly [string, T])[],
): Readonly<Record<string, T>> {
  const result = Object.create(null) as Record<string, T>;
  for (const [key, value] of entries) result[key] = value;
  return Object.freeze(result);
}

function parseSubscriptions(
  value: unknown,
): Readonly<Record<string, RevenueCatSubscriptionSnapshot>> {
  const entries = productEntries(value).map(([identifier, rawValue]) => {
    const raw = record(rawValue);
    if (!raw || typeof raw['is_sandbox'] !== 'boolean') {
      throw invalidResponse();
    }
    return [identifier, Object.freeze({
      purchaseDate: isoDate(raw['purchase_date']),
      expiresDate: nullableIsoDate(raw['expires_date']),
      originalPurchaseDate: isoDate(raw['original_purchase_date']),
      store: nonEmptyString(raw['store']),
      isSandbox: raw['is_sandbox'],
      storeTransactionId: optionalNonEmptyString(
        raw['store_transaction_id'],
      ),
      refundedAt: optionalNullableIsoDate(raw['refunded_at']),
      unsubscribeDetectedAt: optionalNullableIsoDate(
        raw['unsubscribe_detected_at'],
      ),
    })] as const;
  });
  return frozenRecord(entries);
}

function parseNonSubscriptions(
  value: unknown,
): Readonly<Record<string, readonly RevenueCatNonSubscriptionSnapshot[]>> {
  const entries = productEntries(value).map(([identifier, rawValue]) => {
    if (!Array.isArray(rawValue)) throw invalidResponse();
    const purchases = rawValue.map((rawPurchase) => {
      const raw = record(rawPurchase);
      if (!raw || typeof raw['is_sandbox'] !== 'boolean') {
        throw invalidResponse();
      }
      return Object.freeze({
        id: nonEmptyString(raw['id']),
        purchaseDate: isoDate(raw['purchase_date']),
        store: nonEmptyString(raw['store']),
        isSandbox: raw['is_sandbox'],
        storeTransactionId: optionalNonEmptyString(
          raw['store_transaction_id'],
        ),
      });
    });
    return [identifier, Object.freeze(purchases)] as const;
  });
  return frozenRecord(entries);
}

function entitlementStore(
  raw: Record<string, unknown>,
  productIdentifier: string,
  purchaseDate: string,
  subscriptions: Readonly<Record<string, RevenueCatSubscriptionSnapshot>>,
  nonSubscriptions: Readonly<
    Record<string, readonly RevenueCatNonSubscriptionSnapshot[]>
  >,
): string {
  const candidates = new Set<string>();
  if (raw['store'] !== undefined) {
    candidates.add(nonEmptyString(raw['store']));
  }
  const subscription = subscriptions[productIdentifier];
  if (subscription?.purchaseDate === purchaseDate) {
    candidates.add(subscription.store);
  }
  for (const purchase of nonSubscriptions[productIdentifier] ?? []) {
    if (purchase.purchaseDate === purchaseDate) candidates.add(purchase.store);
  }
  if (candidates.size !== 1) throw invalidResponse();
  return [...candidates][0]!;
}

function parseEntitlements(
  value: unknown,
  subscriptions: Readonly<Record<string, RevenueCatSubscriptionSnapshot>>,
  nonSubscriptions: Readonly<
    Record<string, readonly RevenueCatNonSubscriptionSnapshot[]>
  >,
): Readonly<Record<string, RevenueCatEntitlementSnapshot>> {
  const entries = productEntries(value).map(([identifier, rawValue]) => {
    const raw = record(rawValue);
    if (!raw) throw invalidResponse();
    const productIdentifier = nonEmptyString(raw['product_identifier']);
    const purchaseDate = isoDate(raw['purchase_date']);
    return [identifier, Object.freeze({
      productIdentifier,
      purchaseDate,
      expiresDate: nullableIsoDate(raw['expires_date']),
      gracePeriodExpiresDate:
        nullableIsoDate(raw['grace_period_expires_date']),
      store: entitlementStore(
        raw,
        productIdentifier,
        purchaseDate,
        subscriptions,
        nonSubscriptions,
      ),
    })] as const;
  });
  return frozenRecord(entries);
}

function parseCustomerSnapshot(
  value: unknown,
  isValidCanonicalAppUserId: (value: string) => boolean,
): RevenueCatCustomerSnapshot {
  const body = record(value);
  const subscriber = record(body?.['subscriber']);
  if (!body || !subscriber) throw invalidResponse();
  const originalAppUserId = subscriber['original_app_user_id'];
  if (
    typeof originalAppUserId !== 'string' ||
    !validByPolicy(isValidCanonicalAppUserId, originalAppUserId)
  ) {
    throw invalidResponse();
  }
  const subscriptions = parseSubscriptions(subscriber['subscriptions']);
  const nonSubscriptions =
    parseNonSubscriptions(subscriber['non_subscriptions']);
  const entitlements = parseEntitlements(
    subscriber['entitlements'],
    subscriptions,
    nonSubscriptions,
  );
  return Object.freeze({
    requestDate: isoDate(body['request_date']),
    originalAppUserId,
    entitlements,
    subscriptions,
    nonSubscriptions,
  });
}

function httpFailure(status: number): RevenueCatProviderError {
  if (status === 429) {
    return new RevenueCatProviderError('rate_limited', { retryable: true });
  }
  if (status === 408 || status >= 500) {
    return new RevenueCatProviderError('provider_unavailable', {
      retryable: true,
    });
  }
  return new RevenueCatProviderError('rejected', { retryable: false });
}

function validByPolicy(
  validator: (value: string) => boolean,
  value: string,
): boolean {
  try {
    return validator(value) === true;
  } catch {
    return false;
  }
}

function requireIntegrationPolicy(
  value: RevenueCatIntegrationPolicy,
): RevenueCatIntegrationPolicy {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof value.isValidPublicApiKey !== 'function' ||
    typeof value.isValidCanonicalAppUserId !== 'function' ||
    typeof value.receiptPlatform !== 'string' ||
    !/^[a-z][a-z0-9_-]*$/u.test(value.receiptPlatform)
  ) {
    throw new TypeError('RevenueCat integration policy is invalid');
  }
  return Object.freeze({
    isValidPublicApiKey: value.isValidPublicApiKey,
    isValidCanonicalAppUserId: value.isValidCanonicalAppUserId,
    receiptPlatform: value.receiptPlatform,
  });
}

export class RevenueCatProvider
  implements RevenueCatBillingProvider, RevenueCatCustomerProvider {
  readonly #apiKey: string;
  readonly #integration: RevenueCatIntegrationPolicy;
  readonly #fetch: RevenueCatFetchImplementation;
  readonly #timeoutMs: number;

  constructor(options: RevenueCatProviderOptions) {
    const integration = requireIntegrationPolicy(options.integration);
    if (
      typeof options.publicApiKey !== 'string' ||
      !validByPolicy(integration.isValidPublicApiKey, options.publicApiKey)
    ) {
      throw new TypeError(
        'RevenueCat public API key has an invalid format',
      );
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 30_000) {
      throw new TypeError('RevenueCat timeout must be between 1 and 30 seconds');
    }
    this.#apiKey = options.publicApiKey;
    this.#integration = integration;
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = timeoutMs;
  }

  async #request(path: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    timer.unref?.();
    try {
      const response = await this.#fetch(`${REVENUECAT_API_ORIGIN}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.#apiKey}`,
          ...init.headers,
        },
      });
      if (!response.ok) throw httpFailure(response.status);
      return response;
    } catch (error) {
      if (error instanceof RevenueCatProviderError) throw error;
      if (
        controller.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        throw new RevenueCatProviderError('timeout', {
          retryable: true,
          cause: error,
        });
      }
      throw new RevenueCatProviderError('network', {
        retryable: true,
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async importReceipt(input: RevenueCatReceiptImportInput): Promise<void> {
    if (
      typeof input.appUserId !== 'string' ||
      !validByPolicy(
        this.#integration.isValidCanonicalAppUserId,
        input.appUserId,
      ) ||
      input.fetchToken.trim() === '' ||
      input.presentedOfferingIdentifier.trim() === ''
    ) {
      throw new TypeError('RevenueCat receipt import input is invalid');
    }
    const response = await this.#request('/v1/receipts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Platform': this.#integration.receiptPlatform,
      },
      body: JSON.stringify({
        app_user_id: input.appUserId,
        fetch_token: input.fetchToken,
        presented_offering_identifier:
          input.presentedOfferingIdentifier,
      }),
    });
    try {
      const body = await response.json();
      if (!record(body)) {
        throw new RevenueCatProviderError('invalid_response', {
          retryable: true,
        });
      }
    } catch (error) {
      if (error instanceof RevenueCatProviderError) throw error;
      throw new RevenueCatProviderError('invalid_response', {
        retryable: true,
        cause: error,
      });
    }
  }

  async getCustomerSnapshot(
    appUserId: string,
  ): Promise<RevenueCatCustomerSnapshot> {
    if (appUserId.trim() === '') {
      throw new TypeError('RevenueCat customer App User ID is invalid');
    }
    const response = await this.#request(
      `/v1/subscribers/${encodeURIComponent(appUserId)}`,
      { method: 'GET' },
    );
    try {
      return parseCustomerSnapshot(
        await response.json(),
        this.#integration.isValidCanonicalAppUserId,
      );
    } catch (error) {
      if (error instanceof RevenueCatProviderError) throw error;
      throw invalidResponse(error);
    }
  }
}

export {
  RevenueCatWebhookAdapter,
  RevenueCatWebhookAuthenticationError,
  RevenueCatWebhookVerificationError,
  verifyRevenueCatWebhookEnvelope,
} from './revenuecat-webhook.js';

export type {
  NormalizedRevenueCatWebhookEvent,
  RevenueCatWebhookAdapterOptions,
  RevenueCatWebhookIdentityPolicy,
  VerifiedRevenueCatWebhook,
  RevenueCatWebhookEnvelopeOptions,
  RevenueCatWebhookVerificationInput,
  VerifiedRevenueCatWebhookEnvelope,
} from './revenuecat-webhook.js';
