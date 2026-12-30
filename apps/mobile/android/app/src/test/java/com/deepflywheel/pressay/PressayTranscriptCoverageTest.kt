package com.deepflywheel.pressay

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayTranscriptCoverageTest {
  @Test fun exactReplayRequiresBothMatchingWordsAndTime() {
    val c = PressayTranscriptCoverage(200.0)
    c.transcript(true, "不要发", 1200.0, 200.0)
    c.transcript(false, "不要发", 1200.0, 200.0)
    assertFalse(c.unsafe(false))
    c.transcript(false, "不要发", 2200.0, 1200.0)
    assertTrue(c.unsafe(false))
    c.transcript(false, "不要发", 1200.0, 200.0)
    assertTrue(c.unsafe(false))
  }

  @Test fun finalCannotDropMeaningfulSuffix() {
    for ((preview, final) in listOf("不要发" to "要发", "他没来" to "他来。", "去不去" to "去", "转账5000" to "转账500", "下午三点半" to "下午三点", "发给张三和李四" to "发给张三")) {
      val c = PressayTranscriptCoverage(200.0)
      c.transcript(false, preview, 1200.0, 200.0)
      c.transcript(true, final, 1200.0, 200.0)
      assertTrue(c.unsafe(false))
      assertTrue(c.evidence["previewShortened"] == true)
    }
  }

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

  @Test fun laterFinalCannotConcealMissingMiddleOrWeakTail() {
    for (middle in listOf(false, true)) {
      val c = PressayTranscriptCoverage(200.0)
      repeat(400) { i ->
        val level = if (i % 3 == 0) 20 else 100
        val bytes = ByteArray(640) { j ->
          val value = (level * kotlin.math.sin(2 * Math.PI * (3 + i % 5) * (j / 2) / 320)).toInt()
          (if (j % 2 == 0) value else value shr 8).toByte()
        }
        c.audio(bytes, bytes.size)
      }
      c.transcript(true, "first", if (middle) 2200.0 else 7200.0, 200.0)
      if (middle) c.transcript(true, "last", 8200.0, 6200.0)
      assertTrue(c.unsafe(false))
    }
  }

  @Test fun matchingTimesCannotEraseUnresolvedWords() {
    val c = PressayTranscriptCoverage(200.0)
    c.transcript(false, "first last", 2000.0)
    c.transcript(true, "first", 2000.0)
    assertTrue(c.unsafe(false))
    c.transcript(true, "last", 2100.0)
    assertFalse(c.unsafe(false))
  }

  @Test fun clickDoesNotInvalidateCompleteSpeechAndLateFinalRepairsGap() {
    for (missing in listOf(false, true)) {
      val c = PressayTranscriptCoverage(200.0)
      repeat(150) { frame ->
        if (frame == 100) {
          c.transcript(true, "first", 880.0, 200.0)
          if (missing) assertTrue(c.unsafe(false)) else assertFalse(c.unsafe(false))
        }
        val samples = ByteArray(640) { byte ->
          val level = if (frame % 2 == 0) 3000 else 500
          val value = when {
            missing || frame < 34 || frame >= 100 -> if (byte % 4 < 2) level else -level
            frame == 49 && byte / 2 == 100 -> 5000
            else -> 0
          }
          (if (byte % 2 == 0) value else value shr 8).toByte()
        }
        c.audio(samples, samples.size)
      }
      c.transcript(true, "last", 3200.0, 2200.0)
      if (missing) assertTrue(c.unsafe(false)) else assertFalse(c.unsafe(false))
      c.transcript(true, "middle", 2200.0, 880.0)
      assertFalse(c.unsafe(false))
    }
  }

  @Test fun skippedPreviewCanBeRepaired() {
    val c = PressayTranscriptCoverage(200.0)
    c.transcript(true, "please", 1100.0, 200.0)
    c.transcript(false, "do not", 1340.0, 1100.0)
    c.transcript(true, "send", 2000.0, 1340.0)
    assertTrue(c.unsafe(false))
    c.transcript(true, "do not", 1340.0, 1100.0)
    assertFalse(c.unsafe(false))
  }
}
