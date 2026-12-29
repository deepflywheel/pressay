import { SpeechError } from '@deepflywheel/speech/client';
import {
  CLIENT_ASR_DIAGNOSTICS_SCHEMA,
  SPEECH_TICKET,
  type ClientAsrDiagnostics,
} from '@pressay/contracts';

import { ApiError, FileRequestError, NoResponseError } from './api-error';

export type RealtimeAsrStep = NonNullable<ClientAsrDiagnostics['realtimeAsrFailureStep']>;
export type RealtimeAsrResult = NonNullable<ClientAsrDiagnostics['realtimeAsrResult']>;
export type AsrFinishResult = NonNullable<ClientAsrDiagnostics['asrFinishResult']>;
export type FileAsrStep = NonNullable<ClientAsrDiagnostics['fileAsrFailureStep']>;
export type FileAsrResult = NonNullable<ClientAsrDiagnostics['fileAsrResult']>;

const MAX_WAIT_MS = 2147483647;

function elapsedSince(startedAt: number): number {
  return Math.min(MAX_WAIT_MS, Math.max(0, Math.round(performance.now() - startedAt)));
}

/**
 * Outcome of a realtime ticket request that did not produce a ticket (same mapping as desktop): no answer within the
 * budget is `timeout`, a server judgement on the account or client (reauth, quota, update, 403, 429) is `rejected`,
 * anything else is `error`.
 */
export function realtimeGrantFailureResult(error: unknown): RealtimeAsrResult {
  if (error instanceof NoResponseError) return error.timedOut ? 'timeout' : 'error';
  if (
    error instanceof ApiError &&
    (['reauth', 'wait_quota', 'update_client'].includes(error.action) ||
      error.status === 403 ||
      error.status === 429)
  )
    return 'rejected';
  return 'error';
}

const SPEECH_CONNECT_RESULTS: Partial<Record<SpeechError['code'], RealtimeAsrResult>> = {
  connect_timeout: 'timeout',
  invalid_grant: 'rejected',
  unauthorized: 'rejected',
};

/** Outcome of a provider / text channel connection that failed before it became ready. */
export function realtimeConnectFailureResult(error: unknown): RealtimeAsrResult {
  if (error instanceof SpeechError) return SPEECH_CONNECT_RESULTS[error.code] ?? 'error';
  return realtimeGrantFailureResult(error);
}

/** Outcome of the automatic file recovery when it did not produce a transcript. */
export function fileAsrFailureResult(
  error: unknown,
  step: FileAsrStep,
  recordedSamples: number,
): FileAsrResult {
  if (error instanceof NoResponseError) return error.timedOut ? 'timeout' : 'unavailable';
  if (step === 'request' && error instanceof FileRequestError) return error.result;
  if (error instanceof ApiError)
    return error.action === 'wait_quota' || error.status === 403 || error.status === 429
      ? 'rejected'
      : 'unavailable';
  if (
    step === 'prepare' &&
    error instanceof Error &&
    error.message === 'mobile.recording.unavailable'
  )
    return recordedSamples > 0 ? 'recording_invalid' : 'recording_empty';
  return 'error';
}

/**
 * Per-run realtime / file ASR diagnostics for the run envelope of product events (`CLIENT_ASR_DIAGNOSTIC_FIELDS`).
 * Same semantics as the desktop accumulator:
 * - the realtime branch walks prepare → grant → connect → stream → finish; the first final result wins;
 * - `freeze()` at run settle turns a step still pending into `cancelled` (and a pending finish / file attempt too);
 * - a file win while the realtime ticket is still pending is a `timeout` at `grant`, not `superseded`, so a slow or
 *   stuck grant stays visible; `superseded` is only for a realtime branch that was already underway.
 */
import { RunMetrics } from '@pressay/contracts';
export class VoiceAsrDiagnostics {
  readonly metrics = new RunMetrics();
  private diagnostics: ClientAsrDiagnostics = {
    realtimeAsrResult: 'not_attempted',
    realtimeAsrFailureStep: null,
  };
  private step: RealtimeAsrStep | null = null;
  private frozenSnapshot: ClientAsrDiagnostics | null = null;
  private finishStartedAt: number | null = null;
  private fileStartedAt: number | null = null;
  private filePending = false;
  private currentFileStep: FileAsrStep = 'prepare';

  get frozen(): boolean {
    return this.frozenSnapshot !== null;
  }

  /** The realtime step currently pending (or the step where it ended). */
  get realtimeStep(): RealtimeAsrStep | null {
    return this.step;
  }

  /** The realtime branch has neither a final result nor a confirmed absence yet. */
  get realtimePending(): boolean {
    return this.step !== null && this.diagnostics.realtimeAsrResult == null;
  }

  get fileStep(): FileAsrStep {
    return this.currentFileStep;
  }

  /** Advance the realtime branch to `step` (pending) or record its final result there. First final result wins. */
  reportRealtime(step: RealtimeAsrStep | null, result?: RealtimeAsrResult): void {
    if (
      this.frozen ||
      (this.diagnostics.realtimeAsrResult && this.diagnostics.realtimeAsrResult !== 'not_attempted')
    )
      return;
    this.step = step ?? this.step;
    this.diagnostics.realtimeAsrResult = result ?? null;
    this.diagnostics.realtimeAsrFailureStep =
      result === undefined ||
      result === 'succeeded' ||
      result === 'empty' ||
      result === 'not_attempted'
        ? null
        : (this.step ?? null);
  }

  /** The realtime branch ended in an error at the step it had reached. Nothing if it never started. */
  failRealtime(result: RealtimeAsrResult = 'error'): void {
    if (this.step) this.reportRealtime(this.step, result);
  }

  /**
   * The file path took over. A realtime ticket still pending is recorded as a grant `timeout` so a slow grant is
   * visible; a realtime branch already connecting / streaming / finishing is `superseded`.
   */
  supersedeRealtime(): void {
    if (!this.realtimePending) return;
    this.reportRealtime(this.step, this.step === 'grant' ? 'timeout' : 'superseded');
  }

  /** The run's own ticket request settled: keep the first one only (a reconnect ticket is not the grant wait). */
  reportGrantWait(stats: { attempts: number; elapsedMs: number } | undefined): void {
    if (!stats || this.frozen || this.diagnostics.realtimeGrantWaitMs != null) return;
    const parsed = CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse({
      realtimeGrantWaitMs: Math.min(2147483647, Math.max(0, Math.round(stats.elapsedMs))),
      realtimeGrantAttempts: Math.min(
        SPEECH_TICKET.maxAttempts,
        Math.max(1, Math.round(stats.attempts)),
      ),
    });
    if (parsed.success) Object.assign(this.diagnostics, parsed.data);
  }

  beginFinish(): void {
    if (!this.frozen) this.finishStartedAt = performance.now();
  }

  /** The finish request issued by `beginFinish` ended; later reports for the same attempt are ignored. */
  reportFinish(result: AsrFinishResult): void {
    if (this.frozen || this.finishStartedAt === null) return;
    const parsed = CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse({
      asrFinishWaitMs: elapsedSince(this.finishStartedAt),
      asrFinishResult: result,
    });
    this.finishStartedAt = null;
    if (parsed.success) Object.assign(this.diagnostics, parsed.data);
  }

  beginFile(): void {
    if (this.frozen || this.fileStartedAt !== null) return;
    this.fileStartedAt = performance.now();
    this.filePending = true;
    this.currentFileStep = 'prepare';
  }

  /** Advance the file recovery to `step`, or record its final result there. The first final result wins. */
  reportFile(step: FileAsrStep, result?: FileAsrResult): void {
    if (!this.frozen) this.metrics.report(step, result);
    if (this.frozen || !this.filePending || this.fileStartedAt === null) return;
    this.currentFileStep = step;
    if (result === undefined) return;
    this.filePending = false;
    this.diagnostics.fileAsrWaitMs = elapsedSince(this.fileStartedAt);
    this.diagnostics.fileAsrResult = result;
    this.diagnostics.fileAsrFailureStep =
      result === 'succeeded' || result === 'empty' ? null : step;
  }

  /** The file recovery still pending was withdrawn (realtime won): `cancelled` at the step it had reached. */
  cancelFile(): void {
    if (this.filePending) this.reportFile(this.currentFileStep, 'cancelled');
  }

  /** Close the run: anything still pending ends as `cancelled`. Idempotent; returns the validated snapshot. */
  freeze(): ClientAsrDiagnostics | null {
    if (this.frozenSnapshot) return this.frozenSnapshot;
    if (this.realtimePending) this.reportRealtime(this.step, 'cancelled');
    if (this.finishStartedAt !== null) this.reportFinish('cancelled');
    this.cancelFile();
    const last = this.metrics.data.attempts?.at(-1);
    if (last && !last.result) this.metrics.report(last.step ?? 'prepare', 'cancelled');
    if (Object.keys(this.metrics.data).length > 1)
      this.diagnostics.runDiagnostics = this.metrics.snapshot();
    const parsed = CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse(this.diagnostics);
    this.frozenSnapshot = parsed.success ? parsed.data : {};
    return parsed.success ? parsed.data : null;
  }

  /** The frozen snapshot, validated against the contract; null before the run settled or if it failed validation. */
  snapshot(): ClientAsrDiagnostics | null {
    return this.frozenSnapshot && Object.keys(this.frozenSnapshot).length > 0
      ? { ...this.frozenSnapshot }
      : null;
  }
}
