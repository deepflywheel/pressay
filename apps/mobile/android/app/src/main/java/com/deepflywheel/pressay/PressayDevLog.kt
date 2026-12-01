package com.deepflywheel.pressay

import android.util.Log

/**
 * Development log channel not connected to the runtime.
 *
 * Wild `Log.*` goes here: `BuildConfig.DEBUG` is a compile-time constant, used in the Release build.
 * The judgment is eliminated together with the message concatenation, leaving no logcat traces on the user's machine. The diagnostic records are still only composed of
 * The canonical devlog carries, and this channel serves only development machines.
 *
 * Messages are passed in as lambda functions: They are not evaluated in Release, so string concatenation for logs that are not outputted is not performed.
 * In the pure JVM unit test, `android.util.Log` is a stub that throws an exception upon invocation, thus swallowing all exceptions.
 * The diagnosed logic should not fail just because it cannot remember logs.
 */
internal object PressayDevLog {
  fun w(tag: String, message: () -> String) {
    if (!BuildConfig.DEBUG) return
    try {
      Log.w(tag, message())
    } catch (_: Throwable) {
    }
  }
}
