import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';

import { historyRowText } from '../../../../shared/history-row.js';

export interface HistoryRecord {
  readonly id: string;
  readonly createdAt: string;
  readonly mode: HistoryEntry['inputMode'];
  readonly text: string;
  readonly asrIncomplete: boolean;
  readonly history?: HistoryEntry;
  readonly recording?: RecordingManifest;
}

export function recordingStatus(recording: RecordingManifest) {
  if (recording.noSpeech) return 'no_speech';
  if (recording.cancelled) return 'cancelled';
  return 'unfinished';
}

/** Full text delivery is preferred; retained text that has not been completed by ASR will be replaced by file recovery results. */
export function mergeHistoryRecords(
  history: readonly HistoryEntry[],
  recordings: readonly RecordingManifest[],
): HistoryRecord[] {
  const remaining = new Map(recordings.map((recording) => [recording.id, recording]));
  const rows: HistoryRecord[] = history.map((entry) => {
    const id = entry.recordingId ?? entry.id;
    const recording = remaining.get(id);
    remaining.delete(id);
    const replaceable = entry.status === 'closed' && entry.asrComplete !== true;
    const recovered = recording?.recoveredText?.trim() ? recording.recoveredText : undefined;
    return {
      id: entry.id,
      createdAt: entry.createdAt,
      mode: entry.inputMode ?? recording?.inputMode ?? entry.mode,
      text: historyRowText(entry, recording),
      asrIncomplete:
        replaceable && Boolean(recording && !recording.noSpeech && recovered === undefined),
      history: entry,
      recording,
    };
  });
  for (const recording of remaining.values()) {
    rows.push({
      id: `recording:${recording.id}`,
      createdAt: recording.createdAt,
      mode: recording.inputMode ?? recording.mode,
      text: recording.recoveredText ?? '',
      asrIncomplete: false,
      recording,
    });
  }
  return rows.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}
