import {
  isControlledDiagnosticsString,
  isSafeDiagnosticsAttributes,
  summarizeDiagnosticsUrl,
} from './redaction.js';
import type { DiagnosticsTraceContext } from './trace.js';

export const DIAGNOSTICS_SCHEMA_VERSION = 1 as const;
export const DIAGNOSTICS_EVENT_NAME_MAX_LENGTH = 128;
export const DIAGNOSTICS_EVENT_NAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?)*$/;

export type DiagnosticsLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/**
 * Runtime is a controlled token (up to 32 characters in lowercase kebab-case), not a company-level enumeration:
 * Specific values are determined by each product's Control Plane. If a new runtime is added to a product, there is no need to modify this package.
 */
export type DiagnosticsRuntime = string;
export const DIAGNOSTICS_RUNTIME_PATTERN =
  /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,30}[a-z0-9]$|^[a-z0-9]$/;

/** Canonical attributes are flat safe scalars; builder inputs remain untrusted. */
export type DiagnosticsJsonValue = string | number | boolean;
export type DiagnosticsAttributes = Record<string, unknown>;

export type DiagnosticsEvent = {
  eventName: string;
  /** Compatibility input only; canonical msg is always the normalized event name. */
  msg?: string;
  level?: DiagnosticsLevel;
  traceContext?: Partial<DiagnosticsTraceContext> | null;
  entityType?: string;
  entityId?: string;
  operationId?: string;
  decision?: string;
  decisionReason?: string;
  sourceOfTruth?: string;
  mutation?: string;
  retryable?: boolean;
  retryCount?: number;
  durationMs?: number;
  http?: {
    method?: string;
    route?: string;
    target?: string;
    statusCode?: number;
    requestId?: string;
  };
  error?: unknown;
  attrs?: Record<string, unknown>;
};

export type DiagnosticsRecord = {
  'schema.version': typeof DIAGNOSTICS_SCHEMA_VERSION;
  time: string;
  level: DiagnosticsLevel;
  msg: string;
  'event.name': string;
  runtime: DiagnosticsRuntime;
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  tracestate?: string;
  'service.name': string;
  'service.version'?: string;
  'entity.type'?: string;
  'entity.id'?: string;
  'operation.id'?: string;
  decision?: string;
  'decision.reason'?: string;
  source_of_truth?: string;
  mutation?: string;
  retryable?: boolean;
  retry_count?: number;
  'event.duration'?: number;
  'http.request.method'?: string;
  'url.path'?: string;
  'url.full'?: string;
  'http.response.status_code'?: number;
  'http.request_id'?: string;
  'exception.type'?: string;
  attributes?: Record<string, DiagnosticsJsonValue>;
};

export type DiagnosticsWriter = (record: DiagnosticsRecord) => void | Promise<void>;
export type DiagnosticsTransport = {
  writer: DiagnosticsWriter;
  flush?: () => void | Promise<void>;
};

export type DiagnosticsRecordDecodeResult =
  | { ok: true; record: DiagnosticsRecord }
  | {
      ok: false;
      reason: 'invalid_record' | 'unsupported_schema';
      schemaVersion?: unknown;
    };

export const DIAGNOSTICS_LEVEL_ORDER: Record<DiagnosticsLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

export function isDiagnosticsLevel(value: unknown): value is DiagnosticsLevel {
  return (
    value === 'trace' ||
    value === 'debug' ||
    value === 'info' ||
    value === 'warn' ||
    value === 'error' ||
    value === 'fatal'
  );
}

export function isDiagnosticsRuntime(value: unknown): value is DiagnosticsRuntime {
  return typeof value === 'string' && DIAGNOSTICS_RUNTIME_PATTERN.test(value);
}

export function isDiagnosticsEventName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= DIAGNOSTICS_EVENT_NAME_MAX_LENGTH &&
    DIAGNOSTICS_EVENT_NAME_PATTERN.test(value)
  );
}

export function isDiagnosticsRecord(value: unknown): value is DiagnosticsRecord {
  return decodeDiagnosticsRecord(value).ok;
}

export function decodeDiagnosticsRecord(value: unknown): DiagnosticsRecordDecodeResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'invalid_record' };
  }
  const source = value as Record<string, unknown>;
  if (source['schema.version'] !== DIAGNOSTICS_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: 'unsupported_schema',
      schemaVersion: source['schema.version'],
    };
  }
  if (Object.keys(source).some((key) => !DIAGNOSTICS_RECORD_KEYS.has(key))) {
    return { ok: false, reason: 'invalid_record' };
  }

  const record = source as Partial<DiagnosticsRecord>;
  const hasTrace = record.trace_id !== undefined || record.span_id !== undefined;
  const valid =
    isIsoTime(record.time) &&
    isDiagnosticsLevel(record.level) &&
    isDiagnosticsEventName(record['event.name']) &&
    record.msg === record['event.name'] &&
    isDiagnosticsRuntime(record.runtime) &&
    isControlledDiagnosticsString(record['service.name']) &&
    optionalControlledString(record['service.version']) &&
    (!hasTrace || (isNonZeroHex(record.trace_id, 32) && isNonZeroHex(record.span_id, 16))) &&
    (record.parent_span_id === undefined || isNonZeroHex(record.parent_span_id, 16)) &&
    optionalPrintableString(record.tracestate, 512) &&
    optionalControlledString(record['entity.type']) &&
    optionalControlledString(record['entity.id']) &&
    optionalControlledString(record['operation.id']) &&
    optionalControlledString(record.decision) &&
    optionalControlledString(record['decision.reason']) &&
    optionalControlledString(record.source_of_truth) &&
    optionalControlledString(record.mutation) &&
    optionalBoolean(record.retryable) &&
    optionalNonNegativeNumber(record.retry_count) &&
    optionalNonNegativeNumber(record['event.duration']) &&
    optionalHttpMethod(record['http.request.method']) &&
    optionalUrlSummary(record['url.path']) &&
    optionalUrlSummary(record['url.full']) &&
    optionalHttpStatus(record['http.response.status_code']) &&
    optionalControlledString(record['http.request_id']) &&
    optionalExceptionType(record['exception.type']) &&
    (record.attributes === undefined || isSafeDiagnosticsAttributes(record.attributes));

  return valid
    ? { ok: true, record: source as DiagnosticsRecord }
    : { ok: false, reason: 'invalid_record' };
}

const DIAGNOSTICS_RECORD_KEYS = new Set<string>([
  'schema.version',
  'time',
  'level',
  'msg',
  'event.name',
  'runtime',
  'trace_id',
  'span_id',
  'parent_span_id',
  'tracestate',
  'service.name',
  'service.version',
  'entity.type',
  'entity.id',
  'operation.id',
  'decision',
  'decision.reason',
  'source_of_truth',
  'mutation',
  'retryable',
  'retry_count',
  'event.duration',
  'http.request.method',
  'url.path',
  'url.full',
  'http.response.status_code',
  'http.request_id',
  'exception.type',
  'attributes',
]);

function isIsoTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function optionalControlledString(value: unknown): boolean {
  return value === undefined || isControlledDiagnosticsString(value);
}

function optionalPrintableString(value: unknown, maxLength: number): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.length > 0 &&
      value.length <= maxLength &&
      /^[\x20-\x7e]+$/.test(value))
  );
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function optionalNonNegativeNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function optionalHttpMethod(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(value))
  );
}

function optionalHttpStatus(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599)
  );
}

function optionalUrlSummary(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.length <= 2048 &&
      value !== '[redacted-url]' &&
      summarizeDiagnosticsUrl(value) === value)
  );
}

function optionalExceptionType(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(value))
  );
}

function isNonZeroHex(value: unknown, length: number): value is string {
  return (
    typeof value === 'string' &&
    new RegExp(`^[0-9a-f]{${length}}$`).test(value) &&
    !new RegExp(`^0{${length}}$`).test(value)
  );
}
