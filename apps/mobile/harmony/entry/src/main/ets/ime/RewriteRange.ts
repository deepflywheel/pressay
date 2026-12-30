/**
 * Rewrite range rules (Android `PressayRewriteRangePolicy`, iOS `PressayRewriteRangePolicy`).
 *
 * Holding "Help me write" and releasing on a block freezes one range of the host field as the command material.
 * `all` is everything the host exposes around the cursor; `paragraph` is the line the cursor (or selection) is on,
 * from just after the previous line break to just before the next one, line breaks left in place. When that line
 * is blank and nothing is selected, `paragraph` walks back over the blank lines to the last line with text.
 * The material never starts or ends with whitespace: it stays in the host as `lead` and `gap` (whitespace outside a
 * selection only; a selection is always material as a whole).
 * A blank range is no material. Write-back recomputes the same scope and replaces only an identical text.
 */
export type RewriteScope = 'all' | 'paragraph';

export interface RewriteRange {
  /** The frozen material. */
  readonly text: string;
  /** UTF-16 units before the selection start (the cursor when nothing is selected) that the write-back replaces. */
  readonly before: number;
  /** UTF-16 units after the selection end that the write-back replaces. */
  readonly after: number;
  /** Whitespace between the cursor and a material after it; never rewritten. */
  readonly lead: string;
  /** Whitespace (blank lines included) between a material before the cursor and the cursor; never rewritten. */
  readonly gap: string;
}

const WHITESPACE = /\s/;

/** The span head + selected + tail around the cursor, with the whitespace outside the selection split off. */
function trimmed(head: string, selected: string, tail: string): RewriteRange {
  const full = head + selected + tail;
  const selectionStart = head.length;
  const selectionEnd = head.length + selected.length;
  let start = 0;
  while (start < full.length && WHITESPACE.test(full.charAt(start))) start += 1;
  let end = full.length;
  while (end > start && WHITESPACE.test(full.charAt(end - 1))) end -= 1;
  if (selected.length > 0) {
    start = Math.min(start, selectionStart);
    end = Math.max(end, selectionEnd);
  }
  // The replaced span is contiguous around the selection: whitespace between it and the material is rewritten.
  const spanStart = Math.min(start, selectionStart);
  const spanEnd = Math.max(end, selectionEnd);
  return {
    text: full.slice(start, end),
    before: selectionStart - spanStart,
    after: spanEnd - selectionEnd,
    lead: full.slice(spanStart, start),
    gap: full.slice(end, spanEnd),
  };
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
  return char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';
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
  if ((head + selected + tail).trim().length > 0) return trimmed(head, selected, tail);
  if (scope !== 'paragraph' || selected.length > 0) return null;
  // A blank line: from the start of the last line above it with text, up to the cursor.
  let end = before.length;
  while (end > 0 && WHITESPACE.test(before.charAt(end - 1))) end -= 1;
  if (end === 0) return null;
  let start = end;
  while (start > 0 && !isLineBreak(before.charAt(start - 1))) start -= 1;
  return trimmed(before.slice(start), '', '');
}

/** Local editor evidence only. This is never part of a command request. */
export interface RewriteAnchor {
  start: number;
  end: number;
  left: string;
  right: string;
  range: RewriteRange | null;
}

export function rewriteSnapshot(
  scope: RewriteScope,
  start: number,
  end: number,
  before: string,
  selected: string,
  after: string,
): RewriteAnchor | null {
  if (start < before.length || end - start !== selected.length) return null;
  const range = rewriteRange(scope, before, selected, after);
  if (range && range.text.length > REWRITE_PREVIEW_LIMIT) return null;
  if (
    start !== before.length &&
    (scope !== 'paragraph' ||
      !range ||
      !/[\r\n\u2028\u2029]/.test(before.slice(0, before.length - range.before)))
  )
    return null;
  if (
    after.length >= REWRITE_CONTEXT_LIMIT &&
    (scope !== 'paragraph' || !/[\r\n\u2028\u2029]/.test(after))
  )
    return null;
  const left = range ? before.slice(0, before.length - range.before) + range.lead : before;
  const right = range ? range.gap + after.slice(range.after) : after;
  return {
    start,
    end,
    left: left.slice(-REWRITE_CONTEXT_LIMIT),
    right: right.slice(0, REWRITE_CONTEXT_LIMIT),
    range,
  };
}
