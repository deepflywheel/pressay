package com.deepflywheel.pressay

import com.deepflywheel.pressay.PressayTailPolicy as Policy

/** Native IME counterpart of TranscriptCoverage. Only scalar frame statistics survive capture. */
internal class PressayTranscriptCoverage(private val leadingMs: Double) {
  private val powerByFrame = mutableListOf<Double>()
  private val shapeByFrame = mutableListOf<Int>()
  private var referencePower: Double? = null
  private var adjacent = 0.0
  private var firstSample = 0.0
  private var previewStart = -1.0
  private val skipped = mutableListOf<Pair<Double, Double>>()
  private var samples = 0
  private var sum = 0.0
  private var squares = 0.0
  private var frames = 0
  private var active = 0
  private var low = Double.POSITIVE_INFINITY
  private var high = 0.0
  private var previousSample = 0.0
  private var crossings = 0
  private var minCrossings = Int.MAX_VALUE
  private var maxCrossings = 0
  private var previousActive = false
  private var lastActive = 0.0
  private val voicedEnds = mutableListOf<Double>()
  private var voicedWindows = 0
  private var stableUnits = 0
  private val recent = ArrayDeque<Int>()
  private var localActive = false
  private val spans = mutableListOf<Pair<Double, Double>>()
  private var stableEnd = 0.0
  private var partialEnd = 0.0
  private var preview = ""
  private var unresolved = false
  private var lastFinal = ""
  private var lastStart = -1.0
  private var lastEnd = 0.0
  private var shortened = false
  val evidence = mutableMapOf<String, Any>()

  fun audio(bytes: ByteArray, length: Int) {
    for (i in 0 until length - 1 step 2) {
      val value = ((bytes[i].toInt() and 255) or (bytes[i + 1].toInt() shl 8)).toDouble()
      if ((previousSample < 0) != (value < 0)) crossings++
      if (samples % Policy.frameSamples == 0) firstSample = value else adjacent += previousSample * value
      previousSample = value
      sum += value
      squares += value * value
      samples++
      if (samples % Policy.frameSamples != 0) continue
      val mean = sum / Policy.frameSamples
      val power = squares / Policy.frameSamples - mean * mean
      val covariance = (adjacent - mean * (2 * sum - firstSample - value)) /
        (Policy.frameSamples - 1) + mean * mean
      powerByFrame.add(power)
      referencePower = null
      shapeByFrame.add(if (kotlin.math.abs(covariance) * 2 > power) crossings else -1)
      adjacent = 0.0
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
      if (voiced && previousActive && localActive) voicedEnds.add(lastActive + leadingMs)
      previousActive = voiced
      localActive = false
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
      if (startMs != null && startMs >= 0 && end > startMs &&
        startMs == lastStart && end == lastEnd && text == lastFinal) return
      previewStart = startMs?.takeIf { it >= 0 && it < end } ?: -1.0
      preview = text.trim()
      partialEnd = end
      return
    }
    if (end > 0) {
      val start = startMs?.takeIf { it >= 0 && it <= end } ?: stableEnd
      if (end > start) spans.add(start to end)
    }
    lastFinal = text
    lastStart = startMs ?: -1.0
    lastEnd = end
    stableUnits += text.trim().length
    stableEnd = maxOf(stableEnd, end)
    val prefix = text.trim()
    val punctuation = Regex("[.!?。！？,，]+$")
    val before = preview.replace(punctuation, "")
    val after = prefix.replace(punctuation, "")
    val sameWords = before == after
    if (preview.isNotEmpty() && !sameWords && previewStart >= 0 && startMs != null &&
      startMs >= partialEnd && partialEnd > previewStart) skipped.add(previewStart to partialEnd)
    val lostNegation = previewStart >= 0 && startMs == previewStart && end == partialEnd &&
      before.length == after.length + 1 && before.commonPrefixWith(after).length.let { index ->
        before[index] in "不没别未" && before.drop(index + 1) == after.drop(index)
      }
    shortened = lostNegation || preview.startsWith(prefix) && preview.drop(prefix.length).any { it.isLetterOrDigit() }
    unresolved = (!sameWords && partialEnd > 0 && end > 0 && partialEnd > stableEnd + Policy.timestampSlackMs) ||
      shortened
    if (!unresolved) partialEnd = 0.0
    preview = ""
  }

  // Mirror the shared detector. Never draw support from a neighboring word.
  private fun missing(from: Double, to: Double, tail: Boolean): Boolean {
    fun gap(active: Int): Boolean {
      evidence["gapMs"] = kotlin.math.round(to - from).toInt()
      evidence["activeMs"] = active
      return true
    }
    if (skipped.any { it.first >= from && it.second <= to }) return gap(0)
    if (to - from <= Policy.timestampSlackMs * (if (tail) 1 else 2)) return false
    val frameMs = Policy.frameSamples / 16.0
    val first = maxOf(0, kotlin.math.ceil((from - leadingMs) / frameMs).toInt())
    val last = minOf(powerByFrame.size, kotlin.math.floor((to - leadingMs) / frameMs).toInt())
    val slack = kotlin.math.ceil(Policy.timestampSlackMs / frameMs).toInt()
    val limit = if (tail) last else last - slack
    val onset = maxOf(0, kotlin.math.floor(((spans.minOfOrNull { it.first } ?: 0.0) - leadingMs) / frameMs).toInt())
    val prefixOnly = tail && last - first + 1 >= first - onset
    val begin = if (prefixOnly) first else first + slack
    val legacy = prefixOnly && voicedEnds.any { it > from + Policy.timestampSlackMs }
    val width = Policy.localFrames
    if (limit - begin < 2 * width) return false
    val powers = powerByFrame.subList(first, last).sorted()
    val floor = powers[powers.size / 4] * Policy.energyRatio
    val reference = referencePower ?: powerByFrame.filter { it > 0 }.sorted().let {
      it.getOrNull(it.size / 2) ?: 0.0
    }.also { referencePower = it }
    val foreground = minOf(floor, reference)
    val peakFloor = if (powers.last() >= reference) reference else foreground
    val votes = BooleanArray(width)
    for (i in begin..limit - width) {
      var count = 0
      var low = Double.POSITIVE_INFINITY
      var high = 0.0
      var min = Int.MAX_VALUE
      var max = 0
      for (j in i until i + width) {
        val power = powerByFrame[j]
        val shape = shapeByFrame[j]
        low = minOf(low, power)
        high = maxOf(high, power)
        if (shape < 0 || power == 0.0 || power < foreground) continue
        min = minOf(min, shape)
        max = maxOf(max, shape)
        count++
      }
      val speech = count >= Policy.minLocalActive && high >= peakFloor && high > low * Policy.energyRatio &&
        (max - min > Policy.crossingSpread || max >= Policy.frameSamples - 1)
      if (speech && (votes[i % width] || (legacy && i + width >= first + slack))) {
        val threshold = minOf(foreground, (Policy.minRms * Policy.minRms).toDouble())
        return gap((powerByFrame.subList(i, i + width).count { it > 0 && it >= threshold } * frameMs).toInt())
      }
      votes[i % width] = speech
    }
    return false
  }

  fun unsafe(deadline: Boolean, pending: String = ""): Boolean {
    evidence.clear()
    fun reject(reason: String): Boolean {
      evidence["coverageReason"] = reason
      if (reason == "pending_preview") {
        evidence["previewShortened"] = shortened
        evidence["previewDeltaMs"] = kotlin.math.round(maxOf(0.0, partialEnd - stableEnd)).toInt()
      }
      return true
    }
    var through = 0.0
    for ((start, end) in spans.sortedBy { it.first }) {
      if (start > through && missing(through, start, false)) return reject("internal_gap")
      through = maxOf(through, end)
    }
    if (unresolved || pending.length > Policy.pendingLimit) return reject("pending_preview")
    val includesPreview = deadline && pending.isNotBlank()
    if (preview.isNotEmpty() && !includesPreview) return reject("pending_preview")
    val covered = maxOf(stableEnd, if (includesPreview) partialEnd else 0.0)
    if (covered == 0.0 && !includesPreview && stableUnits > 0 && voicedWindows >= Policy.sparseWindows &&
      stableUnits <= voicedWindows) return reject("missing_timing")
    if (covered > 0 && missing(covered, samples / 16.0 + leadingMs, true)) return reject("voiced_tail")
    return deadline && !includesPreview && samples > 0 &&
      (covered == 0.0 || samples / 16.0 + leadingMs > covered + Policy.timestampSlackMs) && reject(if (covered == 0.0) "missing_timing" else "deadline_tail")
  }
}
