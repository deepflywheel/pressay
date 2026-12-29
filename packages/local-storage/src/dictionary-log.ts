import { z } from 'zod';

import {
  deleteDictionaryEntries,
  normalizeDictionaryWord,
  noteDictionaryWordUsage,
  observeDictionaryHeardAs,
  upsertDictionaryWord,
  type DictionaryEntry,
} from '@pressay/contracts';

/**
 * Learning and usage log of the mobile keyboard.
 *
 * Keyboard extension and IME add additional writing when words are observed directly in the observation window; `dictionary.json` has only one writer, the host app.
 * So the learned words first fall into the keyboard's own log, and the host app merges them into the dictionary each time it reads them (**dictionary**).
 * Only this implementation exists: writing a set of code on both ends will not cause errors, but it will only result in different representations of the same word on both ends.
 */

export const DICTIONARY_LEARNED_LINE_SCHEMA = z
  .object({
    op: z.literal('learn'),
    /** Keyed-in item identification; if the same word already exists during the host app merging, the existing entry will be used. */
    id: z.string().min(1).max(64),
    word: z.string().min(1).max(80),
    /** The misheard form observed this time (the writing that was replaced in the text). */
    heardAs: z.string().min(1).max(80),
    createdAt: z.string().datetime(),
    previous: z.array(z.string().max(80)).max(3).optional(),
    entryId: z.string().min(1).max(64).optional(),
  })
  .passthrough();
export type DictionaryLearnedLine = z.infer<typeof DICTIONARY_LEARNED_LINE_SCHEMA>;

/**
 * One delivered keyboard task's dictionary hits (Android and HarmonyOS IME). The IME counts the hits against the
 * terms it injected and writes only those words, never the delivered text. The ID is the task's request ID,
 * so the host merges each task at most once.
 */
export const DICTIONARY_USED_LINE_SCHEMA = z
  .object({
    op: z.literal('use'),
    id: z.string().min(1).max(64),
    words: z
      .array(
        z.object({
          word: z.string().min(1).max(100),
          count: z.number().int().positive().max(1_000),
        }),
      )
      .min(1)
      .max(200),
    usedAt: z.string().datetime(),
  })
  .passthrough();
export type DictionaryUsedLine = z.infer<typeof DICTIONARY_USED_LINE_SCHEMA>;

export const DICTIONARY_UNDO_LINE_SCHEMA = z.object({
  op: z.literal('undo'),
  id: z.string().min(1).max(64),
  targets: z.array(z.string().min(1).max(64)).min(1).max(3),
  createdAt: z.string().datetime(),
});

export type DictionaryLogLine =
  | { readonly kind: 'undo'; readonly line: z.infer<typeof DICTIONARY_UNDO_LINE_SCHEMA> }
  | { readonly kind: 'learn'; readonly line: DictionaryLearnedLine }
  | { readonly kind: 'use'; readonly line: DictionaryUsedLine }
  /** Unreadable lines: Retained as is, written back as it was when the keyboard was compressed. */
  | { readonly kind: 'unreadable'; readonly raw: string };

/** Maximum number of lines retained when compressing the keyboard's log; merge idempotency, old lines are discarded without losing facts. */
export const DICTIONARY_LOG_LINE_LIMIT = 200;

/** Line by line analysis; bad lines marked separately to prevent the entire document from failing to be read. */
export function parseDictionaryLog(text: string | null | undefined): DictionaryLogLine[] {
  if (!text) return [];
  const lines: DictionaryLogLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      lines.push({ kind: 'unreadable', raw });
      continue;
    }
    const learned = DICTIONARY_LEARNED_LINE_SCHEMA.safeParse(json);
    if (learned.success) {
      lines.push({ kind: 'learn', line: learned.data });
      continue;
    }
    const undo = DICTIONARY_UNDO_LINE_SCHEMA.safeParse(json);
    if (undo.success) {
      lines.push({ kind: 'undo', line: undo.data });
      continue;
    }
    const used = DICTIONARY_USED_LINE_SCHEMA.safeParse(json);
    if (used.success) {
      lines.push({ kind: 'use', line: used.data });
      continue;
    }
    lines.push({ kind: 'unreadable', raw });
  }
  return lines;
}

export function serializeDictionaryLogLine(line: DictionaryLogLine): string {
  if (line.kind === 'unreadable') return line.raw;
  return JSON.stringify(line.line);
}

/**
 * `dictionary.json` Contains the top-level field with the consumed log line ID.
 *
 * Logs are only written from the keyboard, the host app does not truncate them, and the same line will be read repeatedly; it is impossible to determine from the current state of the dictionary whether this line has been merged.
 * Incomplete: Users have changed the form of the words they have learned. The old forms no longer have entries corresponding to the IDs, nor do they have tombstones. Rereading these old words will create a new entry for them.
 * After the erroneous form is extruded or overwritten by an update from another device, rereading will restore it and dirty the entry.
 * Therefore, each line is merged only once. The IDs of the merged lines are recorded here and will be rewritten along with the entire dictionary.
 */
export const DICTIONARY_LOG_CONSUMED_FIELD = 'keyboardLogConsumed';

/** Read the consumed line ID; if the field is missing or the shape is incorrect, treat it as "no line consumed at all" and return to the previous status criterion. */
export function readDictionaryLogConsumed(file: unknown): string[] {
  if (!file || typeof file !== 'object') return [];
  const value = (file as Record<string, unknown>)[DICTIONARY_LOG_CONSUMED_FIELD];
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * Has the absence of consumption records (old files with missing fields, processes killed before recording to disk) been absorbed by previous merges or subsequent user operations?
 * - The line ID is already the ID of an existing entry: This line has been used to create an entry. Any subsequent changes or deletions will be at the user's discretion and will not be recreated.
 * - Entries with the same word will be deleted after this line: The entries that were learned later have been removed. This learning has been rejected by the user
 *   "Learned words can be deleted on the dictionary page."
 * Resurrected according to the contract only after deletion—deletion is just deletion, not "never learn it again".
 */
function lineSuperseded(rows: readonly DictionaryEntry[], line: DictionaryLearnedLine): boolean {
  if (rows.some((entry) => entry.id === line.id)) return true;
  const key = normalizeDictionaryWord(line.word);
  const learnedAt = Date.parse(line.createdAt);
  return rows.some(
    (entry) =>
      entry.deletedAt !== null &&
      normalizeDictionaryWord(entry.word) === key &&
      Date.parse(entry.deletedAt) >= learnedAt,
  );
}

export interface DictionaryLogApplyResult {
  readonly rows: DictionaryEntry[];
  /** Dictionary entries may change. */
  readonly changed: boolean;
  /** Consumed row id after merging: All existing rows in the log; retained as is if the log is read as empty. */
  readonly consumed: string[];
  /** The consumption records have changed; if either `changed` is true, the caller must record it. */
  readonly consumedChanged: boolean;
}

/**
 * Learn keyboard word log to merge powerfully into dictionary entries: Learn and add words according to the contract (source `learned`) and correct misheard forms.
 * Existing synonyms only correct misheard forms. Merge each line only once: The lines in `consumed` are skipped directly.
 * Other lines merged (or deemed absorbed) and recorded in the consumption record.
 *
 * Consumption records are cut into existing lines in the log: The keyboard-compressed log only discards old lines and does not reuse IDs. Discarded lines will not appear again.
 * Record that the number of log lines should not exceed this limit. If the log is empty (file missing, changed device), it will not be trimmed—an empty log does not indicate that the old lines will not return.
 */
export function applyDictionaryLog(
  rows: readonly DictionaryEntry[],
  log: string | null | undefined,
  consumed: readonly string[] = [],
): DictionaryLogApplyResult {
  let next: DictionaryEntry[] = [...rows];
  let changed = false;
  const seen = new Set(consumed);
  const present: string[] = [];
  const items = parseDictionaryLog(log);
  // An unmerged pair cancels before insertion (and before any capacity eviction).
  const cancelled = new Set(
    items.flatMap((item) => (item.kind === 'undo' ? item.line.targets : [])),
  );
  const learns = new Map<string, DictionaryLearnedLine>();
  for (const item of items) {
    if (item.kind === 'learn') learns.set(item.line.id, item.line);
    if (item.kind === 'unreadable') continue;
    const lineId = item.line.id;
    if (!present.includes(lineId)) present.push(lineId);
    if (seen.has(lineId)) continue;
    seen.add(lineId);
    if (item.kind === 'undo') {
      for (const id of [...item.line.targets].reverse()) {
        const learned = learns.get(id);
        if (!learned || !consumed.includes(id)) continue;
        const row = next.find((r) => r.id === (learned.entryId ?? id));
        if (!row || row.deletedAt !== null || row.word !== learned.word) continue;
        const modifiedAt = new Date(
          Math.max(Date.parse(item.line.createdAt), Date.parse(row.modifiedAt) + 1),
        ).toISOString();
        if (learned.previous) {
          const after = [...learned.previous, learned.heardAs].slice(-3);
          if (JSON.stringify(row.heardAs) !== JSON.stringify(after)) continue;
          next = next.map((r) =>
            r.id === row.id ? { ...r, heardAs: learned.previous!, modifiedAt, revision: null } : r,
          );
        } else {
          if (row.source !== 'learned' || row.createdAt !== learned.createdAt || row.pinned)
            continue;
          next = deleteDictionaryEntries(next, [row.id], modifiedAt);
        }
        changed = true;
      }
      continue;
    }
    if (item.kind === 'learn' && cancelled.has(lineId)) continue;
    if (item.kind === 'use') {
      const used = noteDictionaryWordUsage(next, item.line.words, item.line.usedAt);
      if (used) {
        next = used;
        changed = true;
      }
      continue;
    }
    if (lineSuperseded(next, item.line)) continue;
    {
      const result = upsertDictionaryWord(next, {
        word: item.line.word,
        source: 'learned',
        id: item.line.id,
        nowIso: item.line.createdAt,
      });
      if (result.status === 'invalid' || result.status === 'evicted') continue;
      if (result.status !== 'exists') {
        next = result.rows;
        changed = true;
      }
      const observed = observeDictionaryHeardAs(
        next,
        result.entry.id,
        item.line.heardAs,
        item.line.createdAt,
      );
      if (observed) {
        next = observed;
        changed = true;
      }
    }
  }
  const nextConsumed = present.length > 0 ? present : [...consumed];
  const consumedChanged =
    nextConsumed.length !== consumed.length ||
    nextConsumed.some((id, index) => id !== consumed[index]);
  return { rows: next, changed, consumed: nextConsumed, consumedChanged };
}
