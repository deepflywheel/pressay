import { randomUUID } from 'node:crypto';

import type { DevlogTraceContext } from '@deepflywheel/devlog';
import type { HistoryEntry, OwnerGuard } from '@pressay/local-storage';
import { countWords } from '@pressay/word-count';

import { logger } from '../diagnostics/logger.js';
import { dictionaryStore } from '../dictionary/dictionary-store.js';
import { historyStore } from '../storage/history-store.js';
import type { RunOutcome } from '../voice/voice-delivery.js';

interface VoiceHistoryContext {
  readonly diagnostics?: unknown;
  readonly appName: string | null;
  readonly asrComplete: boolean;
  readonly ownerGuard: OwnerGuard | null;
  readonly traceContext: DevlogTraceContext | null;
}

/** Save voice results and local command details; return the historical ID for deletion operation in the receipt. */
export function recordVoiceHistory(
  outcome: RunOutcome,
  status: HistoryEntry['status'],
  { appName, asrComplete, ownerGuard, traceContext, diagnostics }: VoiceHistoryContext,
): string | null {
  const entry: HistoryEntry = {
    // The authoritative ID of the historical entry is the run identity issued by the server; there is no state-fallback local key.
    id: outcome.serverRunId ?? outcome.runId ?? randomUUID(),
    ...(outcome.runId ? { recordingId: outcome.runId } : {}),
    status,
    ...(diagnostics ? { diagnostics } : {}),
    ...(status === 'closed' ? { asrComplete } : {}),
    text: outcome.text,
    // The oral original should be written only when there is content; if it cannot be obtained, this field will be left empty.
    ...(outcome.transcript?.trim() ? { transcript: outcome.transcript } : {}),
    // Oral context is only available in the form of spoken words and written translations; this field does not exist if not obtained.
    ...(outcome.selection === undefined &&
    outcome.inputMode !== 'command' &&
    outcome.context !== undefined
      ? { context: outcome.context }
      : {}),
    mode: outcome.selection === undefined ? 'dictation' : 'command',
    ...(outcome.inputMode ? { inputMode: outcome.inputMode } : {}),
    ...(outcome.delivery ? { delivery: outcome.delivery } : {}),
    ...(outcome.selection !== undefined && outcome.instruction !== undefined
      ? { command: { original: outcome.selection, instruction: outcome.instruction } }
      : {}),
    appName,
    detectedLanguage: outcome.detectedLanguage,
    durationMs: outcome.durationMs,
    // The fact that the owner is on the server side; when the local fallback path does not have it, it is recalculated according to the same rules.
    wordCount: outcome.wordCount ?? countWords(outcome.text),
    createdAt: new Date().toISOString(),
  };
  // Recheck after landing: Once the session is saved, if the owner level changes—log out, switch accounts, etc.
  // Same account relogin - this exit no longer belongs to any existing directory, neither history nor dictionary.
  // If guard is null, no release is allowed (fail-closed): All exit paths must first pass through arm or bindSessionTarget.
  // Capture the guard. The only path that hasn't a guard up to this point is the defect path that bypasses the temporary storage point. Defaulting to allow access means there is no protection.
  const ownerStillValid = ownerGuard !== null && ownerGuard.valid();
  // Every exit of the declining history is recorded and attached to this run: when only history remains, it becomes the last evidence.
  const skipped = (
    reason: 'owner-changed' | 'store-rejected' | 'write-failed',
    error?: unknown,
  ): null => {
    logger.event('warn', {
      eventName: 'voice.history.skipped',
      ...(outcome.runId ? { operationId: outcome.runId } : {}),
      traceContext,
      decisionReason: reason,
      ...(error === undefined ? {} : { error }),
      attrs: { 'history.status': status, 'history.skip_reason': reason },
    });
    return null;
  };
  if (!ownerStillValid) return skipped('owner-changed');
  let appended: 'inserted' | 'duplicate' | 'not-kept' | 'failed';
  try {
    appended = historyStore.appendEntry(entry);
  } catch (error) {
    appended = 'failed';
    skipped('write-failed', error);
  }
  // Usage follows delivery, not history: a retention period of `none` or a failed history write still counts.
  // A duplicate history ID means this delivery was replayed, so it is not counted again.
  if ((status === 'inserted' || status === 'copied') && appended !== 'duplicate') {
    noteDeliveredUsage(entry.id, outcome.text);
  }
  if (appended === 'failed') return null;
  if (appended !== 'inserted') return skipped('store-rejected');
  return entry.id;
}

/** Only delivered exits mean "this word was really used"; abandoned text is not ranked. */
function noteDeliveredUsage(taskId: string, text: string): void {
  try {
    dictionaryStore.noteTaskUsage(taskId, text);
  } catch (error) {
    logger.event('error', { eventName: 'dictionary.usage.failed', error });
  }
}
