import {
  createHash,
  createHmac,
  timingSafeEqual,
} from 'node:crypto';

const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300;
const SHA256_BYTES = 32;
const OPAQUE_ID_MAX_LENGTH = 255;

export class RevenueCatWebhookAuthenticationError extends Error {
  constructor() {
    super('RevenueCat webhook Authorization is invalid');
    this.name = 'RevenueCatWebhookAuthenticationError';
  }
}

export class RevenueCatWebhookVerificationError extends Error {
  constructor(message = 'RevenueCat webhook verification failed') {
    super(message);
    this.name = 'RevenueCatWebhookVerificationError';
  }
}

export interface NormalizedRevenueCatWebhookEvent {
  readonly eventId: string;
  readonly apiVersion: '1.0';
  readonly type: string;
  readonly eventTimestamp: Date;
  readonly appId: string;
  readonly subjectUserId: string;
  readonly appUserId: string;
  readonly originalAppUserId: string;
  readonly environment: string;
  readonly store: string;
  readonly productId: string | null;
  readonly entitlementIds: readonly string[] | null;
  readonly presentedOfferingId: string | null;
  readonly transactionId: string | null;
  readonly originalTransactionId: string | null;
  readonly purchasedAt: Date | null;
  readonly expiresAt: Date | null;
}

export interface VerifiedRevenueCatWebhook {
  readonly event: NormalizedRevenueCatWebhookEvent;
  readonly payloadSha256: string;
}

export interface RevenueCatWebhookIdentityPolicy {
  readonly isValidCanonicalAppUserId: (value: string) => boolean;
}

export interface RevenueCatWebhookAdapterOptions {
  readonly authorization: string;
  readonly signingSecret: string;
  readonly appId: string;
  readonly environment: 'SANDBOX' | 'PRODUCTION';
  readonly integration: RevenueCatWebhookIdentityPolicy;
  readonly expectedStore?: string;
  readonly signatureToleranceSeconds?: number;
  readonly now?: () => Date;
}

export interface RevenueCatWebhookEnvelopeOptions {
  readonly authorization: string;
  readonly signingSecret: string;
  readonly signatureToleranceSeconds?: number;
  readonly now?: () => Date;
}

export interface RevenueCatWebhookVerificationInput {
  readonly rawBody: Uint8Array;
  readonly authorization: string;
  readonly signature: string;
}

export interface VerifiedRevenueCatWebhookEnvelope {
  readonly event: Readonly<Record<string, unknown>>;
  readonly payloadSha256: string;
}

function requireIdentityPolicy(
  value: RevenueCatWebhookIdentityPolicy,
): RevenueCatWebhookIdentityPolicy {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof value.isValidCanonicalAppUserId !== 'function'
  ) {
    throw new TypeError('RevenueCat webhook identity policy is invalid');
  }
  return Object.freeze({
    isValidCanonicalAppUserId: value.isValidCanonicalAppUserId,
  });
}

function isCanonicalAppUserId(
  validator: (value: string) => boolean,
  value: string,
): boolean {
  try {
    return validator(value) === true;
  } catch {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook identity policy failed',
    );
  }
}

function requireCredential(value: string, label: string): Buffer {
  if (
    value.length === 0 ||
    value.length > 1_024 ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError(`RevenueCat webhook ${label} is invalid`);
  }
  return Buffer.from(value, 'utf8');
}

function constantTimeMatches(actual: string, expected: Buffer): boolean {
  const actualBytes = Buffer.from(actual, 'utf8');
  return (
    actualBytes.length === expected.length &&
    timingSafeEqual(actualBytes, expected)
  );
}

function parseSignatureHeader(value: string): {
  readonly timestamp: number;
  readonly signature: Buffer;
} {
  const fields = value.split(',').map((field) => field.trim());
  const timestamps = fields.filter((field) => field.startsWith('t='));
  const signatures = fields.filter((field) => field.startsWith('v1='));
  if (
    fields.length !== 2 ||
    timestamps.length !== 1 ||
    signatures.length !== 1
  ) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook signature header is invalid',
    );
  }
  const timestampText = timestamps[0]?.slice(2) ?? '';
  const signatureText = signatures[0]?.slice(3) ?? '';
  if (!/^[0-9]{1,16}$/u.test(timestampText)) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook signature timestamp is invalid',
    );
  }
  if (!/^[a-f0-9]{64}$/u.test(signatureText)) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook signature digest is invalid',
    );
  }
  const timestamp = Number(timestampText);
  const signature = Buffer.from(signatureText, 'hex');
  if (!Number.isSafeInteger(timestamp) || signature.length !== SHA256_BYTES) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook signature header is invalid',
    );
  }
  return { timestamp, signature };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function opaqueString(value: unknown, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > OPAQUE_ID_MAX_LENGTH ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook contains an invalid identifier',
    );
  }
  return value;
}

function requiredOpaqueString(value: unknown): string {
  const parsed = opaqueString(value);
  if (parsed === null) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook contains a missing identifier',
    );
  }
  return parsed;
}

function optionalOpaqueString(value: unknown): string | null {
  return value === undefined || value === null
    ? null
    : requiredOpaqueString(value);
}

function millisecondDate(value: unknown, nullable = false): Date | null {
  if ((value === undefined || value === null) && nullable) return null;
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook contains an invalid timestamp',
    );
  }
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime())) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook contains an invalid timestamp',
    );
  }
  return date;
}

function entitlementIds(value: unknown): readonly string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 16) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook Entitlement identifiers are invalid',
    );
  }
  const parsed = value.map((item) => requiredOpaqueString(item));
  return [...new Set(parsed)].sort();
}

function assertUnambiguousAliases(
  value: unknown,
  appUserId: string,
  originalAppUserId: string,
  isValidCanonicalAppUserId: (value: string) => boolean,
): void {
  if (value !== undefined && value !== null) {
    if (!Array.isArray(value) || value.length > 32) {
      throw new RevenueCatWebhookVerificationError(
        'RevenueCat webhook aliases are invalid',
      );
    }
    for (const alias of value) {
      const parsed = requiredOpaqueString(alias);
      if (
        isCanonicalAppUserId(isValidCanonicalAppUserId, parsed) &&
        parsed !== appUserId
      ) {
        throw new RevenueCatWebhookVerificationError(
          'RevenueCat webhook identity is ambiguous',
        );
      }
    }
  }
  if (
    isCanonicalAppUserId(
      isValidCanonicalAppUserId,
      originalAppUserId,
    ) &&
    originalAppUserId !== appUserId
  ) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook identity is ambiguous',
    );
  }
}

function decodeJson(rawBody: Buffer): unknown {
  const text = rawBody.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(rawBody)) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook body is not valid UTF-8',
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook body is not valid JSON',
    );
  }
}

function verifyEnvelope(
  input: RevenueCatWebhookVerificationInput,
  authorization: Buffer,
  signingSecret: Buffer,
  tolerance: number,
  now: () => Date,
): VerifiedRevenueCatWebhookEnvelope {
  if (!constantTimeMatches(input.authorization, authorization)) {
    throw new RevenueCatWebhookAuthenticationError();
  }
  const rawBody = Buffer.from(input.rawBody);
  if (rawBody.length === 0 || rawBody.length > 262_144) {
    throw new RevenueCatWebhookVerificationError('RevenueCat webhook body size is invalid');
  }
  const { timestamp, signature } = parseSignatureHeader(input.signature);
  const nowSeconds = Math.floor(now().getTime() / 1_000);
  if (!Number.isSafeInteger(nowSeconds) || Math.abs(nowSeconds - timestamp) > tolerance) {
    throw new RevenueCatWebhookVerificationError('RevenueCat webhook signature timestamp is outside the replay window');
  }
  const expected = createHmac('sha256', signingSecret)
    .update(String(timestamp), 'ascii').update('.', 'ascii').update(rawBody).digest();
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
    throw new RevenueCatWebhookVerificationError('RevenueCat webhook signature does not match');
  }
  const payload = decodeJson(rawBody);
  if (!isObject(payload) || payload['api_version'] !== '1.0' || !isObject(payload['event'])) {
    throw new RevenueCatWebhookVerificationError('RevenueCat webhook envelope is invalid');
  }
  const event = payload['event'];
  requiredOpaqueString(event['id']);
  requiredOpaqueString(event['type']);
  millisecondDate(event['event_timestamp_ms']);
  return { event: Object.freeze(event), payloadSha256: createHash('sha256').update(rawBody).digest('hex') };
}

/** 验证多 App 通知的可信 envelope；调用方仍须校验其 App、环境与身份。 */
export function verifyRevenueCatWebhookEnvelope(
  input: RevenueCatWebhookVerificationInput,
  options: RevenueCatWebhookEnvelopeOptions,
): VerifiedRevenueCatWebhookEnvelope {
  const tolerance = options.signatureToleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
  if (!Number.isSafeInteger(tolerance) || tolerance < 1 || tolerance > 900) {
    throw new TypeError('RevenueCat webhook signature tolerance must be between 1 and 900 seconds');
  }
  return verifyEnvelope(input, requireCredential(options.authorization, 'Authorization'),
    requireCredential(options.signingSecret, 'signing secret'), tolerance, options.now ?? (() => new Date()));
}

function normalizePayload(
  payload: unknown,
  expectedAppId: string,
  expectedEnvironment: 'SANDBOX' | 'PRODUCTION',
  expectedStore: string | undefined,
  isValidCanonicalAppUserId: (value: string) => boolean,
): NormalizedRevenueCatWebhookEvent {
  if (!isObject(payload) || payload['api_version'] !== '1.0') {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook API version is invalid',
    );
  }
  const rawEvent = payload['event'];
  if (!isObject(rawEvent)) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook event is invalid',
    );
  }
  const appId = requiredOpaqueString(rawEvent['app_id']);
  const environment = requiredOpaqueString(rawEvent['environment']);
  const store = requiredOpaqueString(rawEvent['store']);
  const appUserId = requiredOpaqueString(rawEvent['app_user_id']);
  const originalAppUserId = requiredOpaqueString(
    rawEvent['original_app_user_id'],
  );
  if (
    appId !== expectedAppId ||
    environment !== expectedEnvironment ||
    (expectedStore !== undefined && store !== expectedStore) ||
    !isCanonicalAppUserId(isValidCanonicalAppUserId, appUserId)
  ) {
    throw new RevenueCatWebhookVerificationError(
      'RevenueCat webhook binding does not match this Server',
    );
  }
  assertUnambiguousAliases(
    rawEvent['aliases'],
    appUserId,
    originalAppUserId,
    isValidCanonicalAppUserId,
  );
  return {
    eventId: requiredOpaqueString(rawEvent['id']),
    apiVersion: '1.0',
    type: requiredOpaqueString(rawEvent['type']),
    eventTimestamp: millisecondDate(
      rawEvent['event_timestamp_ms'],
    ) as Date,
    appId,
    subjectUserId: appUserId,
    appUserId,
    originalAppUserId,
    environment,
    store,
    productId: optionalOpaqueString(rawEvent['product_id']),
    entitlementIds: entitlementIds(rawEvent['entitlement_ids']),
    presentedOfferingId: optionalOpaqueString(
      rawEvent['presented_offering_id'],
    ),
    transactionId: optionalOpaqueString(rawEvent['transaction_id']),
    originalTransactionId: optionalOpaqueString(
      rawEvent['original_transaction_id'],
    ),
    purchasedAt: millisecondDate(rawEvent['purchased_at_ms'], true),
    expiresAt: millisecondDate(rawEvent['expiration_at_ms'], true),
  };
}

export class RevenueCatWebhookAdapter {
  readonly #authorization: Buffer;
  readonly #signingSecret: Buffer;
  readonly #appId: string;
  readonly #environment: 'SANDBOX' | 'PRODUCTION';
  readonly #expectedStore: string | undefined;
  readonly #identityPolicy: RevenueCatWebhookIdentityPolicy;
  readonly #signatureToleranceSeconds: number;
  readonly #now: () => Date;

  constructor(options: RevenueCatWebhookAdapterOptions) {
    this.#identityPolicy = requireIdentityPolicy(options.integration);
    this.#authorization = requireCredential(
      options.authorization,
      'Authorization',
    );
    this.#signingSecret = requireCredential(
      options.signingSecret,
      'signing secret',
    );
    this.#appId = requiredOpaqueString(options.appId);
    this.#environment = options.environment;
    this.#expectedStore =
      options.expectedStore === undefined
        ? undefined
        : requiredOpaqueString(options.expectedStore);
    this.#signatureToleranceSeconds =
      options.signatureToleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
    if (
      !Number.isSafeInteger(this.#signatureToleranceSeconds) ||
      this.#signatureToleranceSeconds < 1 ||
      this.#signatureToleranceSeconds > 900
    ) {
      throw new TypeError(
        'RevenueCat webhook signature tolerance must be between 1 and 900 seconds',
      );
    }
    this.#now = options.now ?? (() => new Date());
  }

  verify(input: {
    readonly rawBody: Uint8Array;
    readonly authorization: string;
    readonly signature: string;
  }): VerifiedRevenueCatWebhook {
    const verified = verifyEnvelope(input, this.#authorization, this.#signingSecret, this.#signatureToleranceSeconds, this.#now);
    return {
      event: normalizePayload(
        { api_version: '1.0', event: verified.event },
        this.#appId,
        this.#environment,
        this.#expectedStore,
        this.#identityPolicy.isValidCanonicalAppUserId,
      ),
      payloadSha256: verified.payloadSha256,
    };
  }
}
