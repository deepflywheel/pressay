import {
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
  type RunPhase,
} from '@pressay/contracts';

/**
 * A prompt is displayed only when the recording duration approaches the limit; the previously recorded duration is only for diagnostic purposes.
 *
 * Countdown from the last minute, entering the strong reminder interval for shared constant definitions, with visual intensity only changed.
 * `remainingSeconds` Round up to the nearest integer to avoid displaying the next second in advance; reset to normal when the transaction is completed, without flashing on the interface.
 */
export type RunDurationNotice =
  | { readonly kind: 'warning'; readonly remainingSeconds: number }
  | { readonly kind: 'urgent'; readonly remainingSeconds: number };

export function runDurationNotice(elapsedMs: number): RunDurationNotice | null {
  const elapsed = Math.max(0, Math.min(elapsedMs, SPEECH_FLOW_MAX_RUN_MS));
  if (elapsed < SPEECH_FLOW_WARNING_AT_MS || elapsed >= SPEECH_FLOW_MAX_RUN_MS) return null;

  const remainingMs = SPEECH_FLOW_MAX_RUN_MS - elapsed;
  if (remainingMs > SPEECH_FLOW_URGENT_COUNTDOWN_MS) {
    return { kind: 'warning', remainingSeconds: Math.ceil(remainingMs / 1_000) };
  }
  return {
    kind: 'urgent',
    remainingSeconds: Math.max(1, Math.ceil(remainingMs / 1_000)),
  };
}

/** "Sustained" is the only phase of sampling; "runId" remains unchanged within a "run", allowing the timing hook to use the same zero point. */
export function recordingRunId(
  phase: RunPhase | undefined,
  runId: string | null | undefined,
): string | null {
  return phase === 'sustained' ? (runId ?? null) : null;
}

/** Compact duration in the desktop fixed waveform slot; the full meaning is provided by the localized accessible labels. */
export function durationClock(notice: RunDurationNotice): string {
  const seconds = notice.remainingSeconds;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return clock;
}
