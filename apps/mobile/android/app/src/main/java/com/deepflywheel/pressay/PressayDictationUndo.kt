package com.deepflywheel.pressay

/**
 * One undo / redo step at the host cursor: delete [delete] UTF-16 units right before the cursor, then write [write]
 * (empty for a plain insert being undone).
 */
internal data class PressayUndoStep(val delete: Int, val write: String)

/**
 * What [PressayDictationUndo.settle] found: the host reads back [scale] line feeds for each one written, and [step]
 * (null when there is nothing to fix) rewrites the latest write so that it reads back as intended.
 */
internal data class PressaySettled(val scale: Int, val step: PressayUndoStep?)

/**
 * Undo / redo of the latest voice keyboard write (as in Typeless): one level only, for whatever the latest dictation,
 * translation or command run wrote into the host. A dictation or translation inserts text ([recorded] with an empty
 * `removed`); a command replaces its material (a selection or a rewrite range) with the result, so undo puts the
 * material back.
 *
 * It is stricter than Typeless: it never searches the host or moves the cursor. Undo acts only when the text right
 * before the cursor is still what the run wrote and nothing is selected; redo acts only when the text before the
 * cursor is what undo left. Any mismatch means the host changed, so the state is dropped and the host is left alone.
 * The service clears the state on any key, a new run, and a new host session.
 *
 * The comparison ignores whitespace ([landed]): rich editors (the ColorOS Notes web editor) store line breaks their
 * own way, so the text read back differs from the text written in its whitespace only. The step deletes what the host
 * actually holds, not the length of what was written.
 *
 * Mirrors the PressayDictationUndo struct in ios/Shared/PressayMobileSemantics.swift and
 * harmony/entry/src/main/ets/ime/DictationUndo.ts, except for [settle], which only Android has.
 */
internal class PressayDictationUndo {
  /** What the run wrote; it ends right before the cursor while undo is offered. */
  private var inserted: String? = null

  /**
   * What the host should read back for the run's text. It differs from [inserted] in line feeds only, when the
   * write was adapted to a host that reads back several line feeds for each one written ([settle]).
   */
  private var intended = ""

  /** What the run's write replaced (empty for an insert); it ends right before the cursor once undone. */
  private var removed = ""
  private var undone = false

  /** The text before the run's text when undo ran (at most [ANCHOR_CHARS] characters). */
  private var anchor = ""

  /** Whether [anchor] is everything before the run's text, back to the start of the field. */
  private var anchorAtStart = false

  /** Changes whenever a write is recorded or dropped, so a delayed [settle] can tell its write is still the latest. */
  var generation = 0
    private set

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
  fun recorded(inserted: String, removed: String = "", intended: String = inserted) {
    if (inserted.isEmpty()) {
      clear()
      return
    }
    generation++
    this.inserted = inserted
    this.intended = intended
    this.removed = removed
    undone = false
    anchor = ""
    anchorAtStart = false
  }

  /** Returns whether there was anything to drop, so the caller republishes the model only on a change. */
  fun clear(): Boolean {
    val had = inserted != null
    if (had) generation++
    inserted = null
    intended = ""
    removed = ""
    undone = false
    anchor = ""
    anchorAtStart = false
    return had
  }

  /** How many characters before the cursor undo needs to read. */
  fun undoWindow(): Int = window(inserted?.length ?: 0)

  /** How many characters before the cursor redo needs to read. */
  fun redoWindow(): Int = window(removed.length)

  /**
   * [before] is the text before the cursor (read with [undoWindow]) and [selected] the current selection.
   * Returns the step that takes the host back, or null when the host no longer matches (state dropped).
   */
  fun undo(before: CharSequence?, selected: CharSequence?): PressayUndoStep? {
    val written = inserted ?: return null
    val current = before?.toString()
    val held = if (undone || !selected.isNullOrEmpty() || current == null) null else landed(current, written)
    if (current == null || held == null) {
      clear()
      return null
    }
    undone = true
    val context = current.substring(0, current.length - held)
    anchor = context.takeLast(ANCHOR_CHARS)
    anchorAtStart = context.length < ANCHOR_CHARS
    // The material was read from the same host, so it carries the host's line breaks: write it back in the keyboard's.
    return PressayUndoStep(held, unscaled(removed, breakScale(current.substring(current.length - held), written)))
  }

  /**
   * Check the line breaks of a write once the host has taken it: [before] is the text before the cursor (read with
   * [undoWindow]). A command result is written in the line breaks of its material, which was read from the host, so
   * the host should read the result back with those same breaks. A web editor (ColorOS Notes) reads back two line
   * feeds for each one written, which would double the breaks on every rewrite.
   *
   * Returns null when the write is not right before the cursor (yet, or any more). Otherwise the host's line feeds
   * per one written, and the step that rewrites the text so that it reads back as intended, when it does not:
   * written again with fewer line feeds on a host that multiplies them, or as intended when the write was adapted
   * for a multiple this host does not apply. The state then holds the rewritten text.
   */
  fun settle(before: CharSequence?, selected: CharSequence?): PressaySettled? {
    val written = inserted ?: return null
    val current = before?.toString() ?: return null
    if (undone || !selected.isNullOrEmpty()) return null
    val held = landed(current, written) ?: return null
    val holds = current.substring(current.length - held)
    val scale = breakScale(holds, written)
    val rewritten = if (scale > 1) unscaled(intended, scale) else intended
    if (breakRuns(holds) == breakRuns(intended) || rewritten == written) return PressaySettled(scale, null)
    inserted = rewritten
    return PressaySettled(scale, PressayUndoStep(held, rewritten))
  }

  /**
   * [before] is the text before the cursor read with [redoWindow]. Returns the step that writes the run's text again,
   * or null when the host changed since undo (state dropped).
   */
  fun redo(before: CharSequence?, selected: CharSequence?): PressayUndoStep? {
    val written = inserted ?: return null
    val current = before?.toString().orEmpty()
    val held = if (!undone || !selected.isNullOrEmpty()) null else landed(current, removed)
    if (held == null || !anchored(current.substring(0, current.length - held))) {
      clear()
      return null
    }
    undone = false
    anchor = ""
    anchorAtStart = false
    return PressayUndoStep(held, written)
  }

  /** Whether [context], the text before what undo put back, is still what undo saw there (whitespace aside). */
  private fun anchored(context: String): Boolean {
    val seen = context.filterNot(::isBlank)
    val kept = anchor.filterNot(::isBlank)
    return if (anchorAtStart) seen == kept else seen.endsWith(kept)
  }

  companion object {
    /** Context kept before the run's text to tell whether the host changed between undo and redo. */
    const val ANCHOR_CHARS = 64

    /** Read bound per comparison; a longer write is compared as far as the host returns. */
    private const val WINDOW_LIMIT = 50_000

    /** Room for the whitespace a host adds around line breaks, on top of the text itself. */
    private fun window(length: Int): Int = minOf(WINDOW_LIMIT, length * 4 + 1024 + ANCHOR_CHARS)

    /** Whitespace as hosts store it: the Unicode kind plus the zero-width marks rich editors pad lines with. */
    private fun isBlank(char: Char): Boolean = char.isWhitespace() || char == '\u200B' || char == '\uFEFF'

    /** Lengths of the runs of line feeds in [text], in order. */
    private fun breakRuns(text: String): List<Int> = Regex("\n+").findAll(text).map { it.value.length }.toList()

    /**
     * How many line feeds the host reads back for each one written: [held] is what the host holds of [written].
     * A web editor (ColorOS Notes) reports two per line feed it was given. 1 when the write has no line feed or the
     * host's runs are not the same whole multiple of the written ones.
     */
    fun breakScale(held: String, written: String): Int {
      val wrote = breakRuns(written)
      val holds = breakRuns(held)
      if (wrote.isEmpty() || wrote.size != holds.size || holds[0] % wrote[0] != 0) return 1
      val scale = holds[0] / wrote[0]
      return if (scale > 1 && wrote.indices.all { holds[it] == wrote[it] * scale }) scale else 1
    }

    /** [text] as read from a host that reports [scale] line feeds per one written, turned back into what to write. */
    fun unscaled(text: String, scale: Int): String =
      if (scale <= 1) text
      else Regex("\n+").replace(text) { run ->
        val length = run.value.length
        "\n".repeat(if (length % scale == 0) length / scale else length)
      }

    /**
     * How many UTF-16 units at the end of [host] hold [written], comparing everything but whitespace; null when
     * [host] does not end with it. Whitespace inside may differ freely. At the edges the host may hold less or
     * more whitespace only where [written] has some: a text that ends in a letter must end the host too.
     */
    fun landed(host: String, written: String): Int? {
      if (written.none { !isBlank(it) }) return if (host.endsWith(written)) written.length else null
      var h = host.length
      var w = written.length
      val trailing = isBlank(written[w - 1])
      var matched = false
      while (true) {
        while (w > 0 && isBlank(written[w - 1])) w--
        if (w == 0) break
        if (matched || trailing) while (h > 0 && isBlank(host[h - 1])) h--
        if (h == 0 || host[h - 1] != written[w - 1]) return null
        h--
        w--
        matched = true
      }
      // Leading whitespace of the write: take back at most as much as was written.
      var leading = written.indexOfFirst { !isBlank(it) }
      while (leading > 0 && h > 0 && isBlank(host[h - 1])) {
        h--
        leading--
      }
      return host.length - h
    }
  }
}
