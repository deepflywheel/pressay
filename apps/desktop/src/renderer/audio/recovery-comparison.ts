import { diffChars } from 'diff';

// Diagnostic only. Bound edit work and never return text or token values.
export function compareRecovery(before: string, after: string) {
  if (!before || !after) return undefined;
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
  const a = normalize(before);
  const b = normalize(after);
  const changed = (pattern: RegExp) => a.match(pattern)?.join('|') !== b.match(pattern)?.join('|');
  const clean = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '');
  const diff = diffChars(clean(a), clean(b), { maxEditLength: 256 });
  if (!diff) return undefined;
  let inserted = 0;
  let deleted = 0;
  let replaced = 0;
  for (let i = 0; i < diff.length; i++) {
    const part = diff[i]!;
    const next = diff[i + 1];
    if (part.removed && next?.added) {
      const common = Math.min(part.count, next.count);
      replaced += common;
      inserted += next.count - common;
      deleted += part.count - common;
      i++;
    } else if (part.added) inserted += part.count;
    else if (part.removed) deleted += part.count;
  }
  return {
    inserted,
    deleted,
    replaced,
    digitsChanged: changed(/\p{N}+/gu),
    negationChanged: changed(/[不没勿别无未非]|\b(?:no|not|never)\b|n['’]t\b/gu),
    timeChanged: changed(
      /\d+:\d+|[零一二三四五六七八九十两\d]+(?:点|时|分|秒)|上午|下午|今天|明天|昨天/gu,
    ),
  };
}
