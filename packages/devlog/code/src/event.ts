/** The fact owner of the DevLog compatible name: builder is @deepflywheel/diagnostics. */
export {
  createDiagnosticsRecord as createDevlogRecord,
  normalizeDiagnosticsEventName as normalizeDevlogEventName,
  sanitizeDiagnosticsRecord as sanitizeDevlogRecord,
} from '@deepflywheel/diagnostics';
export type { DiagnosticsRecordDefaults as DevlogRecordDefaults } from '@deepflywheel/diagnostics';
