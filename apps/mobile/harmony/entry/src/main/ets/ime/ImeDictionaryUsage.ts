/**
 * Dictionary usage statistics for delivered runs (port of Android `PressayDictionaryUsage`): counts how often each
 * injected vocabulary term occurs in the delivered text and turns the hits into one `use` line of the keyboard
 * dictionary log (`dictionary.keyboard.jsonl`, storage `DICTIONARY_USED_LINE_SCHEMA`). The main app merges the line
 * into `frequencyUsed` / `lastUsedAt`.
 *
 * Hit counting is the shared fallback of `countDictionaryHitsWithoutSegmenter` (contracts `dictionary.ts`): a term
 * hits only where it starts at a word unit and ends at one. Each Han / Hiragana / Katakana character is one unit;
 * any other run of letters, digits and marks is one unit. The ArkTS runtime has no `Intl.Segmenter`, so the fallback
 * is the only rule here.
 *
 * The delivered text itself is never written: only the matched terms and their counts.
 */

const WORD_UNIT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+/gu;

const ID_MAX_LENGTH = 64;
const WORD_MAX_LENGTH = 100;
const WORDS_MAX = 200;
const COUNT_MAX = 1000;
const RECORDED_LIMIT = 64;

/** Occurrences of each term in `text`; only terms with at least one hit, keyed by the term as given. */
export function countDictionaryHits(text: string, terms: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  if (!text.trim() || terms.length === 0) return counts;
  const normalized = text.normalize('NFKC');
  const starts: number[] = [];
  const ends = new Set<number>();
  const pattern = new RegExp(WORD_UNIT.source, WORD_UNIT.flags);
  let match = pattern.exec(normalized);
  while (match !== null) {
    starts.push(match.index);
    ends.add(match.index + match[0].length);
    match = pattern.exec(normalized);
  }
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

export class DictionaryUsage {
  /** Task IDs that already produced a line in this process: a second delivery callback writes nothing. */
  private readonly recorded = new Set<string>();

  /**
   * The `use` line for task `id` whose delivered text is `text`, or null when nothing hit, the ID is invalid, or a
   * line was already produced for this ID. Marks the ID as recorded only when a line is returned.
   */
  line(id: string, text: string, terms: readonly string[], usedAtIso: string): string | null {
    if (!id || id.length > ID_MAX_LENGTH || this.recorded.has(id)) return null;
    const words: { word: string; count: number }[] = [];
    for (const [word, count] of countDictionaryHits(text, terms)) {
      if (words.length >= WORDS_MAX) break;
      if (!word || word.length > WORD_MAX_LENGTH) continue;
      words.push({ word, count: Math.min(count, COUNT_MAX) });
    }
    if (words.length === 0) return null;
    this.recorded.add(id);
    while (this.recorded.size > RECORDED_LIMIT) {
      const oldest = this.recorded.values().next().value as string;
      this.recorded.delete(oldest);
    }
    return JSON.stringify({ op: 'use', id, words, usedAt: usedAtIso });
  }

  /** Drop the recorded IDs (account change): they belong to the previous account's runs. */
  clear(): void {
    this.recorded.clear();
  }
}
