/** DevLog 兼容名：builder 的事实 owner 是 @deepflywheel/diagnostics。 */
export {
  createDiagnosticsRecord as createDevlogRecord,
  normalizeDiagnosticsEventName as normalizeDevlogEventName,
  sanitizeDiagnosticsRecord as sanitizeDevlogRecord,
} from '@deepflywheel/diagnostics';
export type { DiagnosticsRecordDefaults as DevlogRecordDefaults } from '@deepflywheel/diagnostics';
