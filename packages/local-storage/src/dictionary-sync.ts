import {
  enforceDictionaryCapacity,
  mergeDictionaryEntry,
  normalizeDictionaryWord,
  sameDictionaryContent,
  type DictionaryEntry,
  type DictionaryFile,
  type DictionaryPull,
} from '@pressay/contracts';

export interface DictionaryMergeResult {
  /** Combined local copy (including tombstone and new cursor), with identical folding, capacity trimming, and tombstone recycling. */
  readonly file: DictionaryFile;
  /** Dirty lines: All lines that need to be pushed. */
  readonly push: DictionaryEntry[];
}

/**
 * Merge dirty entries against the server copy and reconcile missing clean entries
 * only on a full pull. Fold duplicate words into the oldest ID and send tombstones
 * for duplicates and evictions so a later pull cannot revive them.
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
      if (
        extra.lastUsedAt &&
        (!lastUsedAt || Date.parse(extra.lastUsedAt) > Date.parse(lastUsedAt))
      ) {
        lastUsedAt = extra.lastUsedAt;
      }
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
