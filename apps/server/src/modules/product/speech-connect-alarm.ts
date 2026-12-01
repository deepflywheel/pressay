import type { ClientEventFailureReason } from '@pressay/contracts';

import { createAlarmAccountDedupe } from '../../platform/alarm-account-dedupe.js';
import { recordAlarmMetric, type AlarmMetricDimensions } from '../../platform/alarm-metrics.js';

/**
 * Real-time connection failure reported by the client is counted as an alarm.
 *
 * The same account is counted only once within 5 minutes; if the device is offline, it is due to the user's own network issue, not a provider failure, and is not counted.
 */
const KNOWN_PROVIDERS = new Set(['soniox', 'bailian']);
const dedupe = createAlarmAccountDedupe(5 * 60_000);

export function countSpeechConnectFailure(
  userId: string,
  speechProvider: string,
  reason: ClientEventFailureReason,
  now: number = Date.now(),
): void {
  if (reason === 'network_unavailable') return;
  if (!dedupe.first(userId, now)) return;
  const provider = (
    KNOWN_PROVIDERS.has(speechProvider) ? speechProvider : 'other'
  ) as AlarmMetricDimensions<'SpeechConnectFailed'>['Provider'];
  recordAlarmMetric('SpeechConnectFailed', { Provider: provider });
}

/** For testing only: Clear the deduplication window. */
export function resetSpeechConnectAlarmForTesting(): void {
  dedupe.reset();
}
