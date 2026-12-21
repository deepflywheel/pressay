import { EventEmitter } from 'node:events';
import { withAccountDatabase } from './account-sqlite.js';

import { type HistoryRetention } from '@pressay/contracts';
import { countWords } from '@pressay/word-count';
import {
  protectHistoryContext,
  HISTORY_ENTRY_SCHEMA,
  historyRetentionCutoff,
  type HistoryEntry,
} from '@pressay/local-storage';

import { localData } from './local-data.js';
import { accountStore } from '../account/account-store.js';
import { encryptContext } from './encrypt-context.js';
import { logger } from '../diagnostics/logger.js';

const RETENTION_SWEEP_INTERVAL_MS = 10 * 60 * 1_000;

function protectEntry(entry: HistoryEntry): HistoryEntry {
  return protectHistoryContext(entry, (plain) =>
    encryptContext(plain, accountStore.get()?.encryptionPublicKey),
  );
}

class HistoryStore extends EventEmitter {
  private sweepTimer: NodeJS.Timeout | null = null;
  /**
   * Last explicit retention period. List is filtered in real time, and scheduled tasks clean up the database.
   * `null` means "unknown": no destructive filtering is performed (see applyRetention), and it waits until the account is loaded.
   * Reinjected from the changed wiring of accountStore.
   */
  private retention: HistoryRetention | null = null;

  constructor() {
    super();
    localData.on('changed', () => {
      // Retention period is an account preference and cannot be used across accounts: the `none` of the previous account will refuse to write the history of the new account.
      // The `7d` of the previous account will filter out a portion of the new account list selected as "permanent".
      // AccountStore may already have applied this owner's policy during the same notification.
      this.retention = accountStore.historyRetention();
      this.emit('changed');
    });
  }

  /**
   * History view for the rendering layer: Remove `transcript` and `context`. The oral text and the oral context interface are not displayed.
   * Feedback submission is handled by Main on an individual basis. If the pages have no need for them, they should not be included in the main process.
   */
  listForRenderer(limit = -1): HistoryEntry[] {
    return this.list(limit).map((entry) => {
      const view = { ...entry };
      delete view.transcript;
      delete view.context;
      return view;
    });
  }

  /** Currently on top; filtered by current retention period (retention period `none` means nothing is displayed). */
  list(limit = 200): HistoryEntry[] {
    if (this.retention === 'none') return [];
    const cutoff =
      this.retention === null ? null : historyRetentionCutoff(this.retention, Date.now());
    const owner = localData.directory;
    return owner ? withAccountDatabase(owner, (store) => store.entries(cutoff, limit)) : [];
  }

  find(id: string): HistoryEntry | undefined {
    const owner = localData.directory;
    if (!owner || this.retention === 'none') return undefined;
    const cutoff =
      this.retention === null ? null : historyRetentionCutoff(this.retention, Date.now());
    return withAccountDatabase(owner, (store) => store.entries(cutoff, 1, id)[0]);
  }

  /**
   * Add one more. Returning false indicates that nothing has been written: not logged in, or the same `runId` already has a record.
   * (Do not add duplicate lines for replay, the storage layer will handle it).
   */
  append(entry: HistoryEntry): boolean {
    return this.appendEntry(entry) === 'inserted';
  }

  /**
   * Same as `append`, but tells the caller why nothing was written: `duplicate` means this run was already
   * recorded (or deleted), `not-kept` means there is no account directory or the retention period is `none`.
   */
  appendEntry(entry: HistoryEntry): 'inserted' | 'duplicate' | 'not-kept' {
    const owner = localData.directory;
    if (!owner || this.retention === 'none') return 'not-kept';
    const inserted = withAccountDatabase(owner, (store) => {
      if (
        store.db
          .prepare(
            'SELECT 1 FROM history_entries WHERE id=? UNION ALL SELECT 1 FROM history_deletions WHERE id=?',
          )
          .get(entry.id, entry.id)
      )
        return false;
      store.writeEntry(HISTORY_ENTRY_SCHEMA.parse(protectEntry(entry)), 'append');
      return true;
    });
    if (inserted) this.emit('changed');
    else
      logger.event('warn', {
        eventName: 'history.append.rejected',
        attrs: { reason: 'duplicate-id' },
      });
    return inserted ? 'inserted' : 'duplicate';
  }

  /**
   * Active recovery replaces only the remaining fragments; no new history is added, and the duration is not extended.
   * The entire text of the file recognition is the original ASR text, and it is also written into `transcript`.
   */
  restoreRecording(recordingId: string, text: string): boolean {
    if (!text.trim()) return false;
    const eligible = new Set(
      this.list(Number.MAX_SAFE_INTEGER)
        .filter(
          (entry) =>
            (entry.recordingId ?? entry.id) === recordingId &&
            entry.status === 'closed' &&
            entry.asrComplete !== true,
        )
        .map((entry) => entry.id),
    );
    if (eligible.size === 0) return false;
    this.updateEntries(eligible, (entry) => ({
      ...entry,
      text,
      transcript: text,
      asrComplete: true,
      wordCount: countWords(text),
    }));
    return true;
  }

  /** Whether there is already text in the historical lines associated with this recording that are still within the retention period; this information is used to determine whether to retain the blank results as they are. */
  hasRecordingText(recordingId: string): boolean {
    return this.list(Number.MAX_SAFE_INTEGER).some(
      (entry) => (entry.recordingId ?? entry.id) === recordingId && entry.text.trim().length > 0,
    );
  }

  /** Rows that can be reorganized and replaced by active retries: Oral lines still within the retention period and associated with the recording; the text of the command lines and translation lines is the model result and is not listed. */
  private retranscribable(recordingId: string): Set<string> {
    return new Set(
      this.list(Number.MAX_SAFE_INTEGER)
        .filter(
          (entry) =>
            (entry.recordingId ?? entry.id) === recordingId &&
            entry.mode !== 'command' &&
            entry.inputMode !== 'translation',
        )
        .map((entry) => entry.id),
    );
  }

  /** Whether the recording already has historical lines (regardless of mode); lines with the same id in the storage are considered even if they have exceeded the retention period, and the retry process does not start a new line for them. */
  hasRecordingRow(recordingId: string): boolean {
    const owner = localData.directory;
    if (!owner) return false;
    return withAccountDatabase(owner, (store) =>
      Boolean(
        store.db
          .prepare(
            'SELECT 1 FROM history WHERE status IS NOT NULL AND (id=? OR audio_local_path=?) LIMIT 1',
          )
          .get(recordingId, 'recordings/' + recordingId + '/audio.ogg'),
      ),
    );
  }

  /** Does the current account accept new historical rows at this moment: No, unless the retention period is 'never'. */
  acceptsNewRows(): boolean {
    return localData.directory !== null && this.retention !== 'none';
  }

  /** Whether the recording is associated with an oral statement that can be reorganized; if not, do not proceed to the text organization channel. */
  canRetranscribe(recordingId: string): boolean {
    return this.retranscribable(recordingId).size > 0;
  }

  /**
   * User actively performed "retry" and "retry transcription" to re-identify and reorganize successfully.
   * Replace the body of the associated lines with the newly written text, and replace the spoken original with the newly identified results. Maintain the original historical identities, times, and exit states. No new lines are added, and no duration is extended.
   * The number of characters comes from the metadata of the organized result. Different from `restoreRecording`, completed lines are also replaced; instruction lines and translated lines never replace each other.
   * Line by line merge: Follow the context of the spoken words, and write back the encrypted old text when encountering it.
   */
  retranscribeRecording(
    recordingId: string,
    refined: { readonly text: string; readonly transcript: string; readonly wordCount: number },
  ): boolean {
    const { text, transcript, wordCount } = refined;
    if (!text.trim()) return false;
    const eligible = this.retranscribable(recordingId);
    if (eligible.size === 0) return false;
    this.updateEntries(eligible, (entry) => ({
      ...entry,
      text,
      wordCount,
      ...(transcript.trim() ? { transcript } : {}),
      ...(entry.status === 'closed' ? { asrComplete: true } : {}),
    }));
    return true;
  }

  private updateEntries(ids: Set<string>, update: (entry: HistoryEntry) => HistoryEntry): void {
    const owner = localData.directory;
    if (!owner) return;
    withAccountDatabase(owner, (store) => {
      for (const entry of store.entries()) {
        if (ids.has(entry.id)) store.writeEntry(protectEntry(update(entry)), 'update');
      }
    });
    this.emit('changed');
  }

  remove(id: string): void {
    if (localData.directory)
      withAccountDatabase(localData.directory, (store) => store.deleteEntry(id));
    this.emit('changed');
  }

  markCopied(id: string): boolean {
    if (
      !this.list(Number.MAX_SAFE_INTEGER).some(
        (entry) => entry.id === id && entry.status === 'failed',
      )
    )
      return false;
    this.updateEntries(new Set([id]), (entry) => ({ ...entry, status: 'copied' }));
    return true;
  }

  clear(): void {
    if (localData.directory)
      withAccountDatabase(localData.directory, (store) => {
        store.db.exec(
          'INSERT OR IGNORE INTO history_deletions SELECT id FROM history WHERE status IS NOT NULL',
        );
        store.db.exec("INSERT OR IGNORE INTO legacy_cleanup(path) VALUES('purge-history')");
      });
    this.emit('changed');
  }

  /**
   * Periodic cleanup. Retain the current reading for each retention period, so changing the setting does not require restarting the timer.
   * Idempotence: Repeated calls do not stack timers.
   */
  startRetentionSweep(readRetention: () => HistoryRetention | null, afterSweep?: () => void): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      this.applyRetention(readRetention());
      afterSweep?.();
    }, RETENTION_SWEEP_INTERVAL_MS);
  }

  stopRetentionSweep(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  /**
   * Clean up persistent history according to the confirmed retention period.
   *
   * `null` indicates that account preferences cannot be read (not logged in, account.json missing or damaged): Do not delete any lines.
   * Also does not change the filtering criteria of the list. Compression cannot be undone, and `accountStore.preferences()` cannot be read when it is not available.
   * The default value provided is `30d`—compressing it is equivalent to permanently deleting the history of users.
   * Read-only and uneditable is a safe degradation; if deleted incorrectly, there is no way back.
   */
  applyRetention(retention: HistoryRetention | null): void {
    if (retention === null) return;
    const changed = this.retention !== retention;
    this.retention = retention;
    const owner = localData.directory;
    if (!owner) return;
    const removed = withAccountDatabase(owner, (store) => {
      if (retention === 'forever') return 0;
      const cutoff = retention === 'none' ? null : historyRetentionCutoff(retention, Date.now());
      if (retention === 'none')
        store.db.exec("INSERT OR IGNORE INTO legacy_cleanup(path) VALUES('purge-history')");
      return store.db
        .prepare(
          `INSERT OR IGNORE INTO history_deletions SELECT id FROM history
        WHERE status IS NOT NULL AND (? IS NULL OR julianday(createdAt) < julianday(?))`,
        )
        .run(cutoff, cutoff === null ? null : new Date(cutoff).toISOString()).changes;
    });
    if (removed || changed) this.emit('changed');
  }
}

export const historyStore = new HistoryStore();
