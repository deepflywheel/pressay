/** The fact owner for the DevLog compatible name: W3C trace is @deepflywheel/diagnostics. */
export {
  createChildTraceContext,
  createRootTraceContext,
  createTraceContext,
  extractTraceContext,
  formatTraceparent,
  injectTraceContext,
  parseTraceparent,
  TRACE_HEADERS,
} from '@deepflywheel/diagnostics';
export type { DiagnosticsTraceContext as DevlogTraceContext } from '@deepflywheel/diagnostics';
