import { performance } from 'node:perf_hooks';

import {
  CLIENT_ASR_DIAGNOSTICS_SCHEMA,
  SPEECH_TICKET,
  type ClientAsrDiagnostics,
} from '@pressay/contracts';

import type { VoiceRuntimeDiagnostic } from '../../shared/ipc-contract.js';

type FileAsrStep = NonNullable<ClientAsrDiagnostics['fileAsrFailureStep']>;
type FileAsrResult = NonNullable<ClientAsrDiagnostics['fileAsrResult']>;
type AsrFinishAttempt = Extract<VoiceRuntimeDiagnostic, { event: 'asr_finish_attempt' }>;

import { RunMetrics } from '@pressay/contracts';
export class VoiceAsrDiagnostics {
  readonly metrics = new RunMetrics();
  private fileAsrRunId: string | null = null;
  private asrDiagnostics: ClientAsrDiagnostics = {
    realtimeAsrResult: 'not_attempted',
    realtimeAsrFailureStep: null,
  };
  private realtimeAsrStep: ClientAsrDiagnostics['realtimeAsrFailureStep'] = null;
  private diagnosticsFrozen = false;
  private asrFinishStartedAt: number | null = null;
  private fileAsrStartedAt: number | null = null;
  private fileAsrPending = false;
  private fileAsrStep: NonNullable<ClientAsrDiagnostics['fileAsrFailureStep']> = 'prepare';

  get frozen(): boolean {
    return this.diagnosticsFrozen;
  }

  usedFileAsr(runId: string): boolean {
    return this.fileAsrRunId === runId;
  }

  beginFile(runId: string | null): void {
    this.fileAsrRunId = runId;
    if (this.asrDiagnostics.fileAsrResult) return;
    this.fileAsrStartedAt ??= performance.now();
    this.fileAsrPending = true;
  }

  cancelFile(report: (step: FileAsrStep, result: FileAsrResult) => void): void {
    if (this.fileAsrPending) report(this.fileAsrStep, 'cancelled');
  }

  reportFile(step: FileAsrStep, result?: FileAsrResult): void {
    this.metrics.report(step, result);
    if (this.asrDiagnostics.fileAsrResult) return;
    this.fileAsrStep = step;
    if (result === undefined) return;
    this.fileAsrPending = false;
    this.asrDiagnostics.fileAsrWaitMs = Math.min(
      2147483647,
      Math.max(0, Math.round(performance.now() - this.fileAsrStartedAt!)),
    );
    this.asrDiagnostics.fileAsrResult = result;
    this.asrDiagnostics.fileAsrFailureStep =
      result === 'succeeded' || result === 'empty' ? null : step;
  }

  /** The run's own ticket request settled: keep the first one only (a later reconnect ticket is not the grant wait). */
  reportGrantWait({ attempts, elapsedMs }: { attempts: number; elapsedMs: number }): void {
    if (this.diagnosticsFrozen || this.asrDiagnostics.realtimeGrantWaitMs != null) return;
    this.asrDiagnostics.realtimeGrantWaitMs = Math.min(
      2147483647,
      Math.max(0, Math.round(elapsedMs)),
    );
    this.asrDiagnostics.realtimeGrantAttempts = Math.min(
      SPEECH_TICKET.maxAttempts,
      Math.max(1, Math.round(attempts)),
    );
  }

  failRealtime(): void {
    this.reportRealtime(this.realtimeAsrStep, 'error');
  }

  beginFinish(budget?: number): void {
    this.metrics.finish(budget);
    this.asrFinishStartedAt = performance.now();
  }

  reportFinish({ waitMs, result }: AsrFinishAttempt): void {
    const parsed = CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse({
      asrFinishWaitMs: waitMs,
      asrFinishResult: result,
    });
    if (parsed.success && this.asrFinishStartedAt !== null) {
      this.metrics.data.finishEndMs = this.metrics.elapsed();
      Object.assign(this.asrDiagnostics, parsed.data);
      this.asrFinishStartedAt = null;
    }
  }

  reportRealtime(
    step: ClientAsrDiagnostics['realtimeAsrFailureStep'],
    result?: NonNullable<ClientAsrDiagnostics['realtimeAsrResult']>,
  ): void {
    if (
      this.diagnosticsFrozen ||
      (this.asrDiagnostics.realtimeAsrResult &&
        this.asrDiagnostics.realtimeAsrResult !== 'not_attempted')
    )
      return;
    this.realtimeAsrStep = step ?? this.realtimeAsrStep;
    // The file path taking over while the ticket is still outstanding means the grant never arrived in time:
    // record that as a grant timeout, not as `superseded`, or a stuck ticket request hides behind the file win.
    const recorded =
      result === 'superseded' && this.realtimeAsrStep === 'grant' ? 'timeout' : result;
    this.asrDiagnostics.realtimeAsrResult = recorded ?? null;
    this.asrDiagnostics.realtimeAsrFailureStep =
      recorded === 'succeeded' ||
      recorded === 'empty' ||
      recorded === 'not_attempted' ||
      recorded === undefined
        ? null
        : (this.realtimeAsrStep ?? null);
  }

  snapshot() {
    return { ...this.asrDiagnostics, runDiagnostics: this.metrics.snapshot() };
  }

  freeze(): ClientAsrDiagnostics {
    if (this.realtimeAsrStep && this.asrDiagnostics.realtimeAsrResult == null) {
      this.reportRealtime(this.realtimeAsrStep, 'cancelled');
    }
    const now = performance.now();
    if (this.asrFinishStartedAt !== null) {
      this.asrDiagnostics.asrFinishWaitMs = Math.min(
        2147483647,
        Math.max(0, Math.round(now - this.asrFinishStartedAt)),
      );
      this.asrDiagnostics.asrFinishResult = 'cancelled';
      this.asrFinishStartedAt = null;
    }
    if (this.fileAsrPending && this.fileAsrStartedAt !== null) {
      this.asrDiagnostics.fileAsrWaitMs = Math.min(
        2147483647,
        Math.max(0, Math.round(now - this.fileAsrStartedAt)),
      );
      this.asrDiagnostics.fileAsrResult = 'cancelled';
      this.asrDiagnostics.fileAsrFailureStep = this.fileAsrStep;
      this.fileAsrPending = false;
    }
    const last = this.metrics.data.attempts?.at(-1);
    if (last && !last.result) this.metrics.report(last.step ?? 'prepare', 'cancelled');
    this.diagnosticsFrozen = true;
    return { ...this.asrDiagnostics };
  }
}
