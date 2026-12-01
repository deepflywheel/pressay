package com.deepflywheel.pressay

/**
 * Bootstrap teaching marker: The practice page of the host app refreshes every second on the front end, and the input method only recognizes refreshes within five seconds.
 * The input method runs in the same process as the host app. The markers are stored in memory. When the value changes, the currently active input method is notified to re-push the model.
 */
object PressayOnboardingCoach {
  private const val FRESH_MS = 5_000L

  @Volatile private var mode: String? = null

  @Volatile private var refreshedAt = 0L

  @Volatile private var listener: (() -> Unit)? = null

  fun attach(next: () -> Unit) {
    listener = next
  }

  fun detach() {
    listener = null
  }

  /** Values other than `dictation`, `translation`, and `command` (including empty values) are considered to have been removed. */
  fun set(next: String?, now: Long = System.currentTimeMillis()) {
    val normalized = next?.takeIf { it == "dictation" || it == "translation" || it == "command" }
    val changed = normalized != mode
    mode = normalized
    refreshedAt = if (normalized == null) 0L else now
    if (changed) listener?.invoke()
  }

  fun current(now: Long = System.currentTimeMillis()): String? = mode?.takeIf { now - refreshedAt < FRESH_MS }
}
