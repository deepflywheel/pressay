import { EventEmitter } from 'node:events';

import {
  DICTIONARY_FILE_SCHEMA,
  EMPTY_DICTIONARY_FILE,
  deleteDictionaryEntries,
  liveDictionaryEntries,
  pinDictionaryEntry,
  noteDictionaryUsage,
  normalizeDictionaryWord,
  renameDictionaryEntry,
  selectVocabularyInjection,
  observeDictionaryHeardAs,
  upsertDictionaryWord,
  type DictionaryEntry,
  type DictionaryFile,
  type DictionaryPull,
  type DictionarySource,
  type DictionaryWriteResult,
  type VocabularyTerm,
} from '@pressay/contracts';
import {
  LOCAL_FILE,
  mergeDictionaryPull,
  applyDictionaryReceipt,
  type OwnerGuard,
} from '@pressay/local-storage';

import { localData, ownerEpoch, readJsonFile, writeJsonFileAtomic } from '../storage/local-data.js';

/*
 * Dictionary file `{revision, entries}`: Lines are parsed line by line, bad lines are discarded, and the rest are read as usual.
 * (Contract `DICTIONARY_FILE_SCHEMA`). Line-level fault tolerance cannot handle top-level issues—it's not JSON, not objects—it's container-level corruption.
 * Isolated and retained by readJsonFile.
 *
 * Write in rhythm: write changes as they occur; use statistics, automatic learning, and synchronization of receipts at the end of the same run.
 * Merge through `transaction()` into a single write—no rewrites are allowed in the dictionary file more than once.
 */

/** Recent tasks whose usage was already noted; bounded so a long session does not grow it forever. */
const NOTED_TASK_LIMIT = 512;

function newDictionaryId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** `changed` Source of the event: Local writes trigger synchronization, while synchronization written back by the same device no longer triggers. */
export type DictionaryChangeOrigin = 'local' | 'sync' | 'owner';

interface DictionaryCache {
  readonly ownerId: string | null;
  readonly file: DictionaryFile;
}

function sameFile(left: DictionaryFile, right: DictionaryFile): boolean {
  return (
    left.revision === right.revision &&
    JSON.stringify(left.entries) === JSON.stringify(right.entries)
  );
}

class DictionaryStore extends EventEmitter {
  private cache: DictionaryCache | null = null;
  /** Task IDs whose final text was already counted, in insertion order. Replaying a delivery counts nothing. */
  private readonly notedTasks = new Set<string>();
  /** Opening transactions: sources of depth and current round accumulation; commit only modifies memory when not null. The guard is captured at the moment of opening. */
  private batch: {
    depth: number;
    guard: OwnerGuard;
    origins: Set<DictionaryChangeOrigin>;
    dirty: boolean;
  } | null = null;

  constructor() {
    super();
    // Account switch: Cache is updated with the directory, and the interface is re-fetched. Transactions in the open state belong to the previous account and are invalidated.
    localData.on('changed', () => {
      this.cache = null;
      if (this.batch) this.batch.dirty = false;
      this.emit('changed', 'owner' satisfies DictionaryChangeOrigin);
    });
  }

  /** Dictionary belongs to the account directory; no files exist when not logged in. */
  private get filePath(): string | null {
    return localData.accountFilePath(LOCAL_FILE.dictionary);
  }

  /** Local copy file: Full lines with cursor and tombstone included. */
  private file(): DictionaryFile {
    const ownerId = localData.currentOwnerId;
    if (this.cache?.ownerId === ownerId) return this.cache.file;
    const filePath = this.filePath;
    if (filePath === null) {
      this.cache = { ownerId, file: EMPTY_DICTIONARY_FILE };
      return EMPTY_DICTIONARY_FILE;
    }
    const read = readJsonFile(filePath, 'object', DICTIONARY_FILE_SCHEMA);
    const file = read.kind === 'ok' ? (read.value as DictionaryFile) : EMPTY_DICTIONARY_FILE;
    this.cache = { ownerId, file };
    return file;
  }

  /** All lines containing tombstones. Only the storage layer is concerned with tombstones; the interface and injection processes follow `list()`. */
  private rows(): DictionaryEntry[] {
    return this.file().entries;
  }

  /** Unlogged write rejected: Dictionary without an owner does not exist, silently discarded instead of written to the device root. */
  private commit(
    rows: DictionaryEntry[],
    origin: DictionaryChangeOrigin = 'local',
    revision: number = this.file().revision,
  ): DictionaryEntry[] {
    const filePath = this.filePath;
    if (filePath === null) return this.list();
    // The entire rewrite retains the unknown top-level fields that are passed through as schema passthrough, without modification.
    // Same rules as device-store/account-store—users should reinstall the old version without losing the fields written down during the new version installation.
    const file: DictionaryFile = { ...this.file(), revision, entries: rows };
    if (this.batch) {
      // During the transaction, the owner changed levels (including re-login with the same account): The rows originate from the memory of the old level.
      // Returning to memory will overwrite the just loaded disk copy, and writing to disk will be recorded in the file of the new owner—the entire batch is invalidated.
      // Neither memory nor disk are involved.
      if (!this.batch.guard.valid()) return this.list();
      this.cache = { ownerId: localData.currentOwnerId, file };
      this.batch.origins.add(origin);
      this.batch.dirty = true;
      return this.list();
    }
    writeJsonFileAtomic(filePath, file, { pretty: true });
    this.cache = { ownerId: localData.currentOwnerId, file };
    this.emit('changed', origin);
    return this.list();
  }

  /**
   * Write transactions during a single run: All commits during this period only modify the memory; at the end, the file is written at most once and broadcast once.
   * Nested; if the owner level changes mid-round (including re-login with the same account, which cannot be prevented by just using ownerId), the current round's memory will be invalidated and not saved to disk.
   */
  async transaction<T>(work: () => Promise<T> | T): Promise<T> {
    if (this.batch) {
      this.batch.depth += 1;
      try {
        return await work();
      } finally {
        this.batch.depth -= 1;
      }
    }
    const batch = {
      depth: 1,
      guard: ownerEpoch.guard(),
      origins: new Set<DictionaryChangeOrigin>(),
      dirty: false,
    };
    this.batch = batch;
    try {
      return await work();
    } finally {
      batch.depth -= 1;
      this.batch = null;
      this.flushBatch(batch);
    }
  }

  private flushBatch(batch: {
    guard: OwnerGuard;
    origins: Set<DictionaryChangeOrigin>;
    dirty: boolean;
  }): void {
    if (!batch.dirty || !batch.guard.valid() || this.cache === null) return;
    const filePath = this.filePath;
    if (filePath === null) return;
    writeJsonFileAtomic(filePath, this.cache.file, { pretty: true });
    // When there are both local changes and synchronization receipts this round, the push is only worth triggering again if there are still dirty lines left.
    const origin: DictionaryChangeOrigin =
      batch.origins.has('local') && this.dirty().length > 0 ? 'local' : 'sync';
    this.emit('changed', origin);
  }

  /** Last account serial number obtained during pulling; will be used as `since` next time. */
  revision(): number {
    return this.file().revision;
  }

  /** Local dirty lines: Changes that have not been pushed to the account. */
  dirty(): DictionaryEntry[] {
    return this.rows().filter((entry) => entry.revision === null);
  }

  /**
   * Merge and save the pull results: Return the dirty lines that need to be pushed.
   * Submit with `sync` as the source, no further triggering of the next round of synchronization.
   */
  mergePull(pull: DictionaryPull, nowMs: number = Date.now()): DictionaryEntry[] {
    const current = this.file();
    const merged = mergeDictionaryPull(current, pull, nowMs);
    // No changes are made to the pulled files: Pull the files every time they are focused, instead of refreshing the disk every time.
    if (this.filePath !== null && !sameFile(current, merged.file)) {
      this.commit(merged.file.entries, 'sync', merged.file.revision);
    }
    return merged.push;
  }

  /** Server-side receipt overwrites the previously modified lines. */
  applyReceipt(pushed: readonly DictionaryEntry[], receipt: readonly DictionaryEntry[]): void {
    if (receipt.length === 0 || this.filePath === null) return;
    const next = applyDictionaryReceipt(this.rows(), pushed, receipt);
    if (JSON.stringify(next) !== JSON.stringify(this.rows())) this.commit(next, 'sync');
  }

  list(): DictionaryEntry[] {
    return liveDictionaryEntries(this.rows());
  }

  /**
   * **Termination without suppression**: Deleted terms will be restored, and the number of uses will be retained along with any observed misheard forms.
   * — Deletion is just deletion, not "never learn it again" (learning deduplication and deletion).
   *
   * Word form validation follows the same implementation in the contract: The only manual relaxation is the length limit, single characters, pure numbers.
   * Cross-line, URL, and code identifiers remain unchanged. No separate upper limit should be set for the interface, so silent truncation is not performed here.
   * Long direct rejection: The words seen by the user must be the same as the words stored.
   */
  add(word: string, source: DictionarySource = 'manual'): DictionaryWriteResult {
    const result = upsertDictionaryWord(this.rows(), {
      word,
      source,
      id: newDictionaryId(),
      nowIso: new Date().toISOString(),
    });
    if (result.status === 'invalid') {
      return { entries: this.list(), status: 'invalid', reason: result.reason };
    }
    if (result.status === 'exists') return { entries: this.list(), status: 'exists' };
    if (result.status === 'evicted')
      return { entries: this.commit(result.rows), status: 'unchanged' };
    return { entries: this.commit(result.rows), status: 'written' };
  }

  /**
   * Users can explicitly edit entries. Changing word forms, sources, clearing misheard forms, and checking for plagiarism are all covered in the contract (`renameDictionaryEntry`).
   * Shared between both ends: If left here, it will require separate sets for both mobile and desktop, and no errors will be reported due to discrepancies.
   *
   * Changing to another term in the active entry will result in rejection (`duplicate`): Two entries with the same name each occupy one injection slot, and if matched, it will fail.
   * Two records will be added for each action, and the sorting will be based on the usage of a non-existent item.
   */
  update(
    id: string,
    patch: { readonly word?: string; readonly pinned?: boolean },
  ): DictionaryWriteResult {
    let rows = this.rows();
    let changed = false;

    if (patch.word !== undefined) {
      const renamed = renameDictionaryEntry(rows, id, patch.word);
      if (renamed.status === 'invalid') {
        return { entries: this.list(), status: 'invalid', reason: renamed.reason };
      }
      if (renamed.status === 'duplicate') return { entries: this.list(), status: 'duplicate' };
      if (renamed.status === 'unchanged') return { entries: this.list(), status: 'unchanged' };
      rows = renamed.rows;
      changed = true;
    }
    const pinned = patch.pinned;
    if (pinned !== undefined) {
      rows = pinDictionaryEntry(rows, id, pinned);
      changed = true;
    }
    return changed
      ? { entries: this.commit(rows), status: 'written' }
      : { entries: this.list(), status: 'unchanged' };
  }

  /** Notify only after the local write. The inverse stays in the main process. */
  learn(
    candidates: readonly { readonly word: string; readonly heardAs: string }[],
    nowIso: string = new Date().toISOString(),
  ): { readonly id: string; readonly word: string }[] {
    let rows = this.rows();
    const guard = ownerEpoch.guard();
    const before = new Map(
      rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]),
    );
    const learned: { id: string; word: string }[] = [];
    let changed = false;
    for (const candidate of candidates) {
      if (normalizeDictionaryWord(candidate.word) === normalizeDictionaryWord(candidate.heardAs))
        continue;
      const result = upsertDictionaryWord(rows, {
        word: candidate.word,
        source: 'learned',
        id: newDictionaryId(),
        nowIso,
      });
      if (result.status === 'invalid' || result.status === 'evicted') continue;
      rows = result.rows;
      const observed = observeDictionaryHeardAs(rows, result.entry.id, candidate.heardAs, nowIso);
      if (observed) {
        rows = observed;
        changed = true;
      }
      if (result.status !== 'exists') {
        learned.push({ id: result.entry.id, word: result.entry.word });
        changed = true;
      }
    }
    if (changed && guard.valid() && this.filePath !== null) {
      this.commit(rows);
      if (!guard.valid()) return [];
      const changes = rows.flatMap((row) => {
        if (row.deletedAt !== null) return [];
        const prior = before.get(row.id);
        if (prior && prior.heardAs === row.heardAs) return [];
        return [
          {
            id: row.id,
            word: row.word,
            prior: prior?.heardAs,
            after: row.heardAs,
            source: row.source,
            createdAt: row.createdAt,
            pinned: row.pinned,
          },
        ];
      });
      if (changes.length)
        this.emit(
          'learned',
          changes.map((change) => ({
            word: change.word,
            reading: change.prior ? change.after.at(-1) : undefined,
          })),
          () => {
            if (!guard.valid()) return false;
            let next = this.rows();
            for (const change of changes) {
              const row = next.find((item) => item.id === change.id);
              if (
                !row ||
                row.deletedAt !== null ||
                row.word !== change.word ||
                row.pinned !== change.pinned ||
                row.createdAt !== change.createdAt ||
                row.source !== change.source ||
                JSON.stringify(row.heardAs) !== JSON.stringify(change.after)
              )
                return false;
              const modifiedAt = new Date(
                Math.max(Date.now(), Date.parse(row.modifiedAt) + 1),
              ).toISOString();
              next = change.prior
                ? next.map((item) =>
                    item === row
                      ? { ...row, heardAs: change.prior!, modifiedAt, revision: null }
                      : item,
                  )
                : deleteDictionaryEntries(next, [row.id], modifiedAt);
            }
            this.commit(next);
            return true;
          },
        );
    }
    return learned;
  }

  /** Batch deletion: Soft deletion, where the rows are retained for synchronization during the deletion process. */
  forget(ids: readonly string[]): DictionaryEntry[] {
    if (ids.length === 0) return this.list();
    return this.commit(deleteDictionaryEntries(this.rows(), ids));
  }

  /**
   * Delete: The entry disappears from the interface when injected, but the line remains.
   *
   * The retention line is to allow the **deletion itself** to be synchronized and propagated to another device, rather than relying on...
   * "Not found locally" is used for inference; it does not prevent the word from being relearned later or added back by the user.
   */
  remove(id: string): DictionaryEntry[] {
    return this.forget([id]);
  }

  /** Clear: All active entries are marked with a tombstone; they can only be synchronized to other devices after being deleted; it does not mean writing empty files. */
  clear(): void {
    const live = this.list().map((entry) => entry.id);
    if (live.length === 0) return;
    this.commit(deleteDictionaryEntries(this.rows(), live));
  }

  /**
   * Word retrieval entry on the upper path: Select the first N entries sorted by injection priority, not the last N entries in the insertion order.
   * Using the same implementation for both mobile and desktop versions. In this way, both ends don’t need to write the same code twice. The “form of a word” and its “incorrectly perceived form” are actually two sides of the same concept.
   * Follow the request together (`VocabularyTerm`).
   */
  injection(nowMs: number = Date.now()): VocabularyTerm[] {
    return selectVocabularyInjection(this.rows(), nowMs);
  }

  /**
   * Record the terms that are actually used in the final draft. This is the sorting fuel: without it, the recently used classification and
   * The number of uses is always the initial value, and sorting simply rearranges the default values.
   */
  noteUsage(text: string, nowMs: number = Date.now()): void {
    const next = noteDictionaryUsage(this.rows(), text, nowMs);
    if (next) this.commit(next);
  }

  /**
   * Count the terms used by one delivered task, at most once per task ID. Without a hit nothing is written,
   * so the task triggers no sync; with a hit the local commit reaches sync through the debounced entry.
   */
  noteTaskUsage(taskId: string, text: string, nowMs: number = Date.now()): void {
    if (this.notedTasks.has(taskId)) return;
    this.notedTasks.add(taskId);
    if (this.notedTasks.size > NOTED_TASK_LIMIT) {
      const oldest = this.notedTasks.values().next().value;
      if (oldest !== undefined) this.notedTasks.delete(oldest);
    }
    this.noteUsage(text, nowMs);
  }
}

export const dictionaryStore = new DictionaryStore();
