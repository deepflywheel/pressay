package com.deepflywheel.pressay

/**
 * When IME writes the speech result into the host app's own input box, it informs the host app.
 *
 * The guided practice only recognizes the successful final state of the run on the keyboard; the IME runs in the same process as the host app. Here, the pattern is only passed in memory.
 * No text, no filing. The host app was discarded before it could be listened to: the practice only recognizes this one instance on the front end, with no facts that can be resent.
 */
object PressayKeyboardRunBroker {
  @Volatile private var listener: ((PressayRunMode) -> Unit)? = null

  fun attach(next: (PressayRunMode) -> Unit) {
    listener = next
  }

  fun detach() {
    listener = null
    historyListener = null
  }

  /**
   * IME has just added a line to its historical log. The host app usually only rereads this log when it returns to the foreground; the keyboard is located within the host app itself.
   * The host app remains in the foreground in the input box. This immediate rereading is necessary; otherwise, the new recording will only show as "Transcription not completed".
   * No content; discard if the host app is not listening, resume from the foreground with the same retry mechanism.
   */
  @Volatile private var historyListener: (() -> Unit)? = null

  fun attachHistory(next: () -> Unit) {
    historyListener = next
  }

  fun historyAppended() {
    historyListener?.invoke()
  }

  /** Only what is entered into the input fields of this App counts: oral instructions and guidance from other hosts are irrelevant, and should not be made known to the host app. */
  fun inserted(ownPackage: String, targetPackage: String?, mode: PressayRunMode) {
    if (targetPackage != ownPackage) return
    listener?.invoke(mode)
  }
}
