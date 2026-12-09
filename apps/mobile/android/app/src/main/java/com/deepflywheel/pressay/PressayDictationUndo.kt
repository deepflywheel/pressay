package com.deepflywheel.pressay

/**
 * One undo / redo step at the host cursor: delete [delete] UTF-16 units right before the cursor, then write [write]
 * (empty for a plain insert being undone).
 */
internal data class PressayUndoStep(val delete: Int, val write: String)

/**
 * Undo / redo of the latest voice keyboard write (as in Typeless): one level only, for whatever the latest dictation,
 * translation or command run wrote into the host. A dictation or translation inserts text ([recorded] with an empty
 * `removed`); a command replaces its material (a selection or a rewrite range) with the result, so undo puts the
 * material back.
 *
 * It is stricter than Typeless: it never searches the host or moves the cursor. Undo acts only when the text right
 * before the cursor is still exactly what the run wrote and nothing is selected; redo acts only when the text before
 * the cursor is what undo left. Any mismatch means the host changed, so the state is dropped and the host is left
 * alone. The service clears the state on any key, a new run, and a new host session.
 *
 * Mirrors the PressayDictationUndo struct in ios/Shared/PressayMobileSemantics.swift and
 * harmony/entry/src/main/ets/ime/DictationUndo.ts.
 */
internal class PressayDictationUndo {
  /** What the run wrote; it ends right before the cursor while undo is offered. */
  private var inserted: String? = null

  /** What the run's write replaced (empty for an insert); it ends right before the cursor once undone. */
  private var removed = ""
  private var undone = false

  /** The text before [removed] once undo ran (at most [ANCHOR_CHARS] characters). */
  private var anchor = ""

  /** The model field `voiceEdit`: `undo`, `redo`, or null (nothing to undo). */
  val edit: String?
    get() = when {
      inserted == null -> null
      undone -> "redo"
      else -> "undo"
    }

  /**
   * A run wrote [inserted] into the host, replacing [removed] (empty for a dictation or translation insert); the
   * cursor now sits right after [inserted]. It replaces whatever came before.
   */
  fun recorded(inserted: String, removed: String = "") {
    if (inserted.isEmpty()) {
      clear()
      return
    }
    this.inserted = inserted
    this.removed = removed
    undone = false
    anchor = ""
  }

  /** Returns whether there was anything to drop, so the caller republishes the model only on a change. */
  fun clear(): Boolean {
    val had = inserted != null
    inserted = null
    removed = ""
    undone = false
    anchor = ""
    return had
  }

  /** How many characters before the cursor undo needs to read. */
  fun undoWindow(): Int = (inserted?.length ?: 0) + ANCHOR_CHARS

  /** How many characters before the cursor redo needs to read. */
  fun redoWindow(): Int = removed.length + ANCHOR_CHARS

  /**
   * [before] is the text before the cursor (read with [undoWindow]) and [selected] the current selection.
   * Returns the step that takes the host back, or null when the host no longer matches (state dropped).
   */
  fun undo(before: CharSequence?, selected: CharSequence?): PressayUndoStep? {
    val written = inserted ?: return null
    val current = before?.toString()
    if (undone || !selected.isNullOrEmpty() || current == null || !current.endsWith(written)) {
      clear()
      return null
    }
    undone = true
    anchor = current.substring(0, current.length - written.length).takeLast(ANCHOR_CHARS)
    return PressayUndoStep(written.length, removed)
  }

  /**
   * [before] is the text before the cursor read with [redoWindow]. Returns the step that writes the run's text again,
   * or null when the host changed since undo (state dropped).
   */
  fun redo(before: CharSequence?, selected: CharSequence?): PressayUndoStep? {
    val written = inserted ?: return null
    if (!undone || !selected.isNullOrEmpty() || before?.toString() != anchor + removed) {
      clear()
      return null
    }
    undone = false
    anchor = ""
    return PressayUndoStep(removed.length, written)
  }

  companion object {
    /** Context kept before the run's text to tell whether the host changed between undo and redo. */
    const val ANCHOR_CHARS = 64
  }
}
