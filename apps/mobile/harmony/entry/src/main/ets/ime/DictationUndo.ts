/**
 * Undo / redo of the latest voice keyboard write (as in Typeless): one level only, for whatever the latest
 * dictation, translation or command run wrote into the host. A dictation or translation inserts text (`recorded`
 * with an empty `removed`); a command replaces its material (a selection or a rewrite range) with the result, so
 * undo puts the material back.
 *
 * Port of Android `PressayDictationUndo`. It never searches the host or moves the cursor: undo acts only while the
 * text right before the cursor is still what the run wrote and nothing is selected; redo acts only while the text
 * before the cursor is what undo left. Any mismatch means the host changed, so the state is dropped and the host is
 * left alone. The controller clears it on any key, a new run, and a new host session.
 *
 * The comparison ignores whitespace (`landed`): rich editors store line breaks their own way, so the text read back
 * differs from the text written in its whitespace only. The step deletes what the host actually holds, not the
 * length of what was written.
 */

/** Context kept before the run's text to tell whether the host changed between undo and redo. */
export const ANCHOR_CHARS = 64;

/** Read bound per comparison; a longer write is compared as far as the host returns. */
const WINDOW_LIMIT = 50000;

/** Room for the whitespace a host adds around line breaks, on top of the text itself. */
function readWindow(length: number): number {
  return Math.min(WINDOW_LIMIT, length * 4 + 1024 + ANCHOR_CHARS);
}

/** Whitespace as hosts store it: the Unicode kind plus the zero-width space rich editors pad lines with. */
function isBlank(char: string): boolean {
  return /\s/.test(char) || char.charCodeAt(0) === 0x200b;
}

function withoutBlanks(text: string): string {
  let kept = '';
  for (let index = 0; index < text.length; index += 1) {
    if (!isBlank(text[index])) kept += text[index];
  }
  return kept;
}

/**
 * How many UTF-16 units at the end of `host` hold `written`, comparing everything but whitespace; null when `host`
 * does not end with it. Whitespace inside may differ freely. At the edges the host may hold less or more whitespace
 * only where `written` has some: a text that ends in a letter must end the host too.
 */
export function landed(host: string, written: string): number | null {
  if (withoutBlanks(written).length === 0) return host.endsWith(written) ? written.length : null;
  let h = host.length;
  let w = written.length;
  const trailing = isBlank(written[w - 1]);
  let matched = false;
  for (;;) {
    while (w > 0 && isBlank(written[w - 1])) w -= 1;
    if (w === 0) break;
    if (matched || trailing) {
      while (h > 0 && isBlank(host[h - 1])) h -= 1;
    }
    if (h === 0 || host[h - 1] !== written[w - 1]) return null;
    h -= 1;
    w -= 1;
    matched = true;
  }
  // Leading whitespace of the write: take back at most as much as was written.
  let leading = 0;
  while (isBlank(written[leading])) leading += 1;
  while (leading > 0 && h > 0 && isBlank(host[h - 1])) {
    h -= 1;
    leading -= 1;
  }
  return host.length - h;
}

/** Lengths of the runs of line feeds in `text`, in order. */
function breakRuns(text: string): number[] {
  const runs: number[] = [];
  const pattern = /\n+/g;
  let match = pattern.exec(text);
  while (match !== null) {
    runs.push(match[0].length);
    match = pattern.exec(text);
  }
  return runs;
}

/**
 * How many line feeds the host reads back for each one written: `held` is what the host holds of `written`. 1 when
 * the write has no line feed or the host's runs are not the same whole multiple of the written ones.
 */
export function breakScale(held: string, written: string): number {
  const wrote = breakRuns(written);
  const holds = breakRuns(held);
  if (wrote.length === 0 || wrote.length !== holds.length || holds[0] % wrote[0] !== 0) return 1;
  const scale = holds[0] / wrote[0];
  if (scale <= 1) return 1;
  for (let index = 0; index < wrote.length; index += 1) {
    if (holds[index] !== wrote[index] * scale) return 1;
  }
  return scale;
}

/** `text` as read from a host that reports `scale` line feeds per one written, turned back into what to write. */
export function unscaled(text: string, scale: number): string {
  if (scale <= 1) return text;
  return text.replace(/\n+/g, (run: string): string =>
    '\n'.repeat(run.length % scale === 0 ? run.length / scale : run.length),
  );
}

export type VoiceEdit = 'undo' | 'redo';

/** Delete `delete` UTF-16 units right before the cursor, then write `write` at it (empty: nothing to write). */
export interface UndoStep {
  readonly delete: number;
  readonly write: string;
}

export class DictationUndo {
  /** What the run wrote; it ends right before the cursor while undo is offered. */
  private inserted: string | null = null;
  /** What the run's write replaced (empty for an insert); it ends right before the cursor once undone. */
  private removed = '';
  private undone = false;
  /** The text before the run's text when undo ran (at most `ANCHOR_CHARS` characters). */
  private anchor = '';
  /** Whether `anchor` is everything before the run's text, back to the start of the field. */
  private anchorAtStart = false;

  /** The model field `voiceEdit`. */
  get edit(): VoiceEdit | null {
    if (this.inserted === null) return null;
    return this.undone ? 'redo' : 'undo';
  }

  /** A run wrote `inserted`, replacing `removed` (empty for an insert); the cursor sits right after `inserted`. */
  recorded(inserted: string, removed = ''): void {
    if (!inserted) {
      this.clear();
      return;
    }
    this.inserted = inserted;
    this.removed = removed;
    this.undone = false;
    this.anchor = '';
    this.anchorAtStart = false;
  }

  /** Returns whether there was anything to drop, so the caller republishes the model only on a change. */
  clear(): boolean {
    const had = this.inserted !== null;
    this.inserted = null;
    this.removed = '';
    this.undone = false;
    this.anchor = '';
    this.anchorAtStart = false;
    return had;
  }

  /** How many UTF-16 units before the cursor undo needs to read. */
  undoWindow(): number {
    return readWindow(this.inserted?.length ?? 0);
  }

  /** How many UTF-16 units before the cursor redo needs to read. */
  redoWindow(): number {
    return readWindow(this.removed.length);
  }

  /** The step that takes the host back, or null when the host no longer matches (state dropped). */
  undo(before: string | null, hasSelection: boolean): UndoStep | null {
    const written = this.inserted;
    if (written === null) return null;
    const held = this.undone || hasSelection || before === null ? null : landed(before, written);
    if (before === null || held === null) {
      this.clear();
      return null;
    }
    this.undone = true;
    const context = before.slice(0, before.length - held);
    this.anchor = context.slice(-ANCHOR_CHARS);
    this.anchorAtStart = context.length < ANCHOR_CHARS;
    // The material was read from the same host, so it carries the host's line breaks: write it back in ours.
    return {
      delete: held,
      write: unscaled(this.removed, breakScale(before.slice(before.length - held), written)),
    };
  }

  /** `before` is read with `redoWindow()`. The step that writes the run's text again, or null (state dropped). */
  redo(before: string | null, hasSelection: boolean): UndoStep | null {
    const written = this.inserted;
    if (written === null) return null;
    const current = before ?? '';
    const held = !this.undone || hasSelection ? null : landed(current, this.removed);
    if (held === null || !this.anchored(current.slice(0, current.length - held))) {
      this.clear();
      return null;
    }
    this.undone = false;
    this.anchor = '';
    this.anchorAtStart = false;
    return { delete: held, write: written };
  }

  /** Whether `context`, the text before what undo put back, is still what undo saw there (whitespace aside). */
  private anchored(context: string): boolean {
    const seen = withoutBlanks(context);
    const kept = withoutBlanks(this.anchor);
    return this.anchorAtStart ? seen === kept : seen.endsWith(kept);
  }
}
