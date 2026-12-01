/**
 * The sole criterion for which items to retranslate in this round.
 *
 * This file is separate so that it can be directly called by tests: The criteria are kept in generate-localizations.mjs.
 * It can only be verified by running the real model once, so in practice, no one verifies it—and once this criterion fails,
 * The symptoms are manually corrected and silently erased; no test case will turn red.
 */

export function hasBothLanguages(row) {
  return (
    typeof row?.en === 'string' &&
    row.en.trim().length > 0 &&
    typeof row?.zhHant === 'string' &&
    row.zhHant.trim().length > 0
  );
}

/**
 * @param sources All Simplified Chinese source strings currently in the codebase.
 * @param existing The existing catalog, shaped as `{source: {en, zhHant, reviewed?}}`.
 * @param refreshUnreviewed Set true to retranslate unreviewed entries. Reviewed entries are always retained.
 * @returns `{keep, pending}`, where keep is the unchanged catalog and pending contains source strings to translate.
 */
export function planTranslationWork(sources, existing, { refreshUnreviewed = false } = {}) {
  const keep = {};
  const pending = [];
  for (const source of sources) {
    const row = existing[source];
    const usable = hasBothLanguages(row);
    // Reviewed translations can only be revised by another person: `--refresh` and should not be overwritten.
    if (usable && (row.reviewed === true || !refreshUnreviewed)) keep[source] = row;
    else pending.push(source);
  }
  return { keep, pending };
}
