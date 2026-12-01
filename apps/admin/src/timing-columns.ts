import { ADMIN_TIMING_SORT_SCHEMA, type AdminTimingSort } from '@pressay/contracts';
import type { MessageKey, useI18n } from './i18n.js';

export type TimingSortDescriptor = {
  column: AdminTimingSort;
  direction: 'ascending' | 'descending';
};

export const TIMING_COLUMNS = ADMIN_TIMING_SORT_SCHEMA.options.filter(
  (id) =>
    id !== 'stopKeyToAsrFinishedMs' &&
    id !== 'tailFullInputChars' &&
    id !== 'tailFullOutputChars' &&
    id !== 'platform',
);
const labels: Record<AdminTimingSort, { message: MessageKey } | { text: string }> = {
  audioDurationMs: { message: 'timing.audio_duration' },
  startedAt: { message: 'timing.started_at' },
  stopKeyToDeliveryMs: { message: 'timing.sample_duration' },
  fileAsrEnabled: { message: 'timing.file_asr_enabled' },
  stopKeyToStopSentMs: { message: 'timing.stop_key_to_stop_sent' },
  stopKeyToAsrFinishedMs: { text: 'stop_key_to_asr_finished_ms' },
  stopSentToFinalReceivedMs: { message: 'timing.client_stop_to_final' },
  finalReceivedToDeliveryMs: { message: 'timing.final_delivery' },
  networkTransferMs: { message: 'timing.network' },
  stopReceivedToFinalSendMs: { message: 'timing.server_stop_to_final' },
  tailMs: { message: 'timing.llm_race_latency' },
  settlementMs: { message: 'timing.settlement_latency' },
  tailFullInputChars: { text: 'tail_full_input_chars' },
  tailFullOutputChars: { text: 'tail_full_output_chars' },
  platform: { message: 'timing.client_os' },
};
export function timingColumnLabel(
  column: AdminTimingSort,
  t: ReturnType<typeof useI18n>['t'],
): string {
  const label = labels[column];
  return 'message' in label ? t(label.message) : label.text;
}
