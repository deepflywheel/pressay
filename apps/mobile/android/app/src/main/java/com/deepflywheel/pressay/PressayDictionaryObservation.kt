package com.deepflywheel.pressay

import kotlin.math.max

/**
 * Pure logic for writing observation windows (dictionary「Observation Window」「Decision and Reference」，aligned with Typeless):
 * Windowed snapshot, end judgment and major modification criteria; do not touch InputConnection, nor connect to the network, for easy JVM unit testing.
 *
 * The read text is only present in this object: not saved to disk, not logged, not sent as cross-process messages.
 */
class PressayDictionaryObservation private constructor(
  val insertedText: String,
  /** A partial snapshot of the input field at the moment of opening the window, with text already entered therein. */
  val fullFieldBefore: String,
  val openedAtMs: Long
) {
  var lastContent: String = fullFieldBefore
    private set
  var lastEditAtMs: Long = openedAtMs
    private set

  enum class Outcome { DISCARDED, NOT_MODIFIED, LARGE_MODIFY, UPLOAD }

  data class Modification(val isLargeModify: Boolean, val addedCount: Int, val removedCount: Int, val changedCount: Int)

  /** Polled for the new text; changes trigger a reset of the idle timer. Returns whether the idle limit has been exceeded since the last modification. */
  fun observe(content: String, nowMs: Long): Boolean {
    if (content != lastContent) {
      lastContent = content
      lastEditAtMs = nowMs
    }
    return nowMs - lastEditAtMs >= IDLE_MS
  }

  fun outcome(secureInput: Boolean = false): Outcome {
    if (secureInput) return Outcome.DISCARDED
    val after = lastContent
    if (after.isEmpty() || containsInserted(after, insertedText)) return Outcome.NOT_MODIFIED
    return if (analyze(fullFieldBefore, after).isLargeModify) Outcome.LARGE_MODIFY else Outcome.UPLOAD
  }

  companion object {
    const val IDLE_MS = 15_000L
    const val POLL_MS = 400L

    /** Each of the three paragraphs contains a maximum of 5,000 UTF-16 characters. */
    const val MAX_FIELD_LENGTH = 15_000
    private const val SAMPLE_LENGTH = 1_000

    /** "null" indicates that the selection exceeds the limit, resulting in a failed sampling. The caller ends this window and settles the results based on the last valid snapshot. */
    fun snapshot(before: String, selected: String, after: String): String? {
      if (selected.length > 5000) return null
      fun clip(text: String, suffix: Boolean): String {
        var start = if (suffix) max(0, text.length - 5000) else 0
        var end = if (suffix) text.length else minOf(text.length, 5000)
        if (start < end && text[start].isLowSurrogate()) start++
        if (end > start && text[end - 1].isHighSurrogate()) end--
        return text.substring(start, end)
      }
      return clip(before, true) + selected + clip(after, false)
    }

    /** Window opening condition: The local snapshot contains written text and is not too long; otherwise, no window is opened, and no learning is performed this time. */
    fun open(insertedText: String, fullField: String, nowMs: Long): PressayDictionaryObservation? {
      if (insertedText.isEmpty() || fullField.length > MAX_FIELD_LENGTH || !containsInserted(fullField, insertedText)) return null
      return PressayDictionaryObservation(
        insertedText = insertedText,
        fullFieldBefore = fullField,
        openedAtMs = nowMs
      )
    }

    private val LAYOUT_CHARACTERS = Regex("[\\r\\n\\u200B-\\u200F\\uFEFF]")

    /**
     * Whether the snapshot still contains written text: The window condition, the "unchanged" criterion, and the observation confirmation share the same judgment.
     * After removing line breaks and zero-width characters, the comparison with the desktop version is the same: the host splits paragraphs into nodes, re-writes line breaks, or inserts zero-width markers. These are not modifications made by the user.
     */
    fun containsInserted(content: String, insertedText: String): Boolean = content.replace(LAYOUT_CHARACTERS, "").contains(insertedText.replace(LAYOUT_CHARACTERS, ""))

    private fun normalize(text: String): String = text.take(SAMPLE_LENGTH).replace(LAYOUT_CHARACTERS, "")

    /**
     * Major criteria for modification: The new text is less than 20% of the original text, or exceeds 50% of the original text.
     * Or the amount of change exceeds twice the original text, calculated for the first 1000 characters; character-level differences are calculated using LCS to find the difference between additions and deletions.
     */
    fun analyze(original: String, current: String): Modification {
      val a = normalize(original)
      val b = normalize(current)
      val common = lcsLength(a, b)
      val removed = a.length - common
      val added = b.length - common
      val changed = added + removed
      val baseline = a.length
      val large = current.length < original.length * 0.2 || removed > baseline * 0.5 || changed > baseline * 2
      return Modification(large, added, removed, changed)
    }

    private fun lcsLength(a: String, b: String): Int {
      if (a.isEmpty() || b.isEmpty()) return 0
      var previous = IntArray(b.length + 1)
      var current = IntArray(b.length + 1)
      for (i in 1..a.length) {
        for (j in 1..b.length) {
          current[j] = if (a[i - 1] == b[j - 1]) previous[j - 1] + 1 else max(previous[j], current[j - 1])
        }
        val swap = previous
        previous = current
        current = swap
        current.fill(0)
      }
      return previous[b.length]
    }
  }
}
