import { z } from 'zod';
import { withContractFieldInvariant } from './field-semantics.js';

// Only classifications and relative measurements cross the diagnostic boundary.
// Do not allow arbitrary strings, exception descriptions, unbounded keys or payloads.
const ms = z.number().int().nonnegative().max(2147483647);
const provider = z.enum(['soniox', 'bailian', 'elevenlabs']);
const attempt = z.object({
  atMs: ms,
  durationMs: ms.optional(),
  manual: z.boolean(),
  grantMs: ms.optional(),
  requestMs: ms.optional(),
  step: z.enum(['prepare', 'grant', 'request', 'complete']).optional(),
  result: z
    .enum([
      'succeeded',
      'empty',
      'timeout',
      'cancelled',
      'rejected',
      'unavailable',
      'error',
      'recording_empty',
      'recording_invalid',
    ])
    .optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  errorCategory: z
    .enum([
      'dns',
      'connect',
      'tls',
      'offline',
      'timeout',
      'authentication',
      'rate_limited',
      'provider_unavailable',
      'invalid_audio',
      'invalid_response',
      'rejected',
      'unknown',
      'cancelled',
    ])
    .optional(),
});
export const RUN_DIAGNOSTICS_SCHEMA = z.object({
  schemaVersion: z.literal(1),
  provider: provider.optional(),
  fileProvider: provider.optional(),
  connectMs: ms.optional(),
  firstTextMs: ms.optional(),
  lastResponseAgeMs: ms.optional(),
  submittedAudioMs: ms.optional(),
  processedAudioMs: ms.optional(),
  pendingAudioMs: ms.optional(),
  finishBudgetMs: ms.optional(),
  finishAtMs: ms.optional(),
  finishEndMs: ms.optional(),
  coverageReason: z
    .enum([
      'internal_gap',
      'pending_preview',
      'missing_timing',
      'voiced_tail',
      'deadline_tail',
      'receipt_mismatch',
      'audio_mismatch',
      'known_gap',
      'stream_lost',
      'buffer_overflow',
    ])
    .optional(),
  gapMs: ms.optional(),
  activeMs: ms.optional(),
  previewDeltaMs: ms.optional(),
  previewShortened: z.boolean().optional(),
  recoveryMatched: z.boolean().optional(),
  incompleteReason: z
    .enum(['coverage', 'known_gap', 'deadline', 'backlog', 'disconnected', 'unknown'])
    .optional(),
  trigger: z.enum(['race', 'unavailable', 'quota', 'incomplete', 'backlog', 'manual']).optional(),
  winner: z.enum(['realtime', 'file', 'partial', 'none']).optional(),
  partial: z.boolean().optional(),
  retryOfferedMs: ms.optional(),
  slowNoticeMs: ms.optional(),
  retryCount: ms.optional(),
  retrySuccessCount: ms.optional(),
  refinementStartMs: ms.optional(),
  refinementEndMs: ms.optional(),
  terminalMs: ms.optional(),
  attempts: z.array(attempt).max(12).optional(),
});
export type RunDiagnostics = z.infer<typeof RUN_DIAGNOSTICS_SCHEMA>;
export type DiagnosticAttempt = z.infer<typeof attempt>;
export const diagnosticMs = (n: number): number =>
  Math.min(2147483647, Math.max(0, Math.round(n) || 0));

const labels = new Set(
  'internal_gap pending_preview missing_timing voiced_tail deadline_tail receipt_mismatch audio_mismatch known_gap stream_lost buffer_overflow soniox bailian elevenlabs realtime file partial none race quota manual incomplete backlog coverage known_gap deadline disconnected unknown unavailable succeeded empty timeout cancelled rejected error recording_empty recording_invalid superseded not_attempted finalized closed prepare grant connect stream finish request complete dns tls offline authentication rate_limited provider_unavailable invalid_audio invalid_response inserted copied failed delivered completed cancelled ticket alternate reconnect warm offline online file_prepare file_grant file_request file_complete file_ticket start dns tcp upgrade ready send response done http_error tls_error ENOTFOUND EAI_AGAIN ECONNREFUSED ECONNRESET ENETUNREACH EHOSTUNREACH ETIMEDOUT EPIPE unauthorized invalid_input create_unknown stop file_start file_end retry_start retry_end slow_notice retry_offered refinement_start refinement_end terminal finish_start finish_end'.split(
    ' ',
  ),
);
const safeLabel =
  /^(kind|stage|error|outcome|provider|fileProvider|winner|result|reason|step|trigger|errorCategory|coverageReason|incompleteReason|event|status|realtimeAsrResult|fileAsrResult|fileAsrFailureStep|realtimeAsrFailureStep|asrFinishResult)$/;
const field = /^[a-z][a-zA-Z0-9]{0,47}$/;
const forbidden =
  /text(?!Ms$)|password|secret|token|credential|authorization|cookie|header|email|address|url|path|body|message|clipboard|transcript|content|base64|prototype|constructor|payload|prompt|deviceId|account|apiKey|rawAudio/i;
export type FeedbackDiagnostics = { schemaVersion: number; [key: string]: unknown };
export const FEEDBACK_DIAGNOSTICS_LIMIT = 128 * 1024;
// Accept future metric groups without changing the feedback endpoint. All retained JSON is ASCII.
export function safeDiagnostics(value: unknown): FeedbackDiagnostics | undefined {
  let count = 0;
  function clean(v: unknown, key: string, depth: number): unknown {
    if (++count > 8192 || depth > 8) throw new RangeError();
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number')
      return Number.isSafeInteger(v) && v >= 0 && v <= 2147483647 ? v : undefined;
    if (typeof v === 'string') return safeLabel.test(key) && labels.has(v) ? v : undefined;
    if (!v || typeof v !== 'object') return undefined;
    if (Array.isArray(v)) {
      if (v.length > 256) throw new RangeError();
      return v.map((item) => clean(item, key, depth + 1)).filter((item) => item !== undefined);
    }
    const result: Record<string, unknown> = {};
    for (const [k, item] of Object.entries(v)) {
      if (!field.test(k) || forbidden.test(k)) continue;
      const data = clean(item, k, depth + 1);
      if (data !== undefined) result[k] = data;
    }
    return result;
  }
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const result = clean(value, '', 0) as FeedbackDiagnostics;
    if (
      typeof result.schemaVersion !== 'number' ||
      result.schemaVersion < 1 ||
      JSON.stringify(result).length > FEEDBACK_DIAGNOSTICS_LIMIT
    )
      return;
    return result;
  } catch {
    return;
  }
}
export const FEEDBACK_DIAGNOSTICS_SCHEMA = withContractFieldInvariant(
  z.record(z.string(), z.unknown()).transform(safeDiagnostics),
  'feedback.safe-diagnostics',
)
  .optional()
  .catch(undefined);
export function feedbackWithDiagnostics<T extends { entry: object }>(
  body: T,
  enabled: boolean,
  raw: unknown,
): T {
  const diagnostics = enabled ? safeDiagnostics(raw) : undefined;
  if (!diagnostics) return body;
  const next = { ...body, entry: { ...body.entry, diagnostics } };
  // JSON length in UTF-8, including the encrypted context. A snapshot must never crowd out feedback.
  try {
    if (
      encodeURIComponent(JSON.stringify(next)).replace(/%[0-9A-F]{2}/g, '_').length <=
      1024 * 1024
    )
      return next;
  } catch {
    return body;
  }
  return body;
}

// One clock per run. Never retain the recognizer's text or the transport error object.
export class RunMetrics {
  readonly data: RunDiagnostics = { schemaVersion: 1 };
  private start = performance.now();
  private last?: number;
  private connection?: number;
  private stop?: number;
  private attempt?: DiagnosticAttempt;
  private phaseAt = 0;
  stopAt(at = performance.now()) {
    this.stop ??= at;
    if (this.last !== undefined) this.data.lastResponseAgeMs = diagnosticMs(this.stop - this.last);
  }
  elapsed(at = performance.now()) {
    return diagnosticMs(at - (this.stop ?? at));
  }
  connect(provider: string) {
    if (provider === 'soniox' || provider === 'bailian' || provider === 'elevenlabs')
      this.data.provider = provider;
    this.connection = performance.now();
  }
  connected() {
    if (this.connection !== undefined)
      this.data.connectMs = diagnosticMs(performance.now() - this.connection);
  }
  response() {
    this.last = performance.now();
    this.data.firstTextMs ??= diagnosticMs(this.last - this.start);
  }
  finish(budget?: number) {
    this.data.finishAtMs = this.elapsed();
    if (budget !== undefined) this.data.finishBudgetMs = diagnosticMs(budget);
  }
  begin(manual: boolean, trigger: NonNullable<RunDiagnostics['trigger']>) {
    if (this.attempt && !this.attempt.result) return;
    this.data.trigger ??= trigger;
    if (manual) this.data.retryCount = (this.data.retryCount ?? 0) + 1;
    const attempts = (this.data.attempts ??= []);
    if (attempts.length >= 12) attempts.splice(1, 1);
    this.attempt = { atMs: this.elapsed(), manual };
    attempts.push(this.attempt);
    this.phaseAt = performance.now();
  }
  report(step: NonNullable<DiagnosticAttempt['step']>, result?: DiagnosticAttempt['result']) {
    const a = this.attempt;
    if (!a || a.result) return;
    const now = performance.now();
    if (a.step !== step || result) {
      if (a.step === 'grant') a.grantMs = diagnosticMs(now - this.phaseAt);
      if (a.step === 'request') a.requestMs = diagnosticMs(now - this.phaseAt);
      this.phaseAt = now;
    }
    a.step = step;
    if (step === 'request') this.data.fileProvider = 'elevenlabs';
    if (result) {
      a.durationMs = diagnosticMs(this.elapsed() - a.atMs);
      a.result = result;
      if (result === 'succeeded' && a.manual)
        this.data.retrySuccessCount = (this.data.retrySuccessCount ?? 0) + 1;
    }
  }
  transport(errorCategory: DiagnosticAttempt['errorCategory'], httpStatus?: number) {
    if (this.attempt)
      Object.assign(this.attempt, { errorCategory, ...(httpStatus ? { httpStatus } : {}) });
  }
  snapshot() {
    const parsed = RUN_DIAGNOSTICS_SCHEMA.safeParse({
      ...this.data,
      ...(this.stop === undefined ? {} : { terminalMs: this.elapsed() }),
    });
    return parsed.success ? parsed.data : undefined;
  }
}
