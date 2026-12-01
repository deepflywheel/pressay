import { SPEECH_FALLBACK, SPEECH_FLOW_MAX_RUN_MS } from './run-phase.generated.js';

/** Unconfirmed actual audio duration; deducts protocol silence, does not round sample duration or number of blocks. */
export function speechPendingAudioMs(input: {
  submittedSamples: number;
  processedAudioMs: number;
  leadingSilenceSamples: number;
  sampleRateHz: number;
}): number {
  const { submittedSamples, processedAudioMs, leadingSilenceSamples, sampleRateHz } = input;
  const submittedAudioMs = (submittedSamples * 1_000) / sampleRateHz;
  const leadingSilenceMs = (leadingSilenceSamples * 1_000) / sampleRateHz;
  const confirmedAudioMs = Math.max(
    0,
    Math.min(submittedAudioMs, processedAudioMs - leadingSilenceMs),
  );
  return submittedAudioMs - confirmedAudioMs;
}

export function speechFallbackDelayMs(durationMs: number): number {
  return (
    SPEECH_FALLBACK.baseDelayMs +
    Math.ceil(Math.max(0, durationMs) / SPEECH_FALLBACK.durationStepMs) *
      SPEECH_FALLBACK.delayStepMs
  );
}

export function speechRealtimeDeadlineMs(durationMs: number): number {
  return (
    speechFallbackDelayMs(durationMs) +
    SPEECH_FALLBACK.fileGrantTimeoutMs +
    SPEECH_FALLBACK.fileRequestTimeoutMs
  );
}

export const SPEECH_FALLBACK_MAX_REALTIME_WAIT_MS =
  speechRealtimeDeadlineMs(SPEECH_FLOW_MAX_RUN_MS);
export const SPEECH_FLOW_FINALIZATION_GRACE_MS =
  Math.ceil(Math.max(30_000, SPEECH_FALLBACK_MAX_REALTIME_WAIT_MS + 2_000) / 1_000) * 1_000;
