/**
 * Rewrite range rules (Android `PressayRewriteRangePolicy`, iOS `PressayRewriteRangePolicy`).
 *
 * Holding "Help me write" and releasing on a block freezes one range of the host field as the command material.
 * `all` is everything the host exposes around the cursor; `paragraph` is the line the cursor (or selection) is on,
 * from just after the previous line break to just before the next one, line breaks left in place.
 * A blank range is no material. Write-back recomputes the same scope and replaces only an identical text.
 */
export type RewriteScope = 'all' | 'paragraph';

export interface RewriteRange {
  /** The whole range: the frozen material. */
  readonly text: string;
  /** UTF-16 units of the range before the selection start (the cursor when nothing is selected). */
  readonly before: number;
  /** UTF-16 units of the range after the selection end. */
  readonly after: number;
}

/** Local read bound per side of the cursor; the material limit itself is enforced by the commands contract. */
export const REWRITE_CONTEXT_LIMIT = 50_000;

/** Edit layout preview bound (Android `PressayRewriteRangePolicy.PREVIEW_LIMIT`). */
export const REWRITE_PREVIEW_LIMIT = 10_000;

/** Head of the material for the edit layout preview, without splitting a surrogate pair. */
export function rewritePreview(material: string): string {
  if (material.length <= REWRITE_PREVIEW_LIMIT) return material;
  const last = material.charCodeAt(REWRITE_PREVIEW_LIMIT - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? REWRITE_PREVIEW_LIMIT - 1 : REWRITE_PREVIEW_LIMIT;
  return material.slice(0, end);
}

export function rewriteScopeOf(value: string): RewriteScope | null {
  return value === 'all' || value === 'paragraph' ? value : null;
}

function isLineBreak(char: string): boolean {
  return char === '\n' || char === '\r' || char === '\u2029';
}

export function rewriteRange(
  scope: RewriteScope,
  before: string,
  selected: string,
  after: string,
): RewriteRange | null {
  let head = before;
  let tail = after;
  if (scope === 'paragraph') {
    let start = before.length;
    while (start > 0 && !isLineBreak(before.charAt(start - 1))) start -= 1;
    head = before.slice(start);
    let end = 0;
    while (end < after.length && !isLineBreak(after.charAt(end))) end += 1;
    tail = after.slice(0, end);
  }
  const text = head + selected + tail;
  if (text.trim().length === 0) return null;
  return { text, before: head.length, after: tail.length };
}
