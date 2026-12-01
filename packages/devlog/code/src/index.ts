// Log collection and transmission
export { createDevlogLogger } from './logger.js';
export type { DevlogLogger, DevlogLoggerOptions } from './logger.js';
export { createMemoryDevlogWriter } from './memory.js';
export type { MemoryDevlogWriter } from './memory.js';
export {
  createCompositeDevlogWriter,
  createLocalDevlogBridgeWriter,
  createRemoteDevlogWriter,
  LOCAL_DEVLOG_BRIDGE_TOKEN_HEADER,
} from './remote.js';
export type {
  LocalDevlogBridgeFetch,
  LocalDevlogBridgeWriter,
  LocalDevlogBridgeWriterOptions,
  LocalDevlogBridgeWriterStats,
  RemoteDevlogFetch,
  RemoteDevlogWriter,
  RemoteDevlogWriterOptions,
  RemoteDevlogWriterStats,
} from './remote.js';

// Record Protocol and Construction
export {
  DEVLOG_LEVEL_ORDER,
  DEVLOG_EVENT_NAME_MAX_LENGTH,
  DEVLOG_EVENT_NAME_PATTERN,
  DEVLOG_SCHEMA_VERSION,
  decodeDevlogRecord,
  isDevlogLevel,
  isDevlogEventName,
  isDevlogRecord,
  isDevlogRuntime,
} from './schema.js';
export type {
  DevlogAttributes,
  DevlogEvent,
  DevlogJsonValue,
  DevlogLevel,
  DevlogRecord,
  DevlogRecordDecodeResult,
  DevlogRuntime,
  DevlogTransport,
  DevlogWriter,
} from './schema.js';
export { createDevlogRecord, normalizeDevlogEventName, sanitizeDevlogRecord } from './event.js';
export type { DevlogRecordDefaults } from './event.js';

// Field Validation and Masking
export {
  DEVLOG_REDACTED_VALUE,
  DEVLOG_REDACT_PATHS,
  isControlledDevlogString,
  isSafeDevlogAttributes,
  isSensitiveDevlogKey,
  redactInlineSensitiveText,
  sanitizeDevlogAttribute,
  sanitizeDevlogAttributes,
  sanitizeDevlogValue,
  summarizeDevlogUrl,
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
export type { DevlogTraceContext } from './trace.js';
