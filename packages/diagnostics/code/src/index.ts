// Record Protocol and Construction
export {
  DIAGNOSTICS_LEVEL_ORDER,
  DIAGNOSTICS_EVENT_NAME_MAX_LENGTH,
  DIAGNOSTICS_EVENT_NAME_PATTERN,
  DIAGNOSTICS_RUNTIME_PATTERN,
  DIAGNOSTICS_SCHEMA_VERSION,
  decodeDiagnosticsRecord,
  isDiagnosticsLevel,
  isDiagnosticsEventName,
  isDiagnosticsRecord,
  isDiagnosticsRuntime,
} from './schema.js';
export type {
  DiagnosticsAttributes,
  DiagnosticsEvent,
  DiagnosticsJsonValue,
  DiagnosticsLevel,
  DiagnosticsRecord,
  DiagnosticsRecordDecodeResult,
  DiagnosticsRuntime,
  DiagnosticsTransport,
  DiagnosticsWriter,
} from './schema.js';
export {
  createDiagnosticsRecord,
  normalizeDiagnosticsEventName,
  sanitizeDiagnosticsRecord,
} from './event.js';
export type { DiagnosticsRecordDefaults } from './event.js';

// Field Validation and Masking
export {
  isControlledDiagnosticsString,
  isSafeDiagnosticsAttributes,
  isSensitiveDiagnosticsKey,
  sanitizeDiagnosticsAttribute,
  sanitizeDiagnosticsAttributes,
  sanitizeDiagnosticsValue,
  summarizeDiagnosticsUrl,
} from './redaction.js';

// tracking context
export {
  createChildTraceContext,
  createRootTraceContext,
  createTraceContext,
  extractTraceContext,
  formatTraceparent,
  injectTraceContext,
  parseTraceparent,
  TRACE_HEADERS,
} from './trace.js';
export type { DiagnosticsTraceContext } from './trace.js';
