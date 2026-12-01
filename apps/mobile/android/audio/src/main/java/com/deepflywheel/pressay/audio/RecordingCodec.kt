package com.deepflywheel.pressay.audio
object RecordingCodec {
  init {
    System.loadLibrary("pressay-recording-jni")
  }
  external fun opusOpen(): Long
  external fun opusWrite(handle: Long, bytes: ByteArray): Int
  external fun opusPage(handle: Long): ByteArray?
  external fun opusFinish(handle: Long): Int
  external fun opusFree(handle: Long)
  external fun open(path: String?): Long
  external fun finishMemory(handle: Long): ByteArray?
  external fun write(handle: Long, bytes: ByteArray, count: Int): Int
  external fun samples(path: String): Int
  external fun close(handle: Long): Int
}

/** Each provider connection is exclusive; the caller performs serial writes and destructions within the same audio lock. */
class LiveOpusEncoder : AutoCloseable {
  private var handle = RecordingCodec.opusOpen().also { check(it != 0L) { "audio_encoding_failed" } }
  private fun pages(): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    while (true) {
      val page = RecordingCodec.opusPage(handle) ?: break
      check(output.size() + page.size <= 131072) { "audio_encoding_failed" }
      output.write(page)
    }
    return output.toByteArray()
  }
  fun encode(pcm: ByteArray): ByteArray {
    check(handle != 0L && RecordingCodec.opusWrite(handle, pcm) == 0) { "audio_encoding_failed" }
    return pages()
  }
  fun finish(): ByteArray {
    check(handle != 0L && RecordingCodec.opusFinish(handle) == 0) { "audio_encoding_failed" }
    return pages()
  }
  override fun close() {
    val previous = handle
    handle = 0L
    if (previous != 0L) RecordingCodec.opusFree(previous)
  }
}
