package com.deepflywheel.pressay

/**
 * Undo / redo of the latest dictation (voice keyboard, as in Typeless): one level only, for the text the latest
 * dictation or translation run wrote straight into the host.
 *
 * It is stricter than Typeless: it never searches the host or moves the cursor. Undo deletes only when the text
 * right before the cursor is still exactly what the run wrote and nothing is selected; redo writes again only when
 * the text before the cursor is what undo left. Any mismatch means the host changed, so the state is dropped and the
 * host is left alone. The service clears the state on any key, a new run, and a new host session.
 *
 * Mirrors ios/PressayKeyboard/DictationUndo.swift and harmony/entry/src/main/ets/ime/DictationUndo.ts.
 */
internal class PressayDictationUndo {
  private var text: String? = null
  private var undone = false

  /** The text before the cursor once undo removed the run's text (at most [ANCHOR_CHARS] characters). */
  private var anchor = ""

  /** The model field `voiceEdit`: `undo`, `redo`, or null (nothing to undo). */
  val edit: String?
    get() = when {
      text == null -> null
      undone -> "redo"
      else -> "undo"
    }

  /** A dictation or translation run wrote [inserted] into the host: it replaces whatever came before. */
  fun recorded(inserted: String) {
    if (inserted.isEmpty()) {
      clear()
      return
    }
    text = inserted
    undone = false
    anchor = ""
  }

  /** Returns whether there was anything to drop, so the caller republishes the model only on a change. */
  fun clear(): Boolean {
    val had = text != null
    text = null
    undone = false
    anchor = ""
    return had
  }

  /** How many characters before the cursor undo needs to read. */
  fun undoWindow(): Int = (text?.length ?: 0) + ANCHOR_CHARS

  /**
   * [before] is the text before the cursor (read with [undoWindow]) and [selected] the current selection.
   * Returns how many UTF-16 units to delete before the cursor, or null when the host no longer matches (state dropped).
   */
  fun undo(before: CharSequence?, selected: CharSequence?): Int? {
    val inserted = text ?: return null
    val current = before?.toString()
    if (undone || !selected.isNullOrEmpty() || current == null || !current.endsWith(inserted)) {
      clear()
      return null
    }
    undone = true
    anchor = current.substring(0, current.length - inserted.length).takeLast(ANCHOR_CHARS)
    return inserted.length
  }

  /**
   * [before] is the text before the cursor read with [ANCHOR_CHARS]. Returns the text to write again at the cursor,
   * or null when the host changed since undo (state dropped).
   */
  fun redo(before: CharSequence?, selected: CharSequence?): String? {
    val inserted = text ?: return null
    if (!undone || !selected.isNullOrEmpty() || before?.toString() != anchor) {
      clear()
      return null
    }
    undone = false
    anchor = ""
    return inserted
  }

  companion object {
    /** Context kept around the run's text to tell whether the host changed between undo and redo. */
    const val ANCHOR_CHARS = 64
  }
}
