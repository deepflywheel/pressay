import type { HistoryRetention } from '@pressay/contracts';
import {
  historyRetentionCutoff,
  type HistoryEntry,
  type RecordingManifest,
} from '@pressay/local-storage';

export interface RecordingHistoryEntry extends HistoryEntry {
  recording?: RecordingManifest;
}

/**
 * Drop recordings the retention shown on screen has expired, by the same rule the native `list()` deletes them
 * ("don't save" hides all). A new retention reaches account.json through the write queue, so a list read before
 * that write lands still keeps recordings under the old retention. Without this filter they stay on screen as
 * "transcription not finished" rows until the next reread (QA F-8).
 */
export function keptRecordings(
  recordings: RecordingManifest[],
  retention: HistoryRetention,
  nowMs: number,
): RecordingManifest[] {
  if (retention === 'none') return recordings.length ? [] : recordings;
  const cutoff = historyRetentionCutoff(retention, nowMs);
  if (cutoff === null) return recordings;
  const kept = recordings.filter((row) => !(Date.parse(row.createdAt) < cutoff));
  return kept.length === recordings.length ? recordings : kept;
}

/** One logical utterance appears once, whether it has only audio or already has delivered text. */
export function mergeRecordingHistory(
  history: HistoryEntry[],
  recordings: RecordingManifest[],
): RecordingHistoryEntry[] {
  const byId = new Map(recordings.map((row) => [row.id, row]));
  const entries: RecordingHistoryEntry[] = history.map((entry) => {
    const recordingId = entry.recordingId ?? (byId.has(entry.id) ? entry.id : undefined);
    const recording = recordingId ? byId.get(recordingId) : undefined;
    const recoveredText = recording?.recoveredText;
    return {
      ...entry,
      ...(recordingId ? { recordingId, recording } : {}),
      // Manual recovery / Retry to identify the entire text itself, which is the original ASR text: When taking it, the spoken original is also taken (sent only with feedback).
      ...(recoveredText && !entry.text
        ? { text: recoveredText, transcript: entry.transcript ?? recoveredText }
        : {}),
      asrComplete: entry.asrComplete ?? Boolean(entry.text || recoveredText || recording?.noSpeech),
    };
  });
  const attached = new Set(
    entries.flatMap((entry) => (entry.recordingId ? [entry.recordingId] : [])),
  );
  for (const recording of recordings) {
    if (
      attached.has(recording.id) ||
      recording.state === 'capturing' ||
      recording.sampleCount === 0
    )
      continue;
    entries.push({
      id: recording.id,
      recordingId: recording.id,
      recording,
      text: recording.recoveredText ?? '',
      ...(recording.recoveredText ? { transcript: recording.recoveredText } : {}),
      mode: recording.mode,
      status: 'closed',
      asrComplete: recording.state === 'recovered',
      appName: null,
      detectedLanguage: null,
      durationMs: Math.ceil(recording.sampleCount / 16),
      wordCount: 0,
      createdAt: recording.createdAt,
    });
  }
  return entries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
