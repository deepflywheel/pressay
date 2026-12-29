// Some accessibility providers expose preedit text without a marked range.
// Only suspect newly introduced, syllable-separated pinyin. An apostrophe
// alone (O'Connor, don't) or a name already in the context is not evidence.
const syllable =
  /^(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcswy])?(?:a|ai|an|ang|ao|e|ei|en|eng|er|i|ia|ian|iang|iao|ie|in|ing|iong|iu|o|ong|ou|u|ua|uai|uan|uang|ue|ui|un|uo|[üv](?:e|an|n)?)$/iu;

function segmentedPinyin(text: string): string[] {
  const tokens = text.match(/[a-zü]+(?:['’ʼ＇][a-zü]+)*/giu) ?? [];
  return tokens.filter(
    (token) =>
      /['’ʼ＇]/u.test(token) && token.split(/['’ʼ＇]/u).every((part) => syllable.test(part)),
  );
}

export function hasNewDictionaryPreedit(before: string, after: string): boolean {
  const candidates = segmentedPinyin(after);
  if (!candidates.length) return false;
  const counts = new Map<string, number>();
  for (const token of segmentedPinyin(before)) counts.set(token, (counts.get(token) ?? 0) + 1);
  for (const token of candidates) {
    const remaining = counts.get(token) ?? 0;
    if (!remaining) return true;
    counts.set(token, remaining - 1);
  }
  return false;
}
