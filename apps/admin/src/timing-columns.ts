import type { AdminTimingSort } from '@pressay/contracts';
import type { MessageKey, useI18n } from './i18n.js';

export type TimingSortDescriptor = {
  column: AdminTimingSort;
  direction: 'ascending' | 'descending';
};

export function defaultTimingSort(column: AdminTimingSort): TimingSortDescriptor {
  return { column, direction: column === 'platform' ? 'ascending' : 'descending' };
}

const labels = {
  startedAt: ['timing.started_at', 'timing.start'],
  platform: ['timing.client_os', 'timing.platform_name'],
  outcome: ['timing.outcome', 'timing.outcome'],
  stopKeyToDeliveryMs: ['timing.sample_duration', 'timing.terminal'],
  stopKeyToStopSentMs: ['timing.stop_key_to_stop_sent', 'timing.stop'],
  networkTransferMs: ['timing.network', 'timing.network_short'],
  fileAsrEnabled: ['timing.file_asr_enabled', 'timing.file'],
  audioDurationMs: ['timing.audio_duration', 'timing.audio_duration'],
  stopSentToFinalReceivedMs: ['timing.client_stop_to_final', 'timing.stop_to_final'],
  finalReceivedToDeliveryMs: ['timing.final_delivery', 'timing.insertion'],
  stopReceivedToFinalSendMs: ['timing.server_stop_to_final', 'timing.server'],
  tailMs: ['timing.llm_race_latency', 'timing.race'],
  settlementMs: ['timing.settlement_latency', 'timing.settlement'],
} satisfies Partial<Record<AdminTimingSort | 'outcome', [MessageKey, MessageKey]>>;
export type TimingColumn = keyof typeof labels;
export const TIMING_COLUMNS = Object.keys(labels) as TimingColumn[];
export const TIMING_SORTS = TIMING_COLUMNS.filter((id) => id !== 'outcome');
export const DEFAULT_TIMING_COLUMNS: TimingColumn[] = [
  'startedAt',
  'platform',
  'outcome',
  'stopKeyToDeliveryMs',
  'stopKeyToStopSentMs',
  'networkTransferMs',
  'fileAsrEnabled',
];

export function timingColumnLabel(
  column: TimingColumn,
  t: ReturnType<typeof useI18n>['t'],
  compact = false,
): string {
  return t(labels[column][compact ? 1 : 0]);
}
