package com.deepflywheel.pressay

import kotlin.math.ceil

/** Synonymous with contracts/speech-fallback; parameter values are only derived from the generated projections. */
object PressaySpeechFallbackPolicy {
  fun advanceProgressMs(previous: Double, next: Double, submittedSamples: Long, sampleRate: Int): Double = if (next.isFinite() && next > previous && next <= submittedSamples * 1000.0 / sampleRate) next else previous
  fun pendingAudioMs(
    submittedSamples: Long,
    processedAudioMs: Double,
    leadingSamples: Long,
    sampleRate: Int
  ): Double {
    val submittedAudioMs = submittedSamples * 1000.0 / sampleRate
    val leadingSilenceMs = leadingSamples * 1000.0 / sampleRate
    val confirmedAudioMs = (processedAudioMs - leadingSilenceMs).coerceIn(0.0, submittedAudioMs)
    return submittedAudioMs - confirmedAudioMs
  }
  fun delayMs(durationMs: Double): Long = PressaySpeechFallback.BASE_DELAY_MS +
    ceil(durationMs / PressaySpeechFallback.DURATION_STEP_MS).toLong() * PressaySpeechFallback.DELAY_STEP_MS
  fun realtimeWaitMs(durationMs: Double): Long = delayMs(durationMs) +
    PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS + PressaySpeechFallback.FILE_REQUEST_TIMEOUT_MS

  /** Authorization retry backoff; repeated use of the last item. The rate limit per minute is far lower than Grant's 30 requests per minute. */
  private val GRANT_RETRY_BACKOFF_MS = longArrayOf(1_000, 2_000, 3_000)

  /**
   * How long to wait before retrying after the file authorization fails to connect or times out.
   * No retry window, or after the window is completed, return null: no further retries. [attempt] represents the number of failures minus one.
   */
  fun grantRetryWaitMs(attempt: Int, nowMs: Long, untilMs: Long?): Long? {
    if (untilMs == null) return null
    val waitMs = GRANT_RETRY_BACKOFF_MS[attempt.coerceIn(0, GRANT_RETRY_BACKOFF_MS.size - 1)]
    return if (nowMs + waitMs >= untilMs) null else waitMs
  }

  /** Timeout of a single authorization request: Does not exceed the regular request timeout and does not exceed the retry window. */
  fun grantRequestTimeoutMs(nowMs: Long, untilMs: Long?): Long = if (untilMs == null) {
    PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS
  } else {
    (untilMs - nowMs).coerceIn(1, PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS)
  }
}

/**
 * When automatic file recovery takes over from the realtime branch.
 *
 * A stop that comes before the ticket keeps the short utterance and waits for the connection: whether file recovery
 * is allowed (and what it costs) is only known once the ticket arrives (pressay-rf-2026-11-02). Only once the client
 * KNOWS realtime is over — the hedged ticket request definitively failed, or a retryable rejection — does the file path
 * take over, and a stop then starts it immediately instead of waiting out the fallback delay.
 */
object PressayFileRecoveryRoute {
  enum class AtStop { RECOVER_FILE_NOW, WAIT_FOR_REALTIME, REJECT_INCOMPLETE_COMMAND }

  /** A realtime failure hands the run to file recovery (instead of failing it). */
  fun realtimeWithdrawsForFile(
    allowFile: Boolean,
    canRecoverFile: Boolean,
    winnerDecided: Boolean,
    microphoneBusy: Boolean,
    terminated: Boolean
  ): Boolean = allowFile && canRecoverFile && !winnerDecided && !microphoneBusy && !terminated

  /**
   * [fileRecoveryRequired]: set by [realtimeWithdrawsForFile] (or a quota backup). A ticket merely pending is not enough.
   * [knownAudioGap]: a dropped stream lost audio (contracts `speechStopRoute`); the file covers it when allowed.
   */
  fun atStop(
    fileRecoveryRequired: Boolean,
    knownAudioGap: Boolean = false,
    canRecoverFile: Boolean = false,
    command: Boolean = false
  ): AtStop = when {
    fileRecoveryRequired || (knownAudioGap && canRecoverFile) -> AtStop.RECOVER_FILE_NOW
    command && knownAudioGap -> AtStop.REJECT_INCOMPLETE_COMMAND
    else -> AtStop.WAIT_FOR_REALTIME
  }
}

/** Each run is exclusive; cross-vendor callbacks and file threads allow only one claim and one file attempt at a time. */
class PressayAsrRace {
  enum class Winner { REALTIME, FILE }

  @Volatile var winner: Winner? = null
    private set

  @Volatile var fileStarted = false
    private set

  @Volatile var cancelled = false
    private set

  @Synchronized fun startFile(): Boolean {
    if (cancelled || winner != null || fileStarted) return false
    fileStarted = true
    return true
  }

  @Synchronized fun claim(candidate: Winner): Boolean {
    if (cancelled || winner != null) return false
    winner = candidate
    return true
  }

  @Synchronized fun cancel() {
    cancelled = true
  }
}
