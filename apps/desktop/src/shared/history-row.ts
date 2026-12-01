import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';

/**
 * The text displayed after merging a historical line with its recording.
 *
 * Full text delivery is prioritized; retained text that does not meet `closed` criteria and has not been completed by ASR (or unknown in old records) will be replaced by file recovery results.
 * The rule for historical pages and feedback attached is the same: whatever users see in the row is also included in the feedback.
 */
export function historyRowText(
  entry: HistoryEntry,
  recording: RecordingManifest | null | undefined,
): string {
  const replaceable = entry.status === 'closed' && entry.asrComplete !== true;
  const recovered = recording?.recoveredText?.trim() ? recording.recoveredText : undefined;
  if (replaceable && recovered !== undefined) return recovered;
  return entry.text.trim() ? entry.text : (recovered ?? '');
}
