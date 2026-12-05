/**
 * Dictionary observation window, pure logic (port of Android `PressayDictionaryObservation`): windowed snapshot,
 * end judgment and the "large modification" criterion. No InputClient, no network.
 *
 * The text read here only lives in this object: never saved to disk, logged, or sent across processes.
 */

export type ObservationOutcome = 'not_modified' | 'large_modify' | 'upload';

export const OBSERVATION_IDLE_MS = 15_000;
export const OBSERVATION_POLL_MS = 400;
/** The host updates the field asynchronously after a write: read again only after this delay. */
export const OBSERVATION_OPEN_DELAY_MS = 200;
/** Each of the three parts (before / selection / after) holds at most 5000 UTF-16 units. */
const SIDE_LIMIT = 5000;
export const OBSERVATION_MAX_FIELD_LENGTH = 15_000;
const SAMPLE_LENGTH = 1000;
const LAYOUT_CHARACTERS = /[\r\n\u200b-\u200f\ufeff]/g;

export class DictionaryObservation {
  lastContent: string;
  lastEditAtMs: number;

  private constructor(
    readonly insertedText: string,
    /** Snapshot of the field when the window opened, with the inserted text in it. */
    readonly fullFieldBefore: string,
    openedAtMs: number,
  ) {
    this.lastContent = fullFieldBefore;
    this.lastEditAtMs = openedAtMs;
  }

  /** Window opening condition: the snapshot contains the inserted text and is not too long. */
  static open(
    insertedText: string,
    fullField: string,
    nowMs: number,
  ): DictionaryObservation | null {
    if (
      !insertedText ||
      fullField.length > OBSERVATION_MAX_FIELD_LENGTH ||
      !containsInserted(fullField, insertedText)
    )
      return null;
    return new DictionaryObservation(insertedText, fullField, nowMs);
  }

  /** A new poll; a change resets the idle timer. Returns whether the field has been idle long enough. */
  observe(content: string, nowMs: number): boolean {
    if (content !== this.lastContent) {
      this.lastContent = content;
      this.lastEditAtMs = nowMs;
    }
    return nowMs - this.lastEditAtMs >= OBSERVATION_IDLE_MS;
  }

  outcome(): ObservationOutcome {
    const after = this.lastContent;
    if (!after || containsInserted(after, this.insertedText)) return 'not_modified';
    return isLargeModify(this.fullFieldBefore, after) ? 'large_modify' : 'upload';
  }
}

/**
 * Field snapshot from the text before the cursor, the selection and the text after it, each clipped to 5000
 * units without splitting a surrogate pair. Null when the selection is over the limit (the window then ends).
 */
export function observationSnapshot(
  before: string,
  selected: string,
  after: string,
): string | null {
  if (selected.length > SIDE_LIMIT) return null;
  const clip = (text: string, suffix: boolean): string => {
    let start = suffix ? Math.max(0, text.length - SIDE_LIMIT) : 0;
    let end = suffix ? text.length : Math.min(text.length, SIDE_LIMIT);
    if (start < end && isLowSurrogate(text.charCodeAt(start))) start++;
    if (end > start && isHighSurrogate(text.charCodeAt(end - 1))) end--;
    return text.substring(start, end);
  };
  return clip(before, true) + selected + clip(after, false);
}

/**
 * Whether the snapshot still contains the inserted text, ignoring line breaks and zero-width characters (hosts
 * re-split paragraphs or add markers; those are not the user's edits).
 */
export function containsInserted(content: string, insertedText: string): boolean {
  return content
    .replace(LAYOUT_CHARACTERS, '')
    .includes(insertedText.replace(LAYOUT_CHARACTERS, ''));
}

/**
 * Large modification: the new text is under 20% of the original, more than half of the original was removed,
 * or the change exceeds twice the original; measured on the first 1000 characters with an LCS diff.
 */
export function isLargeModify(original: string, current: string): boolean {
  const a = normalize(original);
  const b = normalize(current);
  const common = lcsLength(a, b);
  const removed = a.length - common;
  const added = b.length - common;
  const changed = added + removed;
  const baseline = a.length;
  return (
    current.length < original.length * 0.2 || removed > baseline * 0.5 || changed > baseline * 2
  );
}

function normalize(text: string): string {
  return text.slice(0, SAMPLE_LENGTH).replace(LAYOUT_CHARACTERS, '');
}

function lcsLength(a: string, b: string): number {
  if (!a || !b) return 0;
  let previous = new Array<number>(b.length + 1).fill(0);
  let current = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      current[j] =
        a.charCodeAt(i - 1) === b.charCodeAt(j - 1)
          ? previous[j - 1] + 1
          : Math.max(previous[j], current[j - 1]);
    }
    const swap = previous;
    previous = current;
    current = swap;
    current.fill(0);
  }
  return previous[b.length];
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
