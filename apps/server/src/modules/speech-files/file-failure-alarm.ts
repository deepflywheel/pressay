import { createAlarmAccountDedupe } from '../../platform/alarm-account-dedupe.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';

/**
 * The client failed to convert the transferred file as reported by Complete, which is recorded as an alarm.
 *
 * Audio is directly transmitted from the client to the provider. When the issuance is successful but the transcription is rejected, the Server can only be informed of this through this report. The same account is counted only once within 15 minutes.
 */
const dedupe = createAlarmAccountDedupe(15 * 60_000);

export function countSpeechFileFailure(userId: string, now: number = Date.now()): void {
  if (!dedupe.first(userId, now)) return;
  recordAlarmMetric('SpeechFileFailed', { Provider: 'elevenlabs' });
}

/** For testing only: Clear the deduplication window. */
export function resetSpeechFileFailureAlarmForTesting(): void {
  dedupe.reset();
}
