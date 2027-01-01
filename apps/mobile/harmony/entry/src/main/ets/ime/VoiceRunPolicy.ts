/**
 * Pure run policy for the HarmonyOS IME voice session: shared speech budgets, the hedged ticket request, and the
 * realtime / file ASR diagnostics that ride on run-terminal product events.
 *
 * The HarmonyOS project (ohpm / hvigor) cannot import the `@pressay/contracts` workspace package. Plain values come
 * from the generated copy in `../generated/` (apps/mobile/scripts/generate-native-sources.mjs); the algorithms below
 * are local mirrors. Sources of truth:
 * - SPEECH_TICKET / SPEECH_FALLBACK: packages/contracts/scripts/generate-run-phase.mjs (re-exported, generated)
 * - speechFallbackDelayMs: packages/contracts/src/common/speech-fallback.ts
 * - streamLossAction / streamLossLeavesGap / stopRoute: packages/contracts/src/common/speech-continuity.ts
 * - hedgeTicketRequest: packages/speech-client/src/ticket-hedge.ts
 * - diagnostics enums: packages/contracts/src/http/v1/events.contract.ts (CLIENT_ASR_DIAGNOSTIC_FIELDS)
 * - diagnostics semantics: apps/desktop/src/main/voice/voice-asr-diagnostics.ts
 * apps/mobile/tests/harmony/voice-run-policy.test.ts keeps the mirrors equal to the contracts.
 *
 * No `@ohos` imports here: this file is also loaded by the mobile vitest suite.
 */
import { clientActionForCode, type ClientAction } from '../generated/PressayClientAction.generated';
import {
  SPEECH_CONTINUITY,
  SPEECH_FALLBACK,
  SPEECH_TICKET,
  SPEECH_TIMING,
} from '../generated/PressayRunPhase.generated';

/** Realtime ticket budget and file fallback budget, generated from the contracts. */
export { SPEECH_FALLBACK, SPEECH_TICKET };

// Native sends resolve asynchronously. Keep one tracker per socket, without
// serializing audio behind each individual write acknowledgement.
export class ProviderWrites {
  private pending = 0;
  private failed = false;
  private complete: (() => void) | null = null;

  constructor(private readonly onFailure: () => void) {}

  send(write: () => Promise<boolean>): void {
    if (this.failed || this.complete) return;
    this.pending++;
    try {
      write().then(
        (ok: boolean) => this.settle(ok),
        () => this.settle(false),
      );
    } catch {
      this.settle(false);
    }
  }

  get ended(): boolean {
    return this.complete !== null;
  }

  finalize(done: () => void): void {
    if (this.failed || this.complete) return;
    this.complete = done;
    if (this.pending === 0) done();
  }

  private settle(ok: boolean): void {
    this.pending--;
    if (this.failed) return;
    if (!ok) {
      this.failed = true;
      this.onFailure();
    } else if (this.pending === 0 && this.complete) this.complete();
  }
}

/** Runtime-local hint, never a strict exclusion on a new run. */
export class ProviderCooldown {
  private failure: { owner: string; provider: string; until: number } | null = null;

  remember(owner: string, provider: string): void {
    this.failure = { owner, provider, until: Date.now() + SPEECH_TICKET.providerCooldownMs };
  }

  current(owner: string, preference: string): string | undefined {
    const failure = this.failure;
    if (!failure || owner !== failure.owner || preference !== 'auto' || Date.now() >= failure.until)
      return undefined;
    return failure.provider;
  }
}

/** How long after stop a connected realtime run waits before the file transcription starts racing it. */
export function speechFallbackDelayMs(_durationMs: number): number {
  return SPEECH_FALLBACK.baseDelayMs;
}

// MARK: Recording duration (docs: product/foundations/recording.md "时长契约")

/**
 * Recording duration limits, generated from generate-run-phase.mjs `MAX_RUN_MS` (never written by hand here): a
 * gentle notice from `warningAtMs`, a per-second countdown for the last `urgentCountdownMs`, and a normal stop at
 * `maxRunMs`.
 */
export { SPEECH_TIMING };

/** What the capsule shows about the remaining time (Android `PressayDurationCue`). */
export type DurationCue = 'none' | 'gentle' | 'urgent' | 'stop';

/** Android `PressayDurationPolicy.cueAt`: only a run still listening shows a cue. */
export function durationCueAt(listening: boolean, elapsedMs: number): DurationCue {
  if (!listening) return 'none';
  const remainingMs = SPEECH_TIMING.maxRunMs - elapsedMs;
  if (remainingMs <= 0) return 'stop';
  if (remainingMs <= SPEECH_TIMING.urgentCountdownMs) return 'urgent';
  if (elapsedMs >= SPEECH_TIMING.warningAtMs) return 'gentle';
  return 'none';
}

/**
 * Delay until the next duration tick (Android `warningTick`): the first tick lands on the warning threshold, a
 * gentle cue waits for the countdown, and the countdown ticks every second.
 */
export function nextDurationTickMs(elapsedMs: number): number {
  if (elapsedMs < SPEECH_TIMING.warningAtMs) return SPEECH_TIMING.warningAtMs - elapsedMs;
  const remainingMs = SPEECH_TIMING.maxRunMs - elapsedMs;
  if (remainingMs > SPEECH_TIMING.urgentCountdownMs)
    return Math.max(1_000, remainingMs - SPEECH_TIMING.urgentCountdownMs);
  return 1_000;
}

/** Whole seconds left, rounded up, for the countdown copy. */
export function remainingSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1_000));
}

// MARK: Connection failure and file recovery

/** @ohos.net.http BusinessError codes (2300000 + curl code) that mean the device has no usable network. */
export const OFFLINE_TRANSPORT_CODES: readonly number[] = [
  2300005, // CURLE_COULDNT_RESOLVE_PROXY
  2300006, // CURLE_COULDNT_RESOLVE_HOST
];

/**
 * Android `PressayConnectionFailurePolicy`, from the ticket's transport error: a name that does not resolve means
 * the device is offline, a network failure that never goes to the file path (the upload could not go out either).
 * Anything else (refused, reset, timed out) is the service's.
 */
export function transportFailureKind(code: number | undefined): 'network' | 'service' {
  return code !== undefined && OFFLINE_TRANSPORT_CODES.includes(code) ? 'network' : 'service';
}

/** Retain failed audio for manual recovery even when the utterance is shorter than one second. */
export function emptyRecordingDiscarded(sampleCount: number): boolean {
  return sampleCount === 0;
}

/**
 * Android `canRecoverFile` (`localRecording && fileRecoveryEnabled && confirmed`): the run may continue from the
 * local recording only when the server said so for this account (`/me` `speechFileCapabilities.enabled`). An
 * unknown capability (the server could not be reached) counts as disabled, so an unreachable server fails at once.
 */
export function fileRecoveryAllowed(input: {
  confirmed: boolean;
  localRecording: boolean;
  serverFileCapability: boolean | null;
}): boolean {
  return input.confirmed && input.localRecording && input.serverFileCapability === true;
}

// MARK: Stream continuity (contracts speech-continuity.ts, Android `PressaySpeechContinuityRoute`)

/** Reconnect budgets, generated from generate-run-phase.mjs `SPEECH_CONTINUITY`. */
export { SPEECH_CONTINUITY };

export type StreamLossAction = 'reconnect' | 'recover_file' | 'truncate';

/**
 * Reconnect first, file as the safety net: a stream lost while listening is always replaced so the live preview
 * resumes; after the stop there is nothing left to preview, so the file takes over or what was recognised is
 * delivered. Audio encoding failures are not stream losses.
 */
export function streamLossAction(input: {
  stopped: boolean;
  canRecoverFile: boolean;
}): StreamLossAction {
  if (!input.stopped) return 'reconnect';
  return input.canRecoverFile ? 'recover_file' : 'truncate';
}

/** The dropped stream accepted audio beyond the leading boundary: the realtime transcript has a known gap. */
export function streamLossLeavesGap(input: {
  submittedBytes: number;
  leadingBoundaryBytes: number;
}): boolean {
  return input.submittedBytes > input.leadingBoundaryBytes;
}

/** At stop: a known gap goes to the whole-recording file transcription when it is allowed. */
export function stopRoute(input: {
  fileRecoveryRequired: boolean;
  knownAudioGap: boolean;
  canRecoverFile: boolean;
  command?: boolean;
}): 'recover_file' | 'finish_realtime' | 'reject_incomplete_command' {
  if (input.fileRecoveryRequired || (input.knownAudioGap && input.canRecoverFile))
    return 'recover_file';
  if (input.knownAudioGap && input.command) return 'reject_incomplete_command';
  return 'finish_realtime';
}

/** Wait before the [attempt]th (from 0) reconnect; the last step repeats (Android `PressaySpeechContinuityPolicy`). */
export function reconnectBackoffMs(attempt: number): number {
  const sequence = SPEECH_CONTINUITY.reconnectBackoffMs;
  return sequence[Math.min(Math.max(0, attempt), sequence.length - 1)];
}

/** No limit while listening; after the stop only a fixed budget, counted from the stop. */
export function reconnectBudgetRemainingMs(input: {
  stopped: boolean;
  stoppedAt: number;
  now: number;
}): number {
  if (!input.stopped) return Number.POSITIVE_INFINITY;
  return input.stoppedAt + SPEECH_CONTINUITY.reconnectAfterStopBudgetMs - input.now;
}

/** @ohos.net.http BusinessError for CURLE_OPERATION_TIMEDOUT. */
export const HTTP_TIMEOUT_CODE = 2300028;

export function ticketAction(status: number, code: string): ClientAction {
  return status === 401 ? 'reauth' : clientActionForCode(code);
}

/** Only a refused continuation can fall back on a forbidden response. */
export function ticketAllowsFile(status: number, code: string, continuation: boolean): boolean {
  const action = ticketAction(status, code);
  return (
    action === 'retry_later' ||
    (continuation ? status === 403 && code === 'forbidden' : action === 'wait_quota')
  );
}

export function reconnectRetryable(outcome: GrantOutcome): boolean {
  // `invalid` is a grant this build cannot use (e.g. an unsupported provider): the next ticket may carry another.
  switch (outcome.kind) {
    case 'network':
    case 'timeout':
    case 'cancelled':
    case 'invalid':
      return true;
    case 'http':
      return (
        outcome.code !== 'rate_limited' &&
        ticketAction(outcome.status, outcome.code) === 'retry_later'
      );
    default:
      return false;
  }
}

// MARK: Hedged ticket request

/** How one ticket attempt ended, as the hedge needs to know it. */
export type TicketAttemptVerdict = 'settle' | 'transport';

/** One attempt in flight: `cancel` tears its connection down (the promise may then never settle). */
export interface HedgeAttempt<R> {
  promise: Promise<R>;
  cancel(): void;
}

export interface HedgeOptions<R> {
  /** Only `transport` failures (no HTTP response) let the other attempts carry on. */
  classify(result: R): TicketAttemptVerdict;
  /** Result when the whole budget ran out with no answer at all (no attempt even failed). */
  timedOut(): R;
  /** Result when the caller cancelled the hedge. */
  cancelled(): R;
  /** Called once when the hedge settles (not on cancel): requests sent and wait from the first send. */
  onSettled?(stats: { attempts: number; elapsedMs: number }): void;
  timeoutMs?: number;
  hedgeDelayMs?: number;
  maxAttempts?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface Hedge<R> {
  promise: Promise<R>;
  /** The run ended: tear every attempt down and settle with `cancelled()`. */
  cancel(): void;
}

/**
 * Send the same ticket request up to `maxAttempts` times and take the first answer (contracts `hedgeTicketRequest`).
 *
 * Every attempt MUST carry the same requestId: the server joins concurrent duplicates and replays an issued run, so
 * a hedge never mints a second provider credential. The next attempt starts after `hedgeDelayMs` without an answer,
 * or right away after a transport failure. All attempts share one budget from the first send; attempt i gets what
 * is left. Any HTTP answer (success or rejection) settles and cancels the rest; when every attempt failed in
 * transport, the last failure is returned. Unlike the contracts version, a hard deadline at the end of the budget
 * also settles the hedge, because a destroyed or stuck HarmonyOS request is not guaranteed to settle its promise.
 */
export function hedgeTicketRequest<R>(
  send: (attempt: number, timeoutMs: number) => HedgeAttempt<R>,
  options: HedgeOptions<R>,
): Hedge<R> {
  const timeoutMs = options.timeoutMs ?? SPEECH_TICKET.timeoutMs;
  const hedgeDelayMs = options.hedgeDelayMs ?? SPEECH_TICKET.hedgeDelayMs;
  const maxAttempts = Math.max(1, options.maxAttempts ?? SPEECH_TICKET.maxAttempts);
  const now = options.now ?? ((): number => Date.now());
  const setTimer = options.setTimer ?? ((callback, ms): unknown => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle): void => clearTimeout(handle as number));
  const startedAt = now();
  const attempts: HedgeAttempt<R>[] = [];
  let pending = 0;
  let settled = false;
  let hedgeTimer: unknown = null;
  let deadlineTimer: unknown = null;
  let lastFailure: { value: R } | null = null;
  let resolvePromise: (value: R) => void = () => undefined;
  const promise = new Promise<R>((resolve) => {
    resolvePromise = resolve;
  });

  const finish = (value: R, report = true): void => {
    if (settled) return;
    settled = true;
    if (report)
      options.onSettled?.({
        attempts: attempts.length,
        elapsedMs: Math.max(0, Math.round(now() - startedAt)),
      });
    if (hedgeTimer !== null) clearTimer(hedgeTimer);
    if (deadlineTimer !== null) clearTimer(deadlineTimer);
    hedgeTimer = null;
    deadlineTimer = null;
    for (const attempt of attempts) {
      try {
        attempt.cancel();
      } catch {
        /* already gone */
      }
    }
    resolvePromise(value);
  };

  const remaining = (): number => timeoutMs - (now() - startedAt);
  const canLaunch = (): boolean => !settled && attempts.length < maxAttempts && remaining() > 0;

  const armHedge = (): void => {
    if (hedgeTimer !== null) clearTimer(hedgeTimer);
    hedgeTimer = null;
    if (attempts.length >= maxAttempts) return;
    hedgeTimer = setTimer(() => {
      hedgeTimer = null;
      if (canLaunch()) launch();
    }, hedgeDelayMs);
  };

  const launch = (): void => {
    const index = attempts.length;
    let attempt: HedgeAttempt<R>;
    try {
      attempt = send(index, Math.max(1, Math.ceil(remaining())));
    } catch {
      attempt = { promise: Promise.reject(new Error('send')), cancel: () => undefined };
    }
    attempts.push(attempt);
    pending += 1;
    armHedge();
    attempt.promise.then(
      (result) => {
        pending -= 1;
        if (settled) return;
        if (options.classify(result) === 'settle') {
          finish(result);
          return;
        }
        lastFailure = { value: result };
        if (canLaunch()) launch();
        else if (pending === 0) finish(result);
      },
      () => {
        pending -= 1;
        if (settled) return;
        if (canLaunch()) launch();
        else if (pending === 0) finish(lastFailure ? lastFailure.value : options.timedOut());
      },
    );
  };

  deadlineTimer = setTimer(() => {
    deadlineTimer = null;
    finish(lastFailure ? lastFailure.value : options.timedOut());
  }, timeoutMs);
  launch();
  return { promise, cancel: () => finish(options.cancelled(), false) };
}

// MARK: ASR diagnostics (events.contract.ts CLIENT_ASR_DIAGNOSTIC_FIELDS)

export const REALTIME_ASR_RESULTS = [
  'succeeded',
  'empty',
  'error',
  'timeout',
  'rejected',
  'incomplete',
  'cancelled',
  'superseded',
  'not_attempted',
] as const;
export const REALTIME_ASR_STEPS = ['prepare', 'grant', 'connect', 'stream', 'finish'] as const;
export const ASR_FINISH_RESULTS = ['finalized', 'closed', 'timeout', 'cancelled', 'error'] as const;
export const FILE_ASR_STEPS = ['prepare', 'grant', 'request', 'complete'] as const;
export const FILE_ASR_RESULTS = [
  'succeeded',
  'empty',
  'recording_empty',
  'recording_invalid',
  'timeout',
  'cancelled',
  'rejected',
  'unavailable',
  'error',
] as const;
export type RealtimeAsrResult = (typeof REALTIME_ASR_RESULTS)[number];
export type RealtimeAsrStep = (typeof REALTIME_ASR_STEPS)[number];
export type AsrFinishResult = (typeof ASR_FINISH_RESULTS)[number];
export type FileAsrStep = (typeof FILE_ASR_STEPS)[number];
export type FileAsrResult = (typeof FILE_ASR_RESULTS)[number];

/** Exactly the optional ASR diagnostic fields of the product-event run envelope. */
export interface ClientAsrDiagnostics {
  runDiagnostics?: Record<string, unknown>;
  realtimeGrantWaitMs?: number | null;
  realtimeGrantAttempts?: number | null;
  realtimeAsrResult?: RealtimeAsrResult | null;
  realtimeAsrFailureStep?: RealtimeAsrStep | null;
  asrFinishWaitMs?: number | null;
  asrFinishResult?: AsrFinishResult | null;
  fileAsrWaitMs?: number | null;
  fileAsrFailureStep?: FileAsrStep | null;
  fileAsrResult?: FileAsrResult | null;
}

const MAX_INT = 2147483647;
function clampMs(ms: number): number {
  return Math.min(MAX_INT, Math.max(0, Math.round(ms)));
}

/**
 * One run's ASR diagnostics. The first realtime result wins; a later report is ignored. While a realtime step is
 * pending its result is null; freeze() turns a still-pending step (and a pending provider finish or file attempt)
 * into `cancelled`.
 */
export class AsrDiagnostics {
  private readonly data: ClientAsrDiagnostics = {
    realtimeAsrResult: 'not_attempted',
    realtimeAsrFailureStep: null,
  };
  private step: RealtimeAsrStep | null = null;
  private finishStartedAt: number | null = null;
  private fileStartedAt: number | null = null;
  readonly metrics: Record<string, unknown> = { schemaVersion: 1 };
  private stopAt: number | null = null;
  private phaseAt = 0;
  private attempts: Record<string, unknown>[] = [];
  private lastResponse: number | null = null;
  stopped(): void {
    this.stopAt = this.now();
    if (this.lastResponse !== null)
      this.metrics.lastResponseAgeMs = clampMs(this.stopAt - this.lastResponse);
  }
  elapsed(): number {
    return this.stopAt === null ? 0 : clampMs(this.now() - this.stopAt);
  }
  text(start: number): void {
    this.lastResponse = this.now();
    this.metrics.firstTextMs ??= clampMs(this.lastResponse - start);
  }
  transport(status?: number, category?: string): void {
    if (!this.filePending) return;
    const a = this.attempts[this.attempts.length - 1];
    if (status) a.httpStatus = status;
    if (category) a.errorCategory = category;
  }
  private endPhase(): void {
    const a = this.attempts[this.attempts.length - 1];
    if (this.fileStep === 'request') a.requestMs = clampMs(this.now() - this.phaseAt);
    if (this.fileStep === 'grant') a.grantMs = clampMs(this.now() - this.phaseAt);
    this.phaseAt = this.now();
  }
  private filePending = false;
  private fileStep: FileAsrStep = 'prepare';
  private frozen: ClientAsrDiagnostics | null = null;

  constructor(private readonly now: () => number = (): number => Date.now()) {}

  /** Realtime step the run is at now, or null before confirm. */
  get realtimeStep(): RealtimeAsrStep | null {
    return this.step;
  }

  /** The realtime branch already has its final result. */
  get realtimeSettled(): boolean {
    const result = this.data.realtimeAsrResult;
    return result !== null && result !== undefined && result !== 'not_attempted';
  }

  /**
   * Advance the realtime step (no result) or record its final result (the first one wins). `superseded` while the
   * ticket is still outstanding is recorded as a grant timeout: a stuck ticket must not hide behind the file win.
   */
  reportRealtime(step: RealtimeAsrStep | null, result?: RealtimeAsrResult): void {
    if (this.frozen || this.realtimeSettled) return;
    this.step = step ?? this.step;
    const recorded = result === 'superseded' && this.step === 'grant' ? 'timeout' : result;
    this.data.realtimeAsrResult = recorded ?? null;
    this.data.realtimeAsrFailureStep =
      recorded === undefined ||
      recorded === 'succeeded' ||
      recorded === 'empty' ||
      recorded === 'not_attempted'
        ? null
        : (this.step ?? null);
  }

  /** Realtime failed at whatever step it was at. */
  failRealtime(result: RealtimeAsrResult = 'error'): void {
    if (this.step !== null) this.reportRealtime(this.step, result);
  }

  /** The run's own ticket hedge settled: keep the first one only. */
  reportGrantWait(stats: { attempts: number; elapsedMs: number }): void {
    if (this.frozen || this.data.realtimeGrantWaitMs != null) return;
    this.data.realtimeGrantWaitMs = clampMs(stats.elapsedMs);
    this.data.realtimeGrantAttempts = Math.min(
      SPEECH_TICKET.maxAttempts,
      Math.max(1, Math.round(stats.attempts)),
    );
  }

  /** The provider finish (finalize frame) went out. */
  beginFinish(budgetMs?: number): void {
    if (this.frozen || this.finishStartedAt !== null || this.data.asrFinishResult) return;
    this.metrics.finishAtMs = this.elapsed();
    if (budgetMs !== undefined) this.metrics.finishBudgetMs = clampMs(budgetMs);
    this.finishStartedAt = this.now();
  }

  /** The provider finish attempt ended. */
  endFinish(result: AsrFinishResult): void {
    if (this.frozen || this.finishStartedAt === null) return;
    this.data.asrFinishWaitMs = clampMs(this.now() - this.finishStartedAt);
    this.metrics.finishEndMs = this.elapsed();
    this.data.asrFinishResult = result;
    this.finishStartedAt = null;
  }

  get finishPending(): boolean {
    return this.finishStartedAt !== null;
  }

  /** Automatic file recovery started (wait counts from the first attempt's preparation). */
  beginFile(manual = false, trigger = 'unavailable'): void {
    if (this.frozen || this.filePending) return;
    this.metrics.trigger ??= trigger;
    if (manual) this.metrics.retryCount = Number(this.metrics.retryCount ?? 0) + 1;
    if (this.attempts.length >= 12) this.attempts.splice(1, 1);
    this.attempts.push({ atMs: this.elapsed(), manual });
    this.fileStartedAt = this.now();
    this.phaseAt = this.now();
    this.filePending = true;
    this.fileStep = 'prepare';
  }

  /** Advance the file step, or end the attempt with its result. */
  reportFile(step: FileAsrStep, result?: FileAsrResult): void {
    if (this.frozen || !this.filePending) return;
    if (step !== this.fileStep || result) this.endPhase();
    if (step === 'request') this.metrics.fileProvider = 'elevenlabs';
    this.fileStep = step;
    if (result === undefined) return;
    const a = this.attempts[this.attempts.length - 1];
    a.result = result;
    a.step = step;
    a.durationMs = clampMs(this.now() - (this.fileStartedAt ?? this.now()));
    if (a.manual && result === 'succeeded') this.metrics.retrySuccessCount = 1;
    if (this.data.fileAsrResult) {
      this.filePending = false;
      return;
    }
    this.filePending = false;
    this.data.fileAsrWaitMs = clampMs(this.now() - (this.fileStartedAt ?? this.now()));
    this.data.fileAsrResult = result;
    this.data.fileAsrFailureStep = result === 'succeeded' || result === 'empty' ? null : step;
  }

  /** End a file attempt that is still running as `cancelled` at its current step. */
  cancelFile(): void {
    if (this.filePending) this.reportFile(this.fileStep, 'cancelled');
  }

  get currentFileStep(): FileAsrStep {
    return this.fileStep;
  }

  /** Terminal snapshot for the run-terminal product event; later calls return the same values. */
  freeze(): ClientAsrDiagnostics {
    if (this.frozen) return { ...this.frozen };
    if (this.step !== null && this.data.realtimeAsrResult === null)
      this.reportRealtime(this.step, 'cancelled');
    this.endFinish('cancelled');
    this.cancelFile();
    if (this.stopAt !== null) {
      if (this.attempts.length) this.metrics.attempts = this.attempts;
      this.metrics.terminalMs = this.elapsed();
      if (this.data.realtimeAsrResult === 'incomplete')
        this.metrics.incompleteReason ??= 'coverage';
      this.data.runDiagnostics = { ...this.metrics };
    }
    this.frozen = { ...this.data };
    return { ...this.frozen };
  }
}

/** What the grant (ticket) step ended with, for the diagnostics. */
export type GrantOutcome =
  | { kind: 'ok' }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }
  | { kind: 'network' }
  | { kind: 'http'; status: number; code: string }
  | { kind: 'invalid' };

/**
 * Grant outcome → realtime result (desktop `reportGrantOutcome`): timeout → timeout, cancelled → cancelled,
 * auth / quota / update-client / 403 / 429 → rejected, anything else → error. Null for success.
 */
export function grantFailureResult(outcome: GrantOutcome): RealtimeAsrResult | null {
  switch (outcome.kind) {
    case 'ok':
      return null;
    case 'timeout':
      return 'timeout';
    case 'cancelled':
      return 'cancelled';
    case 'http':
      return outcome.status === 401 ||
        outcome.status === 403 ||
        outcome.status === 429 ||
        ['reauth', 'wait_quota', 'update_client'].includes(
          ticketAction(outcome.status, outcome.code),
        )
        ? 'rejected'
        : 'error';
    default:
      return 'error';
  }
}
