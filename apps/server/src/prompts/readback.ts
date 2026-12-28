import type { DictationContext } from '@pressay/contracts';

// Only ask for a second look in the existing final generation. Never splice a
// screen value into the transcript or promote it to system text.
function sequences(text: string) {
  const normalized = text.normalize('NFKC').replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '');
  const counts = [
    ...normalized.matchAll(/(?<![\d.＋+−-])(\d+)\s*([项条个份件次组套台张本场人例])/gu),
  ];
  const result: { key: string; value: string }[] = [];
  for (let i = 2; i < counts.length; i++) {
    const first = counts[i - 2]!;
    const second = counts[i - 1]!;
    const third = counts[i]!;
    if (first[2] !== second[2] || first[2] !== third[2] || second[1] === third[1]) continue;
    result.push({ key: [first[2], second[1], third[1]].join('/'), value: first[1]! });
  }
  return result;
}

export function readbackCheck(raw: string, context?: DictationContext): boolean {
  if (!context) return false;
  const spoken = sequences(raw).filter(({ value }) => /^1[1-9]\d+$/u.test(value));
  if (!spoken.length) return false;
  // Require two distinct corroborating counts, in order in a single source.
  // A conflicting occurrence in any other field disqualifies the candidate.
  const candidates = new Map<string, string | null>();
  for (const source of [
    context.visibleText,
    context.relatedBefore,
    context.relatedAfter,
    context.input?.before,
    context.input?.selected,
    context.input?.after,
  ]) {
    if (!source) continue;
    for (const { key, value } of sequences(source)) {
      const previous = candidates.get(key);
      candidates.set(key, previous === undefined || previous === value ? value : null);
    }
  }
  return spoken.some(({ key, value }) => candidates.get(key) === value.slice(1));
}
