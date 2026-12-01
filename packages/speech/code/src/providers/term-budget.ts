/**
 * provider budget terms.
 *
 * The dictionary will automatically expand starting from 0.8, and the capabilities of each vendor's hot word channel are completely different: encoding hot words into
 * The provider of the connection address or escape payload. If the vocabulary is large, it will exceed the maximum number of items and the maximum total length of the channel—that’s the connection.
 * Direct failure, not recognition degradation. Therefore, the trimming must occur at the unique point of the Adapter, desktop and mobile.
 * Insurmountable.
 *
 * For extremely long entries, **the entire entry should be discarded instead of truncated**: Truncating would change "DeepFlywheel Analytics" to
 * "DeepFlywheel Analyt" and let the model be output with this misspelling. It's worse than not injecting anything.
 */

export interface TermBudget {
  /** Maximum number of injections. */
  readonly maxTerms: number;
  /** Maximum number of characters per item; if exceeded, the entire item is discarded. */
  readonly maxTermLength: number;
  /** Upper limit of the total **cost** of all items, where the unit is determined by `measure`. */
  readonly maxTotalChars: number;
  /**
   * How is a term billed?
   *
   * `chars` is the number of characters; `url-encoded` is the length of it **after concatenating with the query string**. Both are approximately for ASCII.
   * Equal, the difference in Chinese is nine times: A Chinese character is percent-encoded into `%E4%B8%AD`, which consists of 9 characters. By character.
   * Therefore, the billing budget only holds true for English dictionaries, and the reason for the existence of the budget is precisely to prevent URLs from becoming too large.
   */
  readonly measure?: 'chars' | 'url-encoded';
}

/** The context of Soniox is much more lenient in the handshake JSON, but it still shouldn't be infinitely long. */
export const SONIOX_TERM_BUDGET: TermBudget = {
  maxTerms: 200,
  maxTermLength: 80,
  maxTotalChars: 8_000,
};

/** Bailian’s vocabulary is a weighted word list, continuing with the existing upper limit of 2,000 words and word form validation. */
export const BAILIAN_TERM_BUDGET: TermBudget = {
  maxTerms: 2_000,
  maxTermLength: 80,
  maxTotalChars: 40_000,
};

export interface TermBudgetResult {
  /** Actual issued terms, maintaining the priority order given by the caller. */
  readonly terms: string[];
  /** Number of discarded items. Used only for counting purposes in diagnostics; the caller should not record the form of the word. */
  readonly dropped: number;
}

/**
 * Budget-based trimming of the dictionary. The input must be sorted by injection priority—this function only performs truncation, not sorting.
 */
export function applyTermBudget(terms: readonly string[], budget: TermBudget): TermBudgetResult {
  // The actual overhead of the entry in the channel. `+ 3` represents the length of the quoted and comma-encoded string in the JSON array.
  // One hundred items equal 300 characters, and the budget that isn't included will be systematically underestimated.
  const costOf = (term: string): number =>
    budget.measure === 'url-encoded' ? encodeURIComponent(term).length + 3 : term.length;

  const seen = new Set<string>();
  const kept: string[] = [];
  let totalCost = 0;
  let dropped = 0;

  for (const raw of terms) {
    const term = raw.trim();
    if (!term) continue;

    // Normalization and deduplication: At the word level, the data has already been normalized once. Here, only duplicates in the existing data are removed.
    const key = term.normalize('NFKC').toLowerCase();
    if (seen.has(key)) continue;

    if (term.length > budget.maxTermLength) {
      dropped += 1;
      continue;
    }
    if (kept.length >= budget.maxTerms || totalCost + costOf(term) > budget.maxTotalChars) {
      dropped += 1;
      continue;
    }

    seen.add(key);
    kept.push(term);
    totalCost += costOf(term);
  }

  return { terms: kept, dropped };
}
