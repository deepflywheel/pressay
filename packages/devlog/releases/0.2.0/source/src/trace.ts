/** DevLog 兼容名：W3C trace 的事实 owner 是 @deepflywheel/diagnostics。 */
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
