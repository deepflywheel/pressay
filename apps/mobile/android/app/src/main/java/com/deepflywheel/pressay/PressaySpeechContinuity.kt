package com.deepflywheel.pressay

import org.json.JSONObject

/**
 * Continued pure criteria for oral continuation; connection and state to PressayVoiceClient.
 * Numerical unique assignment in the contract generator, only consuming [PressaySpeechContinuity].
 */
object PressaySpeechContinuityPolicy {
  /** [attempt]th (starting from 0) retreat before changing tickets; repeats after the last item. */
  fun backoffMs(attempt: Int): Long {
    val sequence = PressaySpeechContinuity.RECONNECT_BACKOFF_MS
    return sequence[attempt.coerceIn(0, sequence.size - 1)]
  }

  /** There is no upper limit for the duration of the recording; after it stops, only a fixed budget remains, starting from the moment it stops. */
  fun budgetRemainingMs(stopped: Boolean, stoppedAt: Long, now: Long): Long = if (!stopped) Long.MAX_VALUE else stoppedAt + PressaySpeechContinuity.RECONNECT_AFTER_STOP_BUDGET_MS - now

  /** Only an actual continuation refusal can withdraw to the independently authorized recording. */
  fun recoverRejectedContinuation(
    continuation: Boolean,
    status: Int?,
    code: String?,
    action: PressayClientAction,
    canRecoverFile: Boolean
  ): Boolean = continuation && status == 403 && code == "forbidden" &&
    action == PressayClientAction.GIVE_UP && canRecoverFile

  /** Ticket exchange failure retries only in case of transmission failures (no action) and retry_later; authentication, quota, and other service-related failures are handled immediately. */
  fun retryable(action: PressayClientAction?, code: String? = null): Boolean =
    code != "rate_limited" && (action == null || action == PressayClientAction.RETRY_LATER)
}

/**
 * Reconnect first, file as the safety net (contracts `speech-continuity.ts`): a stream lost while listening is always
 * reconnected so the live preview resumes; a known audio gap sends the stop to file recovery when it is allowed.
 */
object PressaySpeechContinuityRoute {
  enum class OnStreamLoss { RECONNECT, RECOVER_FILE, TRUNCATE }

  /** The ready provider stream failed (audio encoding failures keep their own handling). */
  fun onStreamLoss(stopped: Boolean, canRecoverFile: Boolean): OnStreamLoss = when {
    !stopped -> OnStreamLoss.RECONNECT
    canRecoverFile -> OnStreamLoss.RECOVER_FILE
    else -> OnStreamLoss.TRUNCATE
  }

  /** The dropped stream accepted audio beyond the leading boundary: the realtime transcript has a known gap. */
  fun lossLeavesGap(submittedBytes: Long, leadingBoundaryBytes: Int): Boolean = submittedBytes > leadingBoundaryBytes
}

/** Segmentation and continuation with the final draft shared by local maintenance and the original cursor of the server confirmation. */
data class PressaySegmentedSnapshot(val formattedText: String, val acceptedRawChars: Int, val rest: String) {
  fun recover(stableText: String, pendingText: String): String {
    val stableTail = stableText.drop(acceptedRawChars)
    val tail = if (rest.startsWith(stableTail)) rest else stableTail
    return formattedText + tail + pendingText
  }
}

/**
 * Raw History: All previously issued stable final versions of this oral narrative, in the order they were generated; partial versions are not retained.
 * Stored only in memory, not included in diagnostics. Clear before the next run begins. The only destination for the data after the run is to be written as a historical record at the end of the run.
 * （[PressayRawTranscript]）。
 */
class PressayRawHistory {
  private data class Final(val text: String, val language: String?, val startMs: Double?, val endMs: Double?)
  private val finals = mutableListOf<Final>()

  @Synchronized fun add(text: String, language: String?, startMs: Double? = null, endMs: Double? = null) {
    finals += Final(text, language, startMs, endMs)
  }

  @Synchronized fun clear() = finals.clear()

  /** Replay of the new connection in the original order `transcript_final`. */
  @Synchronized fun replay(acceptedRawChars: Int = 0): List<JSONObject> {
    var accepted = acceptedRawChars
    return finals.mapNotNull { (text, language, startMs, endMs) ->
      if (accepted >= text.length) {
        accepted -= text.length
        null
      } else {
        val pending = text.drop(accepted)
        accepted = 0
        PressayWirePayloads.transcript("transcript_final", pending, language, startMs, endMs)
      }
    }
  }

  @Synchronized fun hasStableText(): Boolean = finals.any { it.text.isNotBlank() }

  /** Local original text delivered as final draft: stable final, concatenated as is. */
  @Synchronized fun text(): String = finals.joinToString("") { it.text }

  @Synchronized fun language(): String? = finals.lastOrNull { !it.language.isNullOrBlank() }?.language
}

/**
 * Full transcription of the ASR output from this run.
 * Only use data already in the run memory: If the entire file is recognized as winning, it is the full file; otherwise, it is a stable final version of the Raw History, concatenated as is.
 * Null when no source available—this field is not written in historical rows, and an empty string cannot be used as a substitute.
 */
object PressayRawTranscript {
  fun of(fileText: String?, history: PressayRawHistory): String? = (fileText?.takeIf { it.isNotBlank() } ?: history.text()).takeIf { it.isNotBlank() }

  /** Historical rows are marked with `transcript` when they exist. */
  fun putInto(entry: JSONObject, transcript: String?): JSONObject = if (transcript.isNullOrBlank()) entry else entry.put("transcript", transcript)
}
