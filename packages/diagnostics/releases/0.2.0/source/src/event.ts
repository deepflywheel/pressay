import {
  DIAGNOSTICS_EVENT_NAME_MAX_LENGTH,
  DIAGNOSTICS_SCHEMA_VERSION,
  isDiagnosticsEventName,
  type DiagnosticsAttributes,
  type DiagnosticsEvent,
  type DiagnosticsRecord,
  type DiagnosticsRuntime,
} from './schema.js';
import {
  isControlledDiagnosticsString,
  sanitizeDiagnosticsAttributes,
  summarizeDiagnosticsUrl,
} from './redaction.js';
import { createTraceContext } from './trace.js';

export type DiagnosticsRecordDefaults = {
  serviceName: string;
  serviceVersion?: string;
  runtime: DiagnosticsRuntime;
  defaultAttributes?: DiagnosticsAttributes;
  time?: string;
};

export function createDiagnosticsRecord(
  input: DiagnosticsEvent,
  defaults: DiagnosticsRecordDefaults
): DiagnosticsRecord {
  const rawAttributes: Record<string, unknown> = {
    ...defaults.defaultAttributes,
    ...input.attrs,
  };
  const semantic = extractSemanticFields(input, rawAttributes);
  const eventName = normalizeDiagnosticsEventName(input.eventName);
  const record: DiagnosticsRecord = {
    'schema.version': DIAGNOSTICS_SCHEMA_VERSION,
    time: normalizeTime(defaults.time),
    level: input.level ?? 'info',
    msg: eventName,
    'event.name': eventName,
    runtime: defaults.runtime,
    'service.name': controlledOr(defaults.serviceName, 'diagnostics-service'),
  };

  setIfDefined(
    record,
    'service.version',
    safeControlledString(defaults.serviceVersion)
  );
  if (input.traceContext) {
    const trace = createTraceContext(input.traceContext);
    record.trace_id = trace.traceId;
    record.span_id = trace.spanId;
    if (trace.parentSpanId) record.parent_span_id = trace.parentSpanId;
    if (trace.tracestate) record.tracestate = trace.tracestate;
  }

  setIfDefined(record, 'entity.type', safeControlledString(semantic.entityType));
  setIfDefined(record, 'entity.id', safeControlledString(semantic.entityId));
  setIfDefined(record, 'operation.id', safeControlledString(semantic.operationId));
  setIfDefined(record, 'decision', safeControlledString(semantic.decision));
  setIfDefined(
    record,
    'decision.reason',
    safeControlledString(semantic.decisionReason)
  );
  setIfDefined(
    record,
    'source_of_truth',
    safeControlledString(semantic.sourceOfTruth)
  );
  setIfDefined(record, 'mutation', safeControlledString(semantic.mutation));
  setIfDefined(record, 'retryable', semantic.retryable);
  setIfDefined(record, 'retry_count', safeNonNegativeNumber(semantic.retryCount));
  setIfDefined(record, 'event.duration', safeNonNegativeNumber(input.durationMs));
  setIfDefined(record, 'http.request.method', normalizeHttpMethod(input.http?.method));
  setIfDefined(record, 'url.path', safeUrlSummary(input.http?.route));
  setIfDefined(record, 'url.full', safeUrlSummary(input.http?.target));
  setIfDefined(
    record,
    'http.response.status_code',
    safeHttpStatus(input.http?.statusCode)
  );
  setIfDefined(
    record,
    'http.request_id',
    safeControlledString(input.http?.requestId)
  );

  if (input.error !== undefined) addError(record, input.error);
  promoteCanonicalAttributes(record, rawAttributes);

  const attributes = sanitizeDiagnosticsAttributes(rawAttributes);
  if (attributes) record.attributes = attributes;
  return record;
}

/** Rebuilds a typed record through the same canonical builder whitelist. */
export function sanitizeDiagnosticsRecord(record: DiagnosticsRecord): DiagnosticsRecord {
  const rebuilt = createDiagnosticsRecord(
    {
      eventName: record['event.name'],
      level: record.level,
      traceContext:
        record.trace_id && record.span_id
          ? {
              traceId: record.trace_id,
              spanId: record.span_id,
              parentSpanId: record.parent_span_id,
              tracestate: record.tracestate,
            }
          : null,
      entityType: record['entity.type'],
      entityId: record['entity.id'],
      operationId: record['operation.id'],
      decision: record.decision,
      decisionReason: record['decision.reason'],
      sourceOfTruth: record.source_of_truth,
      mutation: record.mutation,
      retryable: record.retryable,
      retryCount: record.retry_count,
      durationMs: record['event.duration'],
      http: {
        method: record['http.request.method'],
        route: record['url.path'],
        target: record['url.full'],
        statusCode: record['http.response.status_code'],
        requestId: record['http.request_id'],
      },
      attrs: record.attributes,
    },
    {
      runtime: record.runtime,
      serviceName: record['service.name'],
      serviceVersion: record['service.version'],
      time: record.time,
    }
  );
  setIfDefined(
    rebuilt,
    'exception.type',
    safeExceptionType(record['exception.type'])
  );
  return rebuilt;
}

export function normalizeDiagnosticsEventName(value: string): string {
  const segments = String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '.')
    .split('.')
    .map((segment) => segment.replace(/^[-_]+|[-_]+$/g, '').slice(0, 64))
    .filter(Boolean);
  const accepted: string[] = [];
  for (const segment of segments) {
    const candidate = [...accepted, segment].join('.');
    if (candidate.length > DIAGNOSTICS_EVENT_NAME_MAX_LENGTH) break;
    accepted.push(segment);
  }
  const normalized = accepted.join('.');
  return isDiagnosticsEventName(normalized) ? normalized : 'runtime.event';
}

function promoteCanonicalAttributes(
  record: DiagnosticsRecord,
  attributes: Record<string, unknown>
): void {
  setIfMissing(record, 'event.duration', safeNonNegativeNumber(attributes['event.duration']));
  setIfMissing(record, 'http.request.method', normalizeHttpMethod(attributes['http.request.method']));
  setIfMissing(record, 'url.path', safeUrlSummary(attributes['url.path']));
  setIfMissing(record, 'url.full', safeUrlSummary(attributes['url.full']));
  setIfMissing(
    record,
    'http.response.status_code',
    safeHttpStatus(attributes['http.response.status_code'])
  );
  setIfMissing(
    record,
    'http.request_id',
    safeControlledString(attributes['http.request_id'])
  );
  setIfMissing(
    record,
    'exception.type',
    safeExceptionType(attributes['exception.type'])
  );
  for (const key of CANONICAL_ATTRIBUTE_KEYS) delete attributes[key];
}

function extractSemanticFields(
  input: DiagnosticsEvent,
  attributes: Record<string, unknown>
): Omit<
  DiagnosticsEvent,
  'eventName' | 'msg' | 'level' | 'traceContext' | 'http' | 'error' | 'attrs'
> {
  const semantic = {
    entityType: input.entityType ?? readString(attributes, 'entity.type'),
    entityId: input.entityId ?? readString(attributes, 'entity.id'),
    operationId: input.operationId ?? readString(attributes, 'operation.id'),
    decision: input.decision ?? readString(attributes, 'decision'),
    decisionReason:
      input.decisionReason ?? readString(attributes, 'decision.reason'),
    sourceOfTruth:
      input.sourceOfTruth ?? readString(attributes, 'source_of_truth'),
    mutation: input.mutation ?? readString(attributes, 'mutation'),
    retryable: input.retryable ?? readBoolean(attributes, 'retryable'),
    retryCount: input.retryCount ?? readNumber(attributes, 'retry_count'),
    durationMs: input.durationMs,
  };
  for (const key of SEMANTIC_ATTRIBUTE_KEYS) delete attributes[key];
  return semantic;
}

const SEMANTIC_ATTRIBUTE_KEYS = [
  'entity.type',
  'entity.id',
  'operation.id',
  'decision',
  'decision.reason',
  'source_of_truth',
  'mutation',
  'retryable',
  'retry_count',
];
const CANONICAL_ATTRIBUTE_KEYS = [
  'event.duration',
  'http.request.method',
  'url.path',
  'url.full',
  'http.response.status_code',
  'http.request_id',
  'exception.type',
  'exception.message',
  'exception.stacktrace',
];

function addError(record: DiagnosticsRecord, error: unknown): void {
  if (error instanceof Error) {
    setIfDefined(record, 'exception.type', safeExceptionType(error.name));
    return;
  }
  setIfDefined(record, 'exception.type', safeExceptionType(typeof error));
}

function normalizeTime(value: string | undefined): string {
  if (value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && new Date(parsed).toISOString() === value) {
      return value;
    }
  }
  return new Date().toISOString();
}

function controlledOr(value: unknown, fallback: string): string {
  return safeControlledString(value) ?? fallback;
}

function safeControlledString(value: unknown): string | undefined {
  return isControlledDiagnosticsString(value) ? value : undefined;
}

function safeExceptionType(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(value)
    ? value
    : undefined;
}

function safeNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function safeHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
    ? value
    : undefined;
}

function normalizeHttpMethod(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const method = value.toUpperCase();
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(
    method
  )
    ? method
    : undefined;
}

function safeUrlSummary(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const summarized = summarizeDiagnosticsUrl(value);
  return summarized && summarized !== '[redacted-url]' ? summarized : undefined;
}

function readString(
  attributes: Record<string, unknown>,
  key: string
): string | undefined {
  return typeof attributes[key] === 'string'
    ? (attributes[key] as string)
    : undefined;
}

function readBoolean(
  attributes: Record<string, unknown>,
  key: string
): boolean | undefined {
  return typeof attributes[key] === 'boolean'
    ? (attributes[key] as boolean)
    : undefined;
}

function readNumber(
  attributes: Record<string, unknown>,
  key: string
): number | undefined {
  return typeof attributes[key] === 'number'
    ? (attributes[key] as number)
    : undefined;
}

function setIfDefined(
  target: DiagnosticsRecord,
  key: keyof DiagnosticsRecord,
  value: unknown
): void {
  if (value === undefined || value === null || value === '') return;
  (target as Record<string, unknown>)[key] = value;
}

function setIfMissing(
  target: DiagnosticsRecord,
  key: keyof DiagnosticsRecord,
  value: unknown
): void {
  if (target[key] !== undefined) return;
  setIfDefined(target, key, value);
}
