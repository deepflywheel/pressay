package com.deepflywheel.pressay

import android.content.Context
import java.io.File
import java.io.RandomAccessFile

/**
 * Acceptance-only microphone substitute, reachable in debug builds only (the single call site is
 * guarded by the compile-time constant BuildConfig.DEBUG).
 *
 * When `files/acceptance-microphone.wav` (16 kHz, mono, 16-bit PCM) exists in the app's private
 * storage, every block the recorder delivers is overwritten with the next stretch of that file,
 * starting from the file head on each capture and continuing with silence once it ends. Audio
 * focus, the foreground service, the recorder, trimming, and upload all run unchanged, so scripted
 * acceptance can dictate without a loudspeaker. Without the file the microphone is used as usual.
 */
internal class AcceptanceMicrophoneFile private constructor(private val file: RandomAccessFile) {
  fun fill(frame: ByteArray, count: Int) {
    var filled = 0
    while (filled < count) {
      val read = file.read(frame, filled, count - filled)
      if (read <= 0) break
      filled += read
    }
    frame.fill(0, filled, count)
  }

  fun close() {
    runCatching { file.close() }
  }

  companion object {
    private const val WAV_HEADER_BYTES = 44L

    fun open(context: Context): AcceptanceMicrophoneFile? {
      val source = File(context.filesDir, "acceptance-microphone.wav")
      if (!source.isFile || source.length() <= WAV_HEADER_BYTES) return null
      return runCatching {
        AcceptanceMicrophoneFile(RandomAccessFile(source, "r").apply { seek(WAV_HEADER_BYTES) })
      }.getOrNull()
    }
  }
}
