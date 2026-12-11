import { z } from 'zod';
import { maxUtf16Length } from './utf16-length.js';

/**
 * Personal dictionary entities and their invariants.
 *
 * What is placed here is not just shapes, but also the rules that govern them: normalization, sorting, capacity elimination, word insertion, and hit statistics.
 * They must be located in the same place as the entity—the desktop and mobile versions share only `@pressay/contracts`. Any rules that remain...
 * In the private code on one end, a parallel implementation will grow on the other end. The differences between the two implementations will not cause errors; they will only lead to...
 * The same dictionary behaves differently on two ends. This was the case before 0.8: the mobile end comes with four-field entities.
 * `toLocaleLowerCase` Remove duplicates, truncate by insertion order, and is not constrained by the injection limit.
 */

/** Manually add, edit, and import word form limits, calculated in UTF-16 characters. */
export const DICTIONARY_MANUAL_TERM_MAX_LENGTH = 100;

/**
 * A word form that is delivered with the request: the word in its misheard form.
 * No misheard form is `heardAs: []`, no separate word channel is set up—the same thing has only one shape.
 */
export const VOCABULARY_TERM_SCHEMA = z
  .object({
    word: z.string().min(1).check(maxUtf16Length(DICTIONARY_MANUAL_TERM_MAX_LENGTH)),
    heardAs: z.array(z.string().min(1).check(maxUtf16Length(80))).max(3),
  })
  .strict();
export type VocabularyTerm = z.infer<typeof VOCABULARY_TERM_SCHEMA>;

/** Local dictionary save limit. This is separate from the injection limit and should not be confused with it. */
export const DICTIONARY_CAPACITY = 5_000;

/** Maximum length of source words; separate upper limits for manual and import operations. */
export const DICTIONARY_AUTO_TERM_MAX_LENGTH = 32;

/**
 * Maximum number of terms that can be injected per request. The attention of the long-term term table dilution model is retained, so the upper limit is preserved.
 * 0.8 The change is to "pick the last 200 items" — changing from the last 200 items in the insertion order to the first 200 items after sorting.
 * ASR providers have different and more stringent budgets; see `@deepflywheel/speech`.
 */
export const DICTIONARY_INJECTION_LIMIT = 200;

/** Terms are manually added, imported by users, or automatically learned from observation windows. */
export const DICTIONARY_SOURCE_SCHEMA = z.enum(['manual', 'import', 'learned']);
export type DictionarySource = z.infer<typeof DICTIONARY_SOURCE_SCHEMA>;

/**
 * Personal Dictionary Entry—A line in the local file has the same schema as `DICTIONARY_ENTRY` on the wire:
 * No default values, no normalization of old values. All fields are required. The local copy and the merged copy are identical byte by byte.
 * The product is not launched yet, so no migration paths are reserved for old files; lines that cannot be read are discarded (`DICTIONARY_ROWS_SCHEMA`).
 *
 * `deletedAt` is **soft deletion**: The row is retained so that the deletion itself can be synchronized and propagated to another device.
 * Instead of inferring from "this line does not exist locally"; it is not intended to permanently exclude this word. Words that have been deleted will be re-added if corrected again.
 * Manual re-addition will also revive it.
 * `modifiedAt` is the sole criterion for distinguishing between old and new during merging: Only **content** changes (form, source, misheard form, pinned, deleted) are considered.
 * Advance it, use statistics to avoid advancement—otherwise, a single oral mention of a hit will overwrite the changes made on another device.
 * `revision` Distributed monotonically by the server according to the account; any local changes should be set to null, as null indicates "dirty" data. The pushed set consists of dirty rows.
 */
export const DICTIONARY_ENTRY_SCHEMA = z
  .object({
    id: z.string().min(1).max(64),
    word: z.string().min(1).check(maxUtf16Length(DICTIONARY_MANUAL_TERM_MAX_LENGTH)),
    source: DICTIONARY_SOURCE_SCHEMA,
    createdAt: z.string().datetime(),
    modifiedAt: z.string().datetime(),
    heardAs: z.array(z.string().min(1).check(maxUtf16Length(80))).max(3),
    frequencyUsed: z.number().int().nonnegative(),
    lastUsedAt: z.string().datetime().nullable(),
    pinned: z.boolean(),
    deletedAt: z.string().datetime().nullable(),
    revision: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type DictionaryEntry = z.infer<typeof DICTIONARY_ENTRY_SCHEMA>;

/**
 * An entry submitted to the server: identical to the local version, but **without `revision`**.
 *
 * Serial number is assigned monotonically by the server based on accounts. The value held by the client is just the "last one pulled".
 * It's meaningless to write it. Putting it in the request body and having the server "ignore" it is equivalent to leaving a loophole in the strict contract.
 * Fields that are not mandatory—the client has no way of determining whether to fill them in when reading the documentation, and no one will inform them if they fill them in incorrectly.
 * Strip it out here once, shared between both ends; requests with `revision` are returned with a 400 by `.strict()`.
 */
export const DICTIONARY_PUSH_ENTRY_SCHEMA = DICTIONARY_ENTRY_SCHEMA.omit({ revision: true });
export type DictionaryPushEntry = z.infer<typeof DICTIONARY_PUSH_ENTRY_SCHEMA>;

export function toDictionaryPushEntry(entry: DictionaryEntry): DictionaryPushEntry {
  const { revision: _ignored, ...push } = entry;
  return push;
}

/** How long after the tombstone is retained before it is recycled; the server and client use the same number, and devices that lag behind it will undergo full reconciliation. */
export const DICTIONARY_TOMBSTONE_RETENTION_DAYS = 90;

/**
 * A persistent dictionary row. **Analyze each line, discard bad lines, and keep the rest.**
 *
 * The entire `safeParse` failure results in an empty array, which is a path of data loss rather than a fault-tolerant path: entries
 * `.strict()` format: If any line has an unknown field, overly long word forms, or an invalid timestamp, the entire array cannot be read.
 * And the next write operation will overwrite this "empty dictionary" back to the disk, causing thousands of words by the user to disappear all at once without any errors.
 * Bad lines are local incidents and must be handled locally.
 */
export const DICTIONARY_ROWS_SCHEMA = z.array(z.unknown()).transform((rows) =>
  rows.flatMap((row) => {
    const parsed = DICTIONARY_ENTRY_SCHEMA.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  }),
);

/**
 * Local copy file `dictionary.json`: Account synchronization cursor and all rows.
 * `revision` is the account number provided by the server during the last pull operation. It will be used as `sinceRevision` next time; unknown fields will be passed through directly and retained during rewriting.
 * `entries` Failed to parse as a single entity—it represents the entire content of the file. Reading it as an empty array and then rewriting it would result in data loss.
 * According to tolerance, container-level damage is isolated by the writer. The damaged "lines" are still discarded line by line in the rows schema.
 */
export const DICTIONARY_FILE_SCHEMA = z
  .object({
    revision: z.number().int().nonnegative().catch(0),
    entries: DICTIONARY_ROWS_SCHEMA,
  })
  .passthrough();
export type DictionaryFile = z.infer<typeof DICTIONARY_FILE_SCHEMA>;
export const EMPTY_DICTIONARY_FILE: DictionaryFile = { revision: 0, entries: [] };

/**
 * Reason for rejection of the word form. The interface provides a human-readable description based on this, without establishing its own criteria.
 */
export type DictionaryWordRejection =
  | 'empty'
  | 'too-short'
  | 'too-long'
  | 'multiline'
  | 'no-letter'
  | 'digits-only'
  | 'edge-punctuation'
  | 'sentence-punctuation'
  | 'code-like';

export type DictionaryWordCheck =
  | { readonly ok: true; readonly word: string }
  | { readonly ok: false; readonly reason: DictionaryWordRejection };

const WORD_HAS_LETTER = /[\p{L}\p{N}]/u;
const WORD_DIGITS_ONLY = /^[\p{N}\p{P}\s]*$/u;
const WORD_SENTENCE_PUNCTUATION = /[。，、；：！？…,;:!?]/u;
const WORD_EDGE_PUNCTUATION = /^[\p{P}\s]|[\p{P}\s]$/u;
const WORD_CODE_LIKE = /[<>{}[\]()=/\\|@#$%^&*+`~]/u;

/**
 * Manually add and modify the **unique** verification criteria for word forms.
 *
 * The morphological red line is equally valid for manual sources. The only manual adjustment is the upper limit of length, not that anything can be added.
 * The verification must be located in the same place as the automatic source: If it remains in the interface, there will be a second set of upper limits, and the discrepancy between the two sets of upper limits will not be resolved.
 * Error: Only words that are accepted when added and rejected during automatic learning can be added.
 */
export function checkDictionaryWord(raw: string): DictionaryWordCheck {
  const word = raw.normalize('NFKC').trim();
  if (!word) return { ok: false, reason: 'empty' };
  if (/[\r\n]/u.test(word)) return { ok: false, reason: 'multiline' };
  if ([...word].length < 2) return { ok: false, reason: 'too-short' };
  if (word.length > DICTIONARY_MANUAL_TERM_MAX_LENGTH) return { ok: false, reason: 'too-long' };
  if (!WORD_HAS_LETTER.test(word)) return { ok: false, reason: 'no-letter' };
  if (WORD_DIGITS_ONLY.test(word)) return { ok: false, reason: 'digits-only' };
  if (WORD_SENTENCE_PUNCTUATION.test(word)) return { ok: false, reason: 'sentence-punctuation' };
  if (WORD_CODE_LIKE.test(word)) return { ok: false, reason: 'code-like' };
  if (WORD_EDGE_PUNCTUATION.test(word)) return { ok: false, reason: 'edge-punctuation' };
  return { ok: true, word };
}

/**
 * Normalized form used for deduplication: NFKC folds all cases together.
 * Let’s standardize both case formats again. **No need for additional conversion tables.** The benefits will be realized through cross-terminal synchronization.
 * Only after establishing a sufficient user base will the promise be fulfilled.
 */
export function normalizeDictionaryWord(word: string): string {
  return word.normalize('NFKC').trim().toLowerCase();
}

const DAY_MS = 86_400_000;
const FORTNIGHT_MS = 14 * DAY_MS;

const SOURCE_PRIORITY: Record<DictionarySource, number> = {
  manual: 0,
  import: 1,
  learned: 1,
};

/** Recently used by categories: within one day, within two weeks, earlier. Entries not used at all are returned to the creation time. */
export function recencyBucket(entry: DictionaryEntry, nowMs: number): 0 | 1 | 2 {
  const stamp = Date.parse(entry.lastUsedAt ?? entry.createdAt);
  if (Number.isNaN(stamp)) return 2;
  const age = nowMs - stamp;
  if (age <= DAY_MS) return 0;
  if (age <= FORTNIGHT_MS) return 1;
  return 2;
}

/**
 * Injection sorting.
 *
 * The order is a tie-break level by level: pinned → manual → most recently used sorting → source priority → number of uses → dictionary order.
 * Before version 0.8, there was no sorting at all—just the last 200 items in the insertion order were used, along with manually added words and words that were frequently used daily.
 * Words imported a year ago are equally weighted, and those exceeding the upper limit are discarded at any time.
 */
export function compareDictionaryEntries(
  left: DictionaryEntry,
  right: DictionaryEntry,
  nowMs: number,
): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;

  const leftManual = left.source === 'manual';
  const rightManual = right.source === 'manual';
  if (leftManual !== rightManual) return leftManual ? -1 : 1;

  const bucketDelta = recencyBucket(left, nowMs) - recencyBucket(right, nowMs);
  if (bucketDelta !== 0) return bucketDelta;

  const sourceDelta = SOURCE_PRIORITY[left.source] - SOURCE_PRIORITY[right.source];
  if (sourceDelta !== 0) return sourceDelta;

  if (left.frequencyUsed !== right.frequencyUsed) return right.frequencyUsed - left.frequencyUsed;

  return left.word.localeCompare(right.word);
}

/** Sorted by injection priority; the caller then truncates according to their budget. */
export function rankDictionary(
  entries: readonly DictionaryEntry[],
  nowMs: number = Date.now(),
): DictionaryEntry[] {
  return [...entries].sort((left, right) => compareDictionaryEntries(left, right, nowMs));
}

/** Living entries; the tombstone only cares about the storage layer, neither the interface nor the injection should be aware of it. */
export function liveDictionaryEntries(rows: readonly DictionaryEntry[]): DictionaryEntry[] {
  return rows.filter((entry) => entry.deletedAt === null);
}

/**
 * Capacity pruning: Only eliminates the entry that is ranked at the bottom in the automatic source.
 * Manual entries and pinned entries will never be removed—words added by users should not be erased by their own actions.
 * The tombstones are not cut by number: removing one tombstone that has not been pushed is considered one deletion; they are recycled according to the retention period (`pruneDictionaryTombstones`).
 */
export function enforceDictionaryCapacity(
  rows: readonly DictionaryEntry[],
  nowMs: number = Date.now(),
): DictionaryEntry[] {
  const live = liveDictionaryEntries(rows);
  const dead = rows.filter((entry) => entry.deletedAt !== null);

  let kept = live;
  const overflow = live.length - DICTIONARY_CAPACITY;
  if (overflow > 0) {
    // What is eliminated is the "last in order", which is measured by the same criteria as the "first in order" that is injected; using the creation time as a measure will
    // Familiar words tend to decline over time.
    // The elimination pool is selected based on "not manually operated and not pinned to the top", not by listing each source individually: missing any automatic source is considered the same as
    // Make that part of the dictionary infinitely long above the upper limit, and the upper limit will not report an error—it will only cause issues on mobile devices.
    // When the array limit of state schema is reached, the entire state cannot be read.
    const evictable = rankDictionary(
      live.filter((entry) => entry.source !== 'manual' && !entry.pinned),
      nowMs,
    ).slice(-overflow);
    const evicted = new Set(evictable.map((entry) => entry.id));
    kept = live.filter((entry) => !evicted.has(entry.id));
  }

  return [...kept, ...pruneDictionaryTombstones(dead, nowMs)];
}

/**
 * Recycled tombstones: Only those that are **synchronized** and have exceeded the retention period are recycled. Tombstones that are not synchronized are those that have not yet been sent for deletion.
 * Keep it regardless of its age. The server will recycle its own portion according to the same retention period.
 */
export function pruneDictionaryTombstones(
  rows: readonly DictionaryEntry[],
  nowMs: number = Date.now(),
): DictionaryEntry[] {
  const cutoff = nowMs - DICTIONARY_TOMBSTONE_RETENTION_DAYS * 86_400_000;
  return rows.filter(
    (entry) =>
      entry.deletedAt === null || entry.revision === null || Date.parse(entry.deletedAt) >= cutoff,
  );
}

/** A single entry can contain up to several misheard forms. */
export const DICTIONARY_HEARD_AS_LIMIT = 3;

/**
 * The outcome of a write operation initiated by a user, including the live entries after writing is completed.
 *
 * The interface needs more than just a new list: adding an existing word or changing an existing word form will also improve the list.
 * Unchanged—only the list is returned. What the user sees is "no response after clicking", and this is exactly what is most likely to be mistaken for a bug.
 * An interaction. The outcome must be stated so that the interface has something to convey.
 */
export interface DictionaryWriteResult {
  readonly entries: DictionaryEntry[];
  readonly status: 'written' | 'exists' | 'duplicate' | 'unchanged' | 'invalid';
  readonly reason?: DictionaryWordRejection;
}

/**
 * Three possible outcomes for writing to the dictionary. The caller decides the scope of the receipt and cancellation based on the outcome, rather than guessing by comparing the number of lines.
 *
 * `evicted` is a real phenomenon: when the dictionary is full, new entries are added and existing entries are removed simultaneously, while the number of lines remains unchanged—consider it as
 * Both "not written in" and "written in" are incorrect, so let it have a name of its own.
 */
export type DictionaryUpsertResult =
  | { readonly status: 'invalid'; readonly reason: DictionaryWordRejection }
  | { readonly status: 'exists'; readonly rows: DictionaryEntry[]; readonly entry: DictionaryEntry }
  | {
      readonly status: 'revived';
      readonly rows: DictionaryEntry[];
      readonly entry: DictionaryEntry;
    }
  | {
      readonly status: 'created';
      readonly rows: DictionaryEntry[];
      readonly entry: DictionaryEntry;
    }
  | { readonly status: 'evicted'; readonly rows: DictionaryEntry[] };

/**
 * Unique implementation of add-ons (manual or automatic), shared between desktop and mobile.
 *
 * The resurrection semantics is set to die here: all deleted synonyms will be resurrected, and the number of uses and the observed misheard forms will be retained.
 * Deletion is just deletion; it doesn't mean "never learn it again" or "clear the history of this word on this device".
 * `id` and `nowIso` are provided by the caller. The function itself does not read the clock, does not generate random numbers, so they can be used at both ends and in testing.
 * Get the same result.
 */
export function upsertDictionaryWord(
  rows: readonly DictionaryEntry[],
  input: {
    readonly word: string;
    readonly source: DictionarySource;
    readonly id: string;
    readonly nowIso: string;
    readonly nowMs?: number;
  },
): DictionaryUpsertResult {
  const checked = checkDictionaryWord(input.word);
  if (!checked.ok) return { status: 'invalid', reason: checked.reason };

  const key = normalizeDictionaryWord(checked.word);
  const existing = rows.find((entry) => normalizeDictionaryWord(entry.word) === key);
  if (existing) {
    if (existing.deletedAt === null) return { status: 'exists', rows: [...rows], entry: existing };
    const revived: DictionaryEntry = {
      ...existing,
      deletedAt: null,
      source: input.source,
      createdAt: input.nowIso,
      modifiedAt: input.nowIso,
      revision: null,
    };
    return {
      status: 'revived',
      rows: rows.map((entry) => (entry.id === existing.id ? revived : entry)),
      entry: revived,
    };
  }

  const created: DictionaryEntry = {
    id: input.id,
    word: checked.word,
    source: input.source,
    createdAt: input.nowIso,
    modifiedAt: input.nowIso,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    revision: null,
  };
  const next = enforceDictionaryCapacity(
    [...rows, created],
    input.nowMs ?? Date.parse(input.nowIso),
  );
  return next.some((entry) => entry.id === created.id)
    ? { status: 'created', rows: next, entry: created }
    : { status: 'evicted', rows: next };
}

/** Four possible outcomes of word form changes; neither `duplicate` nor `invalid` results in a stable state. */
export type DictionaryRenameResult =
  | { readonly status: 'invalid'; readonly reason: DictionaryWordRejection }
  | { readonly status: 'unchanged' }
  | { readonly status: 'duplicate' }
  | {
      readonly status: 'renamed';
      readonly rows: DictionaryEntry[];
      readonly entry: DictionaryEntry;
    };

/**
 * The only implementation of word transformation, shared between desktop and mobile. All three invariants are here; writing them separately on either side is a defect.
 *
 * 1. Modified word forms are considered manual sources—words altered by users should not be regarded as products of automatic learning.
 * II. **Change the word form to eliminate misheard forms**: Those pronunciations are observations of old word forms. Keeping them will lead to errors.
 *    When pronouncing <the incorrect way of using old words> as <the new word>, this kind of instruction pointing to another word, and the misheard form is displayed on the interface.
 *    Uneditable; the user has no other way to correct it.
 * III. Cannot be changed to another active entry: Two entries with the same name will each occupy one injection slot, and hit rewrite will also occur.
 *    Two cases each, with the sorting based on the absence of usage.
 */
export function renameDictionaryEntry(
  rows: readonly DictionaryEntry[],
  id: string,
  word: string,
  nowIso: string = new Date().toISOString(),
): DictionaryRenameResult {
  const target = rows.find((entry) => entry.id === id && entry.deletedAt === null);
  if (!target) return { status: 'unchanged' };

  const checked = checkDictionaryWord(word);
  if (!checked.ok) return { status: 'invalid', reason: checked.reason };
  if (checked.word === target.word) return { status: 'unchanged' };

  const key = normalizeDictionaryWord(checked.word);
  const clash = rows.some(
    (entry) =>
      entry.id !== id && entry.deletedAt === null && normalizeDictionaryWord(entry.word) === key,
  );
  if (clash) return { status: 'duplicate' };

  const renamed: DictionaryEntry = {
    ...target,
    word: checked.word,
    source: 'manual',
    modifiedAt: nowIso,
    revision: null,
    ...(normalizeDictionaryWord(target.word) === key ? {} : { heardAs: [] }),
  };
  return {
    status: 'renamed',
    rows: rows.map((entry) => (entry.id === id ? renamed : entry)),
    entry: renamed,
  };
}

/**
 * Record a newly observed mishearing pattern, **accumulate based on observations** rather than overwriting existing ones.
 *
 * Overwriting will erase all previously learned pronunciations of an entry: There are only a limited number of ways to mispronounce the same word, but there are more than one.
 * If two items are missing from three, it means there are two fewer paired instructions. The oldest item will be eliminated when the list is full.
 * When not able to remember anything, return to `null`, allowing the caller to skip writing to disk and sending a receipt.
 */
export function observeDictionaryHeardAs(
  rows: readonly DictionaryEntry[],
  id: string,
  heardAs: string,
  nowIso: string = new Date().toISOString(),
): DictionaryEntry[] | null {
  const target = rows.find((entry) => entry.id === id && entry.deletedAt === null);
  if (!target) return null;

  const observed = heardAs.normalize('NFKC').trim().slice(0, DICTIONARY_MANUAL_TERM_MAX_LENGTH);
  if (!observed || observed === target.word) return null;
  const key = normalizeDictionaryWord(observed);
  if (!key || key === normalizeDictionaryWord(target.word)) return null;
  if (target.heardAs.some((form) => normalizeDictionaryWord(form) === key)) return null;

  const next = [...target.heardAs, observed].slice(-DICTIONARY_HEARD_AS_LIMIT);
  const modifiedAt = advanceModifiedAt(target.modifiedAt, nowIso);
  return rows.map((entry) =>
    entry.id === id ? { ...entry, heardAs: next, modifiedAt, revision: null } : entry,
  );
}

/**
 * Revised `modifiedAt`: Take the observation time, but **strictly later than** the current value of the entry.
 *
 * The observation moment may be earlier than the current moment—the keyboard log entry indicates the time when the host app read the entry, but it may have been altered by another device by that time.
 * The same applies to devices that are slow in timing. Writing the observed time directly will cause `modifiedAt` to be called back: this change is being merged into the server-side version.
 * The entry has been marked as dirty, and the next pull operation will overwrite it again.
 * So the back-and-forth shaking, this misheard form can never be stored. Equal will also lose, so it is at least 1 millisecond later than the current value.
 */
function advanceModifiedAt(current: string, nowIso: string): string {
  const currentMs = Date.parse(current);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(currentMs) || nowMs > currentMs) return nowIso;
  return new Date(currentMs + 1).toISOString();
}

/**
 * Soft-delete a batch of entries: Keep the lines, set the value to `deletedAt`, advance to `modifiedAt`, and delete them before synchronization.
 * Deleted lines and non-existent IDs are skipped as they do not affect the analysis.
 */
export function deleteDictionaryEntries(
  rows: readonly DictionaryEntry[],
  ids: readonly string[],
  nowIso: string = new Date().toISOString(),
): DictionaryEntry[] {
  const targets = new Set(ids);
  return rows.map((entry) =>
    targets.has(entry.id) && entry.deletedAt === null
      ? { ...entry, deletedAt: nowIso, modifiedAt: nowIso, revision: null }
      : entry,
  );
}

/** Pinned for content changes: Promote `modifiedAt` to make it pinned on another device as well. */
export function pinDictionaryEntry(
  rows: readonly DictionaryEntry[],
  id: string,
  pinned: boolean,
  nowIso: string = new Date().toISOString(),
): DictionaryEntry[] {
  return rows.map((entry) =>
    entry.id === id && entry.deletedAt === null && entry.pinned !== pinned
      ? { ...entry, pinned, modifiedAt: nowIso, revision: null }
      : entry,
  );
}

/* -------------------------------------------------------------------------- */
/* Cross-device merging                                               */
/* -------------------------------------------------------------------------- */

function laterIso(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return Date.parse(right) > Date.parse(left) ? right : left;
}

const CONTENT_FIELDS = [
  'id',
  'word',
  'source',
  'createdAt',
  'modifiedAt',
  'frequencyUsed',
  'lastUsedAt',
  'pinned',
  'deletedAt',
] as const;

/** All fields are equal except for `revision`; direct comparison without JSON is used to avoid being affected by key order. */
export function sameDictionaryContent(left: DictionaryEntry, right: DictionaryEntry): boolean {
  return (
    CONTENT_FIELDS.every((field) => left[field] === right[field]) &&
    left.heardAs.length === right.heardAs.length &&
    left.heardAs.every((form, index) => form === right.heardAs[index])
  );
}

/**
 * Merge when encountering `id` on both sides — **A unique implementation shared by the server and each client**.
 *
 * The content (word form, source, misheard form, pinned status, deleted status, creation time) is determined by the more recent side of `modifiedAt`.
 * Considerations equal as the same and take `remote`; use statistical methods to take the union set: take the larger occurrence and the latest usage.
 * Each side only gets the hits they see, and the larger value is taken instead of adding them together—adding them would result in the same statement being recorded on both devices.
 * `revision` Determined by the caller: After server-side merging, a new number is assigned; after client-side merging, the number is set to "equal to the server's version" or set to null.
 */
export function mergeDictionaryEntry(
  local: DictionaryEntry,
  remote: DictionaryEntry,
): DictionaryEntry {
  const localNewer = Date.parse(local.modifiedAt) > Date.parse(remote.modifiedAt);
  const winner = localNewer ? local : remote;
  return {
    ...winner,
    heardAs: [...winner.heardAs],
    frequencyUsed: Math.max(local.frequencyUsed, remote.frequencyUsed),
    lastUsedAt: laterIso(local.lastUsedAt, remote.lastUsedAt),
    revision: remote.revision,
  };
}

/** Result of `GET /v1/dictionary/entries` once. */
export interface DictionaryPull {
  readonly entries: readonly DictionaryEntry[];
  /** Current account number; will use it next time for `sinceRevision`. */
  readonly revision: number;
  /** When `entries` is true, it indicates full synchronization: lines that are already synced locally but not here are tombstones reclaimed by the server, and are also deleted locally. */
  readonly full: boolean;
}

export interface DictionaryMergeResult {
  /** Combined local copy (including tombstone and new cursor), with identical folding, capacity trimming, and tombstone recycling. */
  readonly file: DictionaryFile;
  /** Dirty lines: All lines that need to be pushed. */
  readonly push: DictionaryEntry[];
}

/**
 * Merge of local copy with one fetch result.
 *
 * For each line that is pulled down: if it is not available locally, accept it; if the local copy is clean (synchronized, no changes made), let the server's copy overwrite it directly.
 * If the local version is dirty, it will be merged according to `mergeDictionaryEntry`. If the result is not the same as the server version and it is still dirty, it will need to be pushed back.
 * Recheck after full pull: Lines that are already synchronized locally but not on the server are marked as recycled tombstones and physically deleted.
 * After this, there are two things that can only be done here:
 * Two devices with different IDs learn the same word after normalization—both learn the same word during the offline period.
 *    Keep the one created earlier, and create another monument to include the usage count; allowing for deduplication will only assign one spot to each of the two.
 * II. Capacity eviction is performed after merging. Deleted entries are marked with a tombstone instead of disappearing silently. Otherwise, the next pull operation will bring them back.
 */
export function mergeDictionaryPull(
  local: DictionaryFile,
  pull: DictionaryPull,
  nowMs: number = Date.now(),
): DictionaryMergeResult {
  const nowIso = new Date(nowMs).toISOString();
  const merged = new Map<string, DictionaryEntry>(local.entries.map((entry) => [entry.id, entry]));

  for (const theirs of pull.entries) {
    const mine = merged.get(theirs.id);
    if (!mine || mine.revision !== null) {
      merged.set(theirs.id, theirs);
      continue;
    }
    const outcome = mergeDictionaryEntry(mine, theirs);
    merged.set(
      theirs.id,
      sameDictionaryContent(outcome, theirs) ? outcome : { ...outcome, revision: null },
    );
  }

  if (pull.full) {
    const remoteIds = new Set(pull.entries.map((entry) => entry.id));
    for (const [id, entry] of merged) {
      if (entry.revision !== null && !remoteIds.has(id)) merged.delete(id);
    }
  }

  // Word folding: Group by normalized word forms, retain the earliest created one when there are more than one instances of the same word.
  const liveByWord = new Map<string, DictionaryEntry[]>();
  for (const entry of merged.values()) {
    if (entry.deletedAt !== null) continue;
    const key = normalizeDictionaryWord(entry.word);
    const group = liveByWord.get(key) ?? [];
    group.push(entry);
    liveByWord.set(key, group);
  }
  for (const group of liveByWord.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort(
      (left, right) =>
        Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id.localeCompare(right.id),
    );
    const keeper = ordered[0] as DictionaryEntry;
    let frequencyUsed = keeper.frequencyUsed;
    let lastUsedAt = keeper.lastUsedAt;
    let pinned = keeper.pinned;
    for (const extra of ordered.slice(1)) {
      frequencyUsed = Math.max(frequencyUsed, extra.frequencyUsed);
      lastUsedAt = laterIso(lastUsedAt, extra.lastUsedAt);
      pinned = pinned || extra.pinned;
      merged.set(extra.id, { ...extra, deletedAt: nowIso, modifiedAt: nowIso, revision: null });
    }
    const changed =
      frequencyUsed !== keeper.frequencyUsed ||
      lastUsedAt !== keeper.lastUsedAt ||
      pinned !== keeper.pinned;
    if (changed) {
      merged.set(keeper.id, {
        ...keeper,
        frequencyUsed,
        lastUsedAt,
        pinned,
        modifiedAt: pinned === keeper.pinned ? keeper.modifiedAt : nowIso,
        revision: null,
      });
    }
  }

  // Capacity: Elimination results in a tombstone; synchronized expired tombstones are recycled within enforce.
  const all = [...merged.values()];
  const afterCapacity = enforceDictionaryCapacity(all, nowMs);
  const kept = new Set(afterCapacity.map((entry) => entry.id));
  const entries: DictionaryEntry[] = all.flatMap((entry) => {
    if (kept.has(entry.id)) return [entry];
    if (entry.deletedAt !== null) return []; // Recycled tombstone
    return [{ ...entry, deletedAt: nowIso, modifiedAt: nowIso, revision: null }];
  });

  return {
    file: { revision: pull.revision, entries },
    push: entries.filter((entry) => entry.revision === null),
  };
}

/**
 * Overwrite the row with the same id using the server-side reply (dictionary final step).
 * The lines that have been locally modified during the push period (and are no longer the same as the original version) remain marked as dirty and are reserved for the next round; the rest are numbered according to the acknowledgment.
 */
export function applyDictionaryReceipt(
  entries: readonly DictionaryEntry[],
  pushed: readonly DictionaryEntry[],
  receipt: readonly DictionaryEntry[],
): DictionaryEntry[] {
  const pushedById = new Map(pushed.map((entry) => [entry.id, entry]));
  const receiptById = new Map(receipt.map((entry) => [entry.id, entry]));
  return entries.map((entry) => {
    const stored = receiptById.get(entry.id);
    const sent = pushedById.get(entry.id);
    if (!stored || !sent) return entry;
    return sameDictionaryContent(entry, sent) ? stored : entry;
  });
}

/**
 * The word list to be injected per request—**the only word retrieval entry on the upstream path**.
 *
 * Both ends are `map` each, which seems harmless, but in reality, they are two paths that will drift separately: the mobile end was once unordered.
 * Without truncation, hitting the contract limit after 200 entries in the dictionary results in a complete failure of the oral narration. The term "contract" is part of the agreement.
 * Therefore, it is placed together with the contract.
 */
export function selectVocabularyInjection(
  entries: readonly DictionaryEntry[],
  nowMs: number = Date.now(),
): VocabularyTerm[] {
  // First, remove duplicates based on normalized word forms, and then truncate: `Pressay` / `pressay` / `Ｐｒｅｓｓａｙ` are the same word.
  // Issuing three together occupies three injection slots, and the model can see three different implementations but cannot determine which one to use.
  // Duplication occurs at the word retrieval step, as it is the only entry point for word retrieval on the upstream path—left to each provider's Adapter.
  // If each element is deduplicated, the LLM side will never be processed, while the full-form data can't even be processed by `toLowerCase`.
  const deduped: DictionaryEntry[] = [];
  const seen = new Set<string>();
  for (const entry of rankDictionary(liveDictionaryEntries(entries), nowMs)) {
    const key = normalizeDictionaryWord(entry.word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
    if (deduped.length >= DICTIONARY_INJECTION_LIMIT) break;
  }
  const ranked = deduped;
  return ranked.map((entry) => ({ word: entry.word, heardAs: [...entry.heardAs] }));
}

interface Boundaries {
  readonly starts: readonly number[];
  readonly ends: ReadonlySet<number>;
}

function segmenterBoundaries(text: string): Boundaries | null {
  if (typeof Intl.Segmenter !== 'function') return null;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  const starts: number[] = [];
  const ends = new Set<number>();
  for (const segment of segmenter.segment(text)) {
    if (!segment.isWordLike) continue;
    starts.push(segment.index);
    ends.add(segment.index + segment.segment.length);
  }
  return { starts, ends };
}

/**
 * Fallback without `Intl.Segmenter` (React Native Hermes on iOS, Android and HarmonyOS).
 * Each Han, Hiragana or Katakana character is its own unit, because these scripts have no spaces between words;
 * other letters, digits and marks form runs split by spaces and punctuation. A Chinese term then matches as a
 * contiguous run of characters, and a Latin term still cannot match from inside a word.
 */
const FALLBACK_WORD_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+/gu;

function fallbackBoundaries(text: string): Boundaries {
  const starts: number[] = [];
  const ends = new Set<number>();
  const pattern = new RegExp(FALLBACK_WORD_PATTERN.source, FALLBACK_WORD_PATTERN.flags);
  let match = pattern.exec(text);
  while (match !== null) {
    starts.push(match.index);
    ends.add(match.index + match[0].length);
    match = pattern.exec(text);
  }
  return { starts, ends };
}

/** Exported for tests: hit counting with the fallback boundaries that runtimes without ICU use. */
export function countDictionaryHitsWithoutSegmenter(
  text: string,
  terms: readonly string[],
): Map<string, number> {
  return countHits(text, terms, fallbackBoundaries);
}

/**
 * Count the occurrence of each term in the text. The return value contains only the terms that have been encountered.
 *
 * The hit judgment must follow the word boundaries defined by `Intl.Segmenter`. Using the `\b` rule is a Chinese killer: used in Chinese, Japanese, and Korean.
 * There are no `\b` between the characters. The usage count of all Chinese terms will always be 0, and the sorting will permanently degenerate.
 * "All automatic entries are equally outdated." Competitors are using `\b` for this purpose.
 *
 * The term may be split into multiple segments ("Deep Flywheel" will be split into "Deep"+"Flywheel"), so they are not compared.
 * Instead of requiring the content of a segment, it requires that the **starting point of the matching segment is at a certain word, and the ending point is at a certain word**.
 * No matter how the segmentation granularity changes, it cannot be hit unless it is truncated from within a word.
 */
export function countDictionaryHits(text: string, terms: readonly string[]): Map<string, number> {
  return countHits(
    text,
    terms,
    (normalized) => segmenterBoundaries(normalized) ?? fallbackBoundaries(normalized),
  );
}

function countHits(
  text: string,
  terms: readonly string[],
  boundaries: (normalized: string) => Boundaries,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (!text.trim() || terms.length === 0) return counts;

  const normalized = text.normalize('NFKC');
  const { starts, ends } = boundaries(normalized);
  if (starts.length === 0) return counts;

  for (const term of terms) {
    const normalizedTerm = term.normalize('NFKC').trim();
    if (!normalizedTerm) continue;
    const lowered = normalizedTerm.toLowerCase();
    const length = normalizedTerm.length;

    let hits = 0;
    for (const start of starts) {
      const end = start + length;
      if (end > normalized.length || !ends.has(end)) continue;
      if (normalized.slice(start, end).toLowerCase() === lowered) hits += 1;
    }
    if (hits > 0) counts.set(term, hits);
  }

  return counts;
}

/**
 * Apply hits a keyboard already counted (Android and HarmonyOS IME usage lines): each word adds its count to the live
 * entry with the same normalized form. Words without a live entry are ignored. Returns `null` when nothing matched.
 */
export function noteDictionaryWordUsage(
  rows: readonly DictionaryEntry[],
  hits: readonly { readonly word: string; readonly count: number }[],
  usedAtIso: string,
): DictionaryEntry[] | null {
  const counts = new Map<string, number>();
  for (const hit of hits) {
    if (!Number.isInteger(hit.count) || hit.count <= 0) continue;
    const key = normalizeDictionaryWord(hit.word);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + hit.count);
  }
  if (counts.size === 0) return null;
  let changed = false;
  const next = rows.map((entry) => {
    if (entry.deletedAt !== null) return entry;
    const count = counts.get(normalizeDictionaryWord(entry.word));
    if (count === undefined) return entry;
    changed = true;
    const lastUsedAt =
      entry.lastUsedAt !== null && Date.parse(entry.lastUsedAt) > Date.parse(usedAtIso)
        ? entry.lastUsedAt
        : usedAtIso;
    return { ...entry, frequencyUsed: entry.frequencyUsed + count, lastUsedAt, revision: null };
  });
  return changed ? next : null;
}

/**
 * Record the terms that are actually used in the final draft. This is the sorting fuel: without it, the recently used classification and
 * The number of uses is always the initial value, and sorting simply rearranges the default values.
 *
 * Return `null` instead of an equivalent copy when no hits are found—allowing the caller to skip writing to disk and state updates.
 * No need to try again.
 */
export function noteDictionaryUsage(
  rows: readonly DictionaryEntry[],
  text: string,
  nowMs: number = Date.now(),
): DictionaryEntry[] | null {
  const live = liveDictionaryEntries(rows);
  if (live.length === 0) return null;

  const hits = countDictionaryHits(
    text,
    live.map((entry) => entry.word),
  );
  if (hits.size === 0) return null;

  const stamp = new Date(nowMs).toISOString();
  return rows.map((entry) => {
    const hit = entry.deletedAt === null ? hits.get(entry.word) : undefined;
    return hit === undefined
      ? entry
      : { ...entry, frequencyUsed: entry.frequencyUsed + hit, lastUsedAt: stamp, revision: null };
  });
}
