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
  private var previousSample = 0.0
  private var crossings = 0
  private var minCrossings = Int.MAX_VALUE
  private var maxCrossings = 0
  private var lastActive = 0.0
  private var voicedWindows = 0
  private var stableUnits = 0
  private val recent = ArrayDeque<Int>()
  private var localActive = false
  private val spans = mutableListOf<Pair<Double, Double>>()
  private val voicedEnds = mutableListOf<Double>()
  private var stableEnd = 0.0
  private var partialEnd = 0.0
  private var preview = ""
  private var unresolved = false

  fun audio(bytes: ByteArray, length: Int) {
    for (i in 0 until length - 1 step 2) {
      val value = ((bytes[i].toInt() and 255) or (bytes[i + 1].toInt() shl 8)).toDouble()
      if ((previousSample < 0) != (value < 0)) crossings++
      previousSample = value
      sum += value
      squares += value * value
      samples++
      if (samples % Policy.frameSamples != 0) continue
      val mean = sum / Policy.frameSamples
      val power = squares / Policy.frameSamples - mean * mean
      sum = 0.0
      squares = 0.0
      val loud = power >= Policy.minRms * Policy.minRms
      recent.addLast(if (loud) crossings else -1)
      if (recent.size > Policy.localFrames) recent.removeFirst()
      if (loud) {
        active++
        val local = recent.filter { it >= 0 }
        val peak = local.max()
        if (local.size >= Policy.minLocalActive &&
          (peak - local.min() > Policy.crossingSpread || peak >= Policy.frameSamples - 1)
        ) {
          lastActive = samples / 16.0
          localActive = true
        }
        minCrossings = minOf(minCrossings, crossings)
        maxCrossings = maxOf(maxCrossings, crossings)
      }
      crossings = 0
      low = minOf(low, power)
      high = maxOf(high, power)
      frames++
      if (frames != Policy.framesPerWindow) continue
      val varied = maxCrossings - minCrossings > Policy.crossingSpread || maxCrossings >= Policy.frameSamples - 1
      minCrossings = Int.MAX_VALUE
      maxCrossings = 0
      val voiced = varied && active >= Policy.minActiveFrames && high > low * Policy.energyRatio
      if (voiced && localActive) voicedWindows++
      if (voiced && previousActive && localActive) {
        voicedEnds.add(lastActive + leadingMs)
      }
      localActive = false
      previousActive = voiced
      active = 0
      frames = 0
      low = Double.POSITIVE_INFINITY
      high = 0.0
    }
  }

  fun transcript(final: Boolean, text: String, endMs: Double?, startMs: Double? = null) {
    if (!text.any { it.isLetterOrDigit() }) return
    val end = endMs ?: 0.0
    if (!final) {
      preview = text.trim()
      partialEnd = end
      return
    }
    if (end > 0) {
      val start = startMs?.takeIf { it >= 0 && it <= end } ?: stableEnd
      if (end > start) spans.add(start to end)
    }
    stableUnits += text.trim().length
    stableEnd = maxOf(stableEnd, end)
    val prefix = text.trim()
    val punctuation = Regex("[.!?。！？,，]+$")
    val sameWords = preview.replace(punctuation, "") == prefix.replace(punctuation, "")
    unresolved = (!sameWords && partialEnd > 0 && end > 0 && partialEnd > stableEnd + Policy.timestampSlackMs) ||
      (preview.startsWith(prefix) && preview.drop(prefix.length).any { it.isLetterOrDigit() })
    if (!unresolved) partialEnd = 0.0
    preview = ""
  }

  fun unsafe(deadline: Boolean, pending: String = ""): Boolean {
    var through = 0.0
    for ((start, end) in spans.sortedBy { it.first }) {
      if (start > through + 2 * Policy.timestampSlackMs &&
        voicedEnds.any { it > through + Policy.timestampSlackMs && it < start - Policy.timestampSlackMs }
      ) return true
      through = maxOf(through, end)
    }
    if (unresolved || pending.length > Policy.pendingLimit) return true
    val includesPreview = deadline && pending.isNotBlank()
    if (preview.isNotEmpty() && !includesPreview) return true
    val covered = maxOf(stableEnd, if (includesPreview) partialEnd else 0.0)
    if (covered == 0.0 && !includesPreview && stableUnits > 0 && voicedWindows >= Policy.sparseWindows &&
      stableUnits <= voicedWindows) return true
    if (covered > 0 && voicedEnds.any { it > covered + Policy.timestampSlackMs }) return true
    return deadline && !includesPreview && samples > 0 &&
      (covered == 0.0 || samples / 16.0 + leadingMs > covered + Policy.timestampSlackMs)
  }
}
