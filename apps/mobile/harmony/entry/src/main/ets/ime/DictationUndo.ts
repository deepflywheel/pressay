/**
 * Undo / redo of the latest dictation (voice keyboard, as in Typeless): one level only, for the text the latest
 * dictation or translation run wrote straight into the host.
 *
 * Port of Android `PressayDictationUndo`. It never searches the host or moves the cursor: undo deletes only while
 * the text right before the cursor is still exactly what the run wrote and nothing is selected; redo writes again
 * only while the text before the cursor is what undo left. Any mismatch means the host changed, so the state is
 * dropped and the host is left alone. The controller clears it on any key, a new run, and a new host session.
 */

/** Context kept around the run's text to tell whether the host changed between undo and redo. */
export const ANCHOR_CHARS = 64;

export type VoiceEdit = 'undo' | 'redo';

export class DictationUndo {
  private text: string | null = null;
  private undone = false;
  private anchor = '';

  /** The model field `voiceEdit`. */
  get edit(): VoiceEdit | null {
    if (this.text === null) return null;
    return this.undone ? 'redo' : 'undo';
  }

  recorded(inserted: string): void {
    if (!inserted) {
      this.clear();
      return;
    }
    this.text = inserted;
    this.undone = false;
    this.anchor = '';
  }

  /** Returns whether there was anything to drop, so the caller republishes the model only on a change. */
  clear(): boolean {
    const had = this.text !== null;
    this.text = null;
    this.undone = false;
    this.anchor = '';
    return had;
  }

  /** How many UTF-16 units before the cursor undo needs to read. */
  undoWindow(): number {
    return (this.text?.length ?? 0) + ANCHOR_CHARS;
  }

  /** UTF-16 units to delete before the cursor, or null when the host no longer matches (state dropped). */
  undo(before: string | null, hasSelection: boolean): number | null {
    const inserted = this.text;
    if (inserted === null) return null;
    if (this.undone || hasSelection || before === null || !before.endsWith(inserted)) {
      this.clear();
      return null;
    }
    this.undone = true;
    this.anchor = before.slice(0, before.length - inserted.length).slice(-ANCHOR_CHARS);
    return inserted.length;
  }

  /** `before` is read with ANCHOR_CHARS. The text to write again, or null when the host changed (state dropped). */
  redo(before: string | null, hasSelection: boolean): string | null {
    const inserted = this.text;
    if (inserted === null) return null;
    if (!this.undone || hasSelection || before !== this.anchor) {
      this.clear();
      return null;
    }
    this.undone = false;
    this.anchor = '';
    return inserted;
  }
}
