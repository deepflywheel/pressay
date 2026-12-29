import type { ClientEventFailureReason, SpeechAttemptTiming } from '@pressay/contracts';

import { createAlarmAccountDedupe } from '../../platform/alarm-account-dedupe.js';
import { recordAlarmMetric, type AlarmMetricDimensions } from '../../platform/alarm-metrics.js';

/**
 * The client-reported oral feedback ultimately failed, resulting in an alert.
 *
 * The server cannot detect failures between the client and the provider: real-time identification of disconnections, file transcription fallback failures, all only appear in this final state.
 * The same account is counted only once within 10 minutes; only reasons on the service side are counted. Reasons related to devices, permissions, quotas, and delivery are not considered as provider or server failures.
 */
const SERVICE_REASONS: ReadonlySet<ClientEventFailureReason> = new Set([
  'service_unavailable',
  'authentication_failed',
  'timeout',
  'refinement_failed',
  'command_failed',
  'unknown',
]);
const FILE_ASR_FAILED = new Set(['rejected', 'unavailable', 'error', 'timeout']);
const REALTIME_ASR_FAILED = new Set(['closed', 'timeout', 'error']);
const dedupe = createAlarmAccountDedupe(10 * 60_000);

export interface RunFailureSignal {
  readonly reason: ClientEventFailureReason;
  readonly fileAsrResult?: string | null | undefined;
  readonly asrFinishResult?: string | null | undefined;
}

export function runFailureStage(
  signal: RunFailureSignal,
): AlarmMetricDimensions<'RunFailed'>['Stage'] {
  if (signal.fileAsrResult && FILE_ASR_FAILED.has(signal.fileAsrResult)) return 'file_asr';
  if (signal.asrFinishResult && REALTIME_ASR_FAILED.has(signal.asrFinishResult))
    return 'realtime_asr';
  return 'other';
}

export function countRunFailure(
  userId: string,
  signal: RunFailureSignal,
  now: number = Date.now(),
): void {
  if (!SERVICE_REASONS.has(signal.reason)) return;
  if (!dedupe.first(userId, now)) return;
  recordAlarmMetric('RunFailed', { Stage: runFailureStage(signal) });
}

// Count terminal events once on insert, including recovery after real failures.
// A rejected grant alone cannot distinguish quota from other rejections.
const DELIVERED = /^run_(?:non_)?editable_(?:inserted|clipboard|history)$/u;

export interface RunTerminalSignal {
  readonly name: string;
  readonly fileAsrEnabled?: boolean | undefined;
  readonly fileAsrResult?: string | null | undefined;
  readonly realtimeAsrResult?: string | null | undefined;
  readonly realtimeAsrFailureStep?: string | null | undefined;
  readonly runDiagnostics?: { trigger?: string | undefined } | undefined;
  readonly speechTrace?: readonly SpeechAttemptTiming[] | null | undefined;
  readonly asrFinishResult?: string | null | undefined;
}

export function countRealtimeAsrFailure(signal: RunTerminalSignal): void {
  const finishFailed = REALTIME_ASR_FAILED.has(signal.asrFinishResult ?? '');
  if (!signal.fileAsrEnabled && !finishFailed) return;
  const delivered = DELIVERED.test(signal.name);
  if (
    !finishFailed &&
    delivered &&
    (signal.realtimeAsrResult === 'succeeded' ||
      (signal.realtimeAsrResult === 'superseded' && signal.fileAsrResult === 'succeeded')) &&
    (signal.runDiagnostics?.trigger === 'race' ||
      signal.speechTrace?.some(
        (attempt) => attempt.kind === 'file_prepare' && attempt.trigger === 'race',
      ))
  )
    return;
  if (
    !finishFailed &&
    delivered &&
    signal.fileAsrResult === 'succeeded' &&
    signal.realtimeAsrResult === 'rejected' &&
    signal.realtimeAsrFailureStep === 'grant' &&
    signal.speechTrace?.some(
      (attempt) => attempt.kind === 'file_prepare' && attempt.trigger === 'quota',
    )
  )
    return;
  const outcome = delivered ? 'recovered' : signal.name === 'run_failed' ? 'failed' : 'other';
  recordAlarmMetric('RealtimeAsrFailed', { Outcome: outcome });
}

/** For testing only: Clear the deduplication window. */
export function resetRunFailureAlarmForTesting(): void {
  dedupe.reset();
}
