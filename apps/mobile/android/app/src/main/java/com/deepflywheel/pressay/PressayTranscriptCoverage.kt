package com.deepflywheel.pressay

import com.deepflywheel.pressay.PressayTailPolicy as Policy

/** Native IME counterpart of TranscriptCoverage. Only scalar frame statistics survive capture. */
internal class PressayTranscriptCoverage(private val leadingMs: Double) {
  private var samples = 0
  private var sum = 0.0
  private var squares = 0.0
  private var frames = 0
  private var active = 0
  private var low = Double.POSITIVE_INFINITY
  private var high = 0.0
  private var previousActive = false
  private var uncoveredFrom = Double.NEGATIVE_INFINITY
  private var stableEnd = 0.0
  private var partialEnd = 0.0
  private var preview = ""
  private var unresolved = false

  fun audio(bytes: ByteArray, length: Int) {
    for (i in 0 until length - 1 step 2) {
      val value = ((bytes[i].toInt() and 255) or (bytes[i + 1].toInt() shl 8)).toDouble()
      sum += value
      squares += value * value
      samples++
      if (samples % Policy.frameSamples != 0) continue
      val mean = sum / Policy.frameSamples
      val power = squares / Policy.frameSamples - mean * mean
      sum = 0.0
      squares = 0.0
      if (power >= Policy.minRms * Policy.minRms) active++
      low = minOf(low, power)
      high = maxOf(high, power)
      frames++
      if (frames != Policy.framesPerWindow) continue
      val voiced = active >= Policy.minActiveFrames && high > low * Policy.energyRatio
      if (voiced && previousActive) {
        uncoveredFrom = (samples - 2 * Policy.framesPerWindow * Policy.frameSamples) / 16.0
      }
      previousActive = voiced
      active = 0
      frames = 0
      low = Double.POSITIVE_INFINITY
      high = 0.0
    }
  }

  fun transcript(final: Boolean, text: String, endMs: Double?) {
    if (!text.any { it.isLetterOrDigit() }) return
    val end = endMs ?: 0.0
    if (!final) {
      preview = text.trim()
      partialEnd = end
      return
    }
    stableEnd = maxOf(stableEnd, end)
    val prefix = text.trim()
    unresolved = if (partialEnd > 0 && end > 0) {
      partialEnd > stableEnd + Policy.timestampSlackMs
    } else {
      preview.startsWith(prefix) && preview.drop(prefix.length).any { it.isLetterOrDigit() }
    }
    if (!unresolved) partialEnd = 0.0
    preview = ""
  }

  fun unsafe(deadline: Boolean, pending: String = ""): Boolean {
    if (unresolved || pending.length > Policy.pendingLimit) return true
    val includesPreview = deadline && pending.isNotBlank()
    if (preview.isNotEmpty() && !includesPreview) return true
    val covered = maxOf(stableEnd, if (includesPreview) partialEnd else 0.0)
    if (covered > 0 && uncoveredFrom + leadingMs > covered + Policy.timestampSlackMs) return true
    return deadline && !includesPreview && samples > 0 &&
      (covered == 0.0 || samples / 16.0 + leadingMs > covered + Policy.timestampSlackMs)
  }
}
