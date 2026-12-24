package com.deepflywheel.pressay

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayTranscriptCoverageTest {
  @Test fun 前半句稳定后持续语音需要恢复而自然静音不需要() {
    for (silent in listOf(false, true)) {
      val coverage = PressayTranscriptCoverage(200.0)
      repeat(400) { frame ->
        val volume = if (silent && frame >= 150) {
          0
        } else if (frame % 2 == 0) {
          3000
        } else {
          500
        }
        val bytes = ByteArray(640) { i ->
          val value = if (i % 4 < 2) volume else -volume
          (if (i % 2 == 0) value else (value shr 8)).toByte()
        }
        coverage.audio(bytes, bytes.size)
      }
      coverage.transcript(true, "Mac", 3200.0)
      if (silent) assertFalse(coverage.unsafe(false)) else assertTrue(coverage.unsafe(false))
      coverage.transcript(true, "mini", 8200.0)
      assertFalse(coverage.unsafe(false))
    }
  }

  @Test fun 已稳定前缀不能清除时间更晚的临时尾句() {
    val coverage = PressayTranscriptCoverage(200.0)
    coverage.transcript(false, "Mac mini", 5200.0)
    coverage.transcript(true, "Mac", 3200.0)
    assertTrue(coverage.unsafe(true))
    coverage.transcript(true, "mini", 5200.0)
    assertFalse(coverage.unsafe(false))
  }
}
