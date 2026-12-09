/**
 * Undo / redo of the latest voice keyboard write (as in Typeless): one level only, for whatever the latest
 * dictation, translation or command run wrote into the host. A dictation or translation inserts text (`recorded`
 * with an empty `removed`); a command replaces its material (a selection or a rewrite range) with the result, so
 * undo puts the material back.
 *
 * Port of Android `PressayDictationUndo`. It never searches the host or moves the cursor: undo acts only while the
 * text right before the cursor is still exactly what the run wrote and nothing is selected; redo acts only while the
 * text before the cursor is what undo left. Any mismatch means the host changed, so the state is dropped and the host
 * is left alone. The controller clears it on any key, a new run, and a new host session.
 */

/** Context kept before the run's text to tell whether the host changed between undo and redo. */
export const ANCHOR_CHARS = 64;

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
  private anchor = '';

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
  }

  /** Returns whether there was anything to drop, so the caller republishes the model only on a change. */
  clear(): boolean {
    const had = this.inserted !== null;
    this.inserted = null;
    this.removed = '';
    this.undone = false;
    this.anchor = '';
    return had;
  }

  /** How many UTF-16 units before the cursor undo needs to read. */
  undoWindow(): number {
    return (this.inserted?.length ?? 0) + ANCHOR_CHARS;
  }

  /** How many UTF-16 units before the cursor redo needs to read. */
  redoWindow(): number {
    return this.removed.length + ANCHOR_CHARS;
  }

  /** The step that takes the host back, or null when the host no longer matches (state dropped). */
  undo(before: string | null, hasSelection: boolean): UndoStep | null {
    const written = this.inserted;
    if (written === null) return null;
    if (this.undone || hasSelection || before === null || !before.endsWith(written)) {
      this.clear();
      return null;
    }
    this.undone = true;
    this.anchor = before.slice(0, before.length - written.length).slice(-ANCHOR_CHARS);
    return { delete: written.length, write: this.removed };
  }

  /** `before` is read with `redoWindow()`. The step that writes the run's text again, or null (state dropped). */
  redo(before: string | null, hasSelection: boolean): UndoStep | null {
    const written = this.inserted;
    if (written === null) return null;
    if (!this.undone || hasSelection || before !== this.anchor + this.removed) {
      this.clear();
      return null;
    }
    this.undone = false;
    this.anchor = '';
    return { delete: this.removed.length, write: written };
  }
}
