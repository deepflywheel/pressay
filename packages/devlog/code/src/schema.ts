/**
 * DevLog compatible name: the fact owner of the canonical protocol is @deepflywheel/diagnostics.
 * Only the re-export referenced by the same implementation is performed here (asserted by compat.test), and it is prohibited to degenerate into a copy.
 */
export {
  DIAGNOSTICS_LEVEL_ORDER as DEVLOG_LEVEL_ORDER,
  DIAGNOSTICS_EVENT_NAME_MAX_LENGTH as DEVLOG_EVENT_NAME_MAX_LENGTH,
  DIAGNOSTICS_EVENT_NAME_PATTERN as DEVLOG_EVENT_NAME_PATTERN,
  DIAGNOSTICS_RUNTIME_PATTERN as DEVLOG_RUNTIME_PATTERN,
  DIAGNOSTICS_SCHEMA_VERSION as DEVLOG_SCHEMA_VERSION,
  decodeDiagnosticsRecord as decodeDevlogRecord,
  isDiagnosticsLevel as isDevlogLevel,
  isDiagnosticsEventName as isDevlogEventName,
  isDiagnosticsRecord as isDevlogRecord,
  isDiagnosticsRuntime as isDevlogRuntime,
} from '@deepflywheel/diagnostics';
export type {
  DiagnosticsAttributes as DevlogAttributes,
  DiagnosticsEvent as DevlogEvent,
  DiagnosticsJsonValue as DevlogJsonValue,
  DiagnosticsLevel as DevlogLevel,
  DiagnosticsRecord as DevlogRecord,
  DiagnosticsRecordDecodeResult as DevlogRecordDecodeResult,
  DiagnosticsRuntime as DevlogRuntime,
  DiagnosticsTransport as DevlogTransport,
  DiagnosticsWriter as DevlogWriter,
} from '@deepflywheel/diagnostics';
