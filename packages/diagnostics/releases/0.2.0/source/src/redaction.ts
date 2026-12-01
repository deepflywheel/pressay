import type { DiagnosticsJsonValue } from './schema.js';

const MAX_ATTRIBUTE_KEYS = 50;
const MAX_ATTRIBUTE_KEY_LENGTH = 128;
const MAX_CONTROLLED_VALUE_LENGTH = 128;

const SENSITIVE_KEY_PATTERN =
  /authorization|cookie|set-cookie|token|secret|password|passcode|session[-_.]?id|user[-_.]?id|(?:error|exception)[-_.]?message|stack|cause|api[-_]?key|private[-_]?key|account[-_]?alias|invoice|email|phone|contact|verification|otp/i;
const SAFE_KEY_PATTERN =
  /^[a-z][a-z0-9]*(?:[._][a-z][a-z0-9]*){0,11}$/;
const BOOLEAN_KEY_PATTERN =
  /(?:^|[._])(?:has|is)[._]|(?:^|[._])(?:enabled|allowed|available|present|ready|requested|retryable|sanitized|trimmed|valid|active|success|final|cached|sampled|dropped)$/;
const NUMBER_KEY_PATTERN =
  /(?:^|[._])(?:count|index|length|size|bytes|chars|tokens|revision|ms|rate|ratio|percent|port|pages|depth|attempt|attempts|attempt_number|seconds|status_code|sample_rate|duration|duration_ms|latency_ms|ttft_ms|backoff_ms|window_ms)$/;
const STRING_KEY_PATTERN =
  /(?:^|[._])(?:app|feature|type|kind|state|status|quality|rejection|mode|reason|code|source|role|strategy|phase|scope|bucket(?:_(?:ms|mb|usd))?|provider|profile|context|key|fingerprint|address|scheme|version|language|runtime|level|feed|trigger|item|outcome|operation|mutation|format|category|channel|endpoint)$/;
const HASH_KEY_PATTERN = /(?:^|[._])hash$/;
const SAFE_TOKEN_METRIC_KEY_PATTERN = /^(?:(?:cached|uncached)[._])?(?:input|output)[._](?:tokens|token[._]count)$/;
const CONTROLLED_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+|\-]{0,127}$/;
const HASH_VALUE_PATTERN = /^[a-f0-9]{64}$/;

export function sanitizeDiagnosticsAttributes(
  attributes: Record<string, unknown> | undefined
): Record<string, DiagnosticsJsonValue> | undefined {
  if (!attributes) return undefined;
  const sanitized: Record<string, DiagnosticsJsonValue> = {};
  for (const [key, value] of Object.entries(attributes).slice(
    0,
    MAX_ATTRIBUTE_KEYS
  )) {
    const safeValue = sanitizeDiagnosticsAttribute(key, value);
    if (safeValue !== undefined) sanitized[key] = safeValue;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

/** Canonical attributes are flat, explicitly classified safe scalars. */
export function sanitizeDiagnosticsAttribute(
  key: string,
  value: unknown
): DiagnosticsJsonValue | undefined {
  if (
    !isSafeAttributeKey(key) ||
    (isSensitiveDiagnosticsKey(key) && !SAFE_TOKEN_METRIC_KEY_PATTERN.test(key))
  ) return undefined;
  if (typeof value === 'boolean') {
    return BOOLEAN_KEY_PATTERN.test(key) ? value : undefined;
  }
  if (typeof value === 'number') {
    return NUMBER_KEY_PATTERN.test(key) && Number.isFinite(value)
      ? value
      : undefined;
  }
  if (typeof value !== 'string') return undefined;
  if (HASH_KEY_PATTERN.test(key)) {
    return HASH_VALUE_PATTERN.test(value) ? value : undefined;
  }
  return STRING_KEY_PATTERN.test(key) && isControlledDiagnosticsString(value)
    ? value
    : undefined;
}

/** Compatibility helper; objects are treated as an attributes map, never nested. */
export function sanitizeDiagnosticsValue(
  value: unknown,
  key?: string
): DiagnosticsJsonValue | Record<string, DiagnosticsJsonValue> | undefined {
  if (key) return sanitizeDiagnosticsAttribute(key, value);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return sanitizeDiagnosticsAttributes(value as Record<string, unknown>);
}

export function isSafeDiagnosticsAttributes(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_ATTRIBUTE_KEYS) return false;
  return entries.every(
    ([key, item]) => sanitizeDiagnosticsAttribute(key, item) === item
  );
}

export function isControlledDiagnosticsString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_CONTROLLED_VALUE_LENGTH &&
    CONTROLLED_VALUE_PATTERN.test(value) &&
    !value.includes('..')
  );
}

export function isSensitiveDiagnosticsKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function summarizeDiagnosticsUrl(
  rawUrl: string | undefined | null
): string | null {
  if (!rawUrl) return null;
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl);
    const url = new URL(
      rawUrl,
      absolute ? undefined : 'http://placeholder.local'
    );
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    if (!absolute) return url.pathname || '/';
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '[redacted-url]';
  }
}

function isSafeAttributeKey(key: string): boolean {
  return (
    key.length <= MAX_ATTRIBUTE_KEY_LENGTH &&
    SAFE_KEY_PATTERN.test(key) &&
    key === key.toLowerCase()
  );
}
