package com.deepflywheel.pressay

import java.net.SocketTimeoutException
import java.util.concurrent.atomic.AtomicReference

/**
 * Orthogonal final states of Android native voice streaming.
 *
 * [PressayRunPhase] Only responds to what is displayed on the interface; this type of response explains why the run ends, avoiding silence from the user.
 * A natural language error string is used to describe both user cancellation and device failure.
 */
sealed interface PressayVoiceOutcome {
  data class Completed(
    val refinedText: String,
    val detectedLanguage: String?,
    val wordCount: Int,
    val durationMs: Long,
    /** Stable transcription of run (original text submitted for channels); instructions for run take it without further editing. */
    val transcript: String = "",
    /** Terminate after being preempted by other applications: Deliver as usual, and the receipt note should end here. */
    val microphoneTruncated: Boolean = false,
    /** Final draft quality: The translation result for `raw_recovery` is not written for the host. */
    val quality: String = "formatted",
    /** Oral original text: ASR original full transcript ([PressayRawTranscript]); null if not available. Only written into the history row, sent along with feedback. */
    val rawTranscript: String? = null,
    val partialAsr: Boolean = false
  ) : PressayVoiceOutcome

  data object Empty : PressayVoiceOutcome
  data object Cancelled : PressayVoiceOutcome

  data class Failed(
    val kind: FailureKind,
    val message: String,
    val recovery: Recovery = Recovery.NONE
  ) : PressayVoiceOutcome

  enum class FailureKind(val reason: PressayRunFailure) {
    MICROPHONE_BUSY(PressayRunFailure.MICROPHONE_UNAVAILABLE),
    MICROPHONE_PERMISSION(PressayRunFailure.MICROPHONE_PERMISSION_DENIED),
    NETWORK(PressayRunFailure.NETWORK_UNAVAILABLE),
    SERVICE(PressayRunFailure.SERVICE_UNAVAILABLE),
    AUDIO_ENCODING(PressayRunFailure.AUDIO_ENCODING_FAILED),
    AUTH(PressayRunFailure.AUTHENTICATION_FAILED),
    QUOTA(PressayRunFailure.QUOTA_EXHAUSTED),
    TIMEOUT(PressayRunFailure.TIMEOUT),
    INPUT_BLOCKED(PressayRunFailure.INPUT_BLOCKED),
    COMMAND(PressayRunFailure.COMMAND_FAILED);

    companion object {
      fun forAction(action: PressayClientAction, status: Int? = null, command: Boolean = false): FailureKind = when {
        action == PressayClientAction.REAUTH -> AUTH
        action == PressayClientAction.WAIT_QUOTA -> QUOTA
        status == 408 || status == 504 -> TIMEOUT
        action == PressayClientAction.RETRY_LATER || (status ?: 0) >= 500 -> SERVICE
        command || action == PressayClientAction.FIX_INPUT -> COMMAND
        else -> SERVICE
      }
    }
  }

  enum class Recovery { NONE, MAIN_APP, UPGRADE_PRO }
}

/** A terminal callback belongs to the recording that produced it, including startup failures. */
internal object PressayKeyboardTerminal {
  // SUCCEEDED describes the voice pipeline. The keyboard still owns delivery until resetVoice.
  fun waiting(requestId: String, activeId: String?, recording: Boolean, phase: PressayRunPhase) =
    accepts(requestId, activeId, recording) && phase != PressayRunPhase.FAILED && phase != PressayRunPhase.IDLE

  fun accepts(requestId: String, activeId: String?, recording: Boolean) = recording && requestId == activeId
}

/** `refined` is a successful termination state; the blank can only be represented by an independent no-speech error and cannot be falsely represented as Empty. */
object PressayRefinedTextPolicy {
  fun accepts(text: String): Boolean = text.isNotBlank()
}

/** The RN host app, like the IME, also implements a shared recording duration limit within the native boundaries. */
object PressayNativeHardStopPolicy {
  fun remainingMs(elapsedSinceConfirmMs: Long): Long = (PressaySpeechTiming.MAX_RUN_MS - elapsedSinceConfirmMs.coerceAtLeast(0)).coerceAtLeast(0)
}

/**
 * The product mode of a run is determined by the entry: Tap the microphone capsule to dictate, hold it and slide up to select the language for translation.
 * Clicking the "Help me write" button is an instruction. The translation on the voice wire remains `dictation` plus `outputLanguage`, without adding an ASR mode.
 */
enum class PressayRunMode(val wireMode: String, val productMode: String) {
  DICTATION("dictation", "dictation"),
  TRANSLATION("dictation", "translation"),
  COMMAND("command", "command")
}

/** Intention of delivery of the command receipt writing. */
enum class PressayCommandDelivery { REPLACE, INSERT }

/**
 * Pure decision-making mode for commands.
 *
 * The selection is read only once for the `T_press` with the "Help me write" button. If it is not empty, it is frozen as a material, and if it cannot be read, there is no material. The write-back indicates the delivery intention.
 * In contrast to the current selection determination, no materials or other selections will be overwritten. The command takes into account the stability of the transcription; if there is no transcription, then the process reverts to the initial state. If both options are empty, it means “no command was received”.
 */
object PressayCommandModePolicy {
  fun frozenSelection(selected: String?): String? = selected?.takeIf { it.isNotEmpty() }

  /** The receipt for writing must clearly state the delivery intent. If there are no materials available, it can only be inserted. */
  fun delivery(wire: String?, frozen: String?): PressayCommandDelivery? = when (wire) {
    "replace" -> PressayCommandDelivery.REPLACE.takeUnless { frozen.isNullOrEmpty() }
    "insert" -> PressayCommandDelivery.INSERT
    else -> null
  }

  /**
   * Write-back decision: replace only when the frozen selection is non-empty and exactly matches the current selection word for word.
   * insert is used only when there is no selection at the time of pressing, and when there is no selection at the time of writing. [current] refers to the selection that is read as is at this moment.
   * null or empty string indicates no selection; otherwise, the host is not written.
   */
  fun canWriteBack(delivery: PressayCommandDelivery, frozen: String?, current: String?): Boolean = when (delivery) {
    PressayCommandDelivery.REPLACE -> !frozen.isNullOrEmpty() && current == frozen
    PressayCommandDelivery.INSERT -> frozen.isNullOrEmpty() && current.isNullOrEmpty()
  }

  fun instruction(transcript: String, refinedText: String): String? = transcript.trim().ifEmpty { refinedText.trim() }.takeIf { it.isNotEmpty() }

  /**
   * Historical lines with `mode`, optional `inputMode` and optional `command` (storage historical lines): New records must be written in this mode.
   * Write `inputMode` outside of the oral instructions; detailed instructions will be provided only when the frozen selection and oral instructions are both given.
   * Drop details if one is missing, but do not drop results. The command is only recorded in the local history, not on the host.
   */
  fun historyFields(mode: PressayRunMode, selection: String?, instruction: String?): Map<String, Any> = when {
    mode == PressayRunMode.DICTATION -> mapOf("mode" to "dictation")
    mode == PressayRunMode.TRANSLATION -> mapOf("mode" to "dictation", "inputMode" to "translation")
    selection.isNullOrEmpty() || instruction.isNullOrEmpty() -> mapOf("mode" to "command")
    else -> mapOf("mode" to "command", "command" to mapOf("original" to selection, "instruction" to instruction))
  }
}

/** Rewrite range chosen by holding the "Help me write" key and releasing on a block (RN `RewriteScope`). */
enum class PressayRewriteScope(val wire: String) {
  ALL("all"),
  PARAGRAPH("paragraph");

  companion object {
    fun of(wire: String?): PressayRewriteScope? = entries.firstOrNull { it.wire == wire }
  }
}

/**
 * A rewrite range of the host field, relative to the cursor: [before] UTF-16 units before the selection start, the
 * selection itself (empty when the cursor is collapsed), and [after] units after the selection end. That span is
 * [lead] + [text] + [gap]: [text] is the frozen command material, without the whitespace (blank lines included)
 * around it. Write-back replaces only [text]; [lead] and [gap] are never rewritten.
 */
data class PressayRewriteRange(
  val text: String,
  val before: Int,
  val after: Int,
  val gap: String = "",
  val lead: String = ""
)

/** Local-only identity of a bounded editor read. Never added to the command payload. */
internal data class RewriteAnchor(
  val start: Int, val end: Int, val left: String, val right: String, val range: PressayRewriteRange?
) {
  fun canReplace(selection: String?): Boolean =
    if (start == end) selection.isNullOrEmpty() else selection != null && selection == range?.text
}

/**
 * Pure range rules, identical on iOS and HarmonyOS.
 *
 * `ALL` is everything the host exposes around the cursor. `PARAGRAPH` is the line the cursor (or selection) is on:
 * from just after the previous line break to just before the next one; the line breaks themselves stay.
 * When that line is blank and nothing is selected (the cursor sits on an empty line, for example after pressing
 * Return a few times), `PARAGRAPH` walks back over the blank lines to the last line with text.
 * The material never starts or ends with whitespace: it stays in the host as [PressayRewriteRange.lead] and
 * [PressayRewriteRange.gap] (whitespace outside a selection only; a selection is always material as a whole).
 * A blank range is no material: the caller says so instead of recording.
 * Write-back recomputes the same scope around the current cursor and replaces only when the text is identical.
 */
object PressayRewriteRangePolicy {
  internal fun snapshot(
    scope: PressayRewriteScope, start: Int, end: Int, before: String, selected: String, after: String
  ): RewriteAnchor {
    require(start >= before.length && end - start == selected.length)
    val range = range(scope, before, selected, after)
    if (start != before.length) {
      require(scope == PressayRewriteScope.PARAGRAPH && range != null &&
        before.dropLast(range.before).any(::isLineBreak))
    }
    require(after.length < CONTEXT_LIMIT || (scope == PressayRewriteScope.PARAGRAPH && after.any(::isLineBreak)))
    require(range == null || range.text.length <= PREVIEW_LIMIT)
    return RewriteAnchor(start, end, before.takeLast(32), after.take(32), range)
  }

  /** Local read bound per side of the cursor; the material limit itself is enforced by the commands contract. */
  const val CONTEXT_LIMIT = 50_000

  fun range(scope: PressayRewriteScope, before: String, selected: String, after: String): PressayRewriteRange? {
    val head = when (scope) {
      PressayRewriteScope.ALL -> before
      PressayRewriteScope.PARAGRAPH -> before.substring(before.indexOfLast(::isLineBreak) + 1)
    }
    val tail = when (scope) {
      PressayRewriteScope.ALL -> after
      PressayRewriteScope.PARAGRAPH -> after.indexOfFirst(::isLineBreak).let { if (it < 0) after else after.substring(0, it) }
    }
    if (!(head + selected + tail).isBlank()) return trimmed(head, selected, tail)
    if (scope != PressayRewriteScope.PARAGRAPH || selected.isNotEmpty()) return null
    // A blank line: from the start of the last line above it with text, up to the cursor.
    val end = before.indexOfLast { !it.isWhitespace() }
    if (end < 0) return null
    val start = before.substring(0, end).indexOfLast(::isLineBreak) + 1
    return trimmed(before.substring(start), "", "")
  }

  /** The span head + selected + tail around the cursor, with the whitespace outside the selection split off. */
  private fun trimmed(head: String, selected: String, tail: String): PressayRewriteRange {
    val full = head + selected + tail
    val selectionStart = head.length
    val selectionEnd = head.length + selected.length
    var start = full.indexOfFirst { !it.isWhitespace() }
    var end = full.indexOfLast { !it.isWhitespace() } + 1
    if (selected.isNotEmpty()) {
      start = minOf(start, selectionStart)
      end = maxOf(end, selectionEnd)
    }
    // The replaced span is contiguous around the selection: whitespace between it and the material is rewritten.
    val spanStart = minOf(start, selectionStart)
    val spanEnd = maxOf(end, selectionEnd)
    return PressayRewriteRange(
      text = full.substring(start, end),
      before = selectionStart - spanStart,
      after = spanEnd - selectionEnd,
      gap = full.substring(end, spanEnd),
      lead = full.substring(spanStart, start)
    )
  }

  /** Edit layout preview bound: the preview scrolls, but the model is republished often and stays small. */
  const val PREVIEW_LIMIT = 10_000

  /** Head of the material for the edit layout preview, without splitting a surrogate pair. */
  fun preview(material: String): String {
    if (material.length <= PREVIEW_LIMIT) return material
    val end = if (material[PREVIEW_LIMIT - 1].isHighSurrogate()) PREVIEW_LIMIT - 1 else PREVIEW_LIMIT
    return material.substring(0, end)
  }

  private fun isLineBreak(char: Char): Boolean = char == '\n' || char == '\r' || char == '\u2028' || char == '\u2029'
}

/**
 * Pure judgment of translation targets: Only the translation targets commonly used for accounts are listed, with the keyboard set to read-only mode.
 */
object PressayTranslationTargets {
  /** Read-side normalization of account preference `translationLanguages`: Only keep non-empty language codes, remove duplicates, up to 3 items, and maintain the account order. */
  fun parse(saved: List<Any?>?): List<String> = saved.orEmpty().mapNotNull { (it as? String)?.takeIf(String::isNotBlank) }.distinct().take(MAX_TARGETS)

  /** The selected language must be one in the current account list; if not, it will be treated as a cancellation. */
  fun accepts(language: String?, targets: List<String>): Boolean = !language.isNullOrBlank() && language in targets

  /** Do not open the dictionary observation window; only dictate and write the window description. */
  fun opensObservation(mode: PressayRunMode): Boolean = mode == PressayRunMode.DICTATION

  /** The translation results for `raw_recovery` are not automatically generated by the system. They are listed in a history and a confirmation message is sent; the original spoken words are written directly as usual. */
  fun writesHost(mode: PressayRunMode, quality: String): Boolean = !(mode == PressayRunMode.TRANSLATION && quality == "raw_recovery")

  const val MAX_TARGETS = 3
}

/**
 * Pure data projection for recording qualifications; Android system queries focus on [PressayCapturePrerequisites].
 * Recording only requires microphone permission: Notifications permissions and switches are not prerequisites; recording visibility is determined by the system microphone indicator and key face.
 */
data class PressayCaptureDisclosure(
  val microphoneGranted: Boolean
) {
  fun blocker(): PressayCaptureBlocker? = if (!microphoneGranted) PressayCaptureBlocker.MICROPHONE_PERMISSION else null
}

enum class PressayCaptureBlocker {
  MICROPHONE_PERMISSION
}

enum class PressayNativeCaptureTerminal(val wireValue: String) {
  MICROPHONE_BUSY("microphone_busy"),
  USER_STOPPED("user_stopped")
}

object PressayChannelOutcomePolicy {
  fun isSilentEmpty(reason: String): Boolean = reason == "no_speech_detected"
}

enum class PressayConnectionFailureKind { NETWORK, SERVICE }

object PressayConnectionFailurePolicy {
  fun cooldownProvider(online: Boolean, failure: PressayProviderConnectFailure?, provider: String?): String? =
    provider.takeIf { online && failure != null }


  fun classify(validatedNetworkAvailable: Boolean): PressayConnectionFailureKind = if (validatedNetworkAvailable) PressayConnectionFailureKind.SERVICE else PressayConnectionFailureKind.NETWORK
}

/** `speech_connect_failed` Use only these five values in CLIENT_EVENT_FAILURE_REASON. */
enum class PressaySpeechConnectFailureReason(val wireValue: String) {
  NETWORK_UNAVAILABLE("network_unavailable"),
  TIMEOUT("timeout"),
  AUTHENTICATION_FAILED("authentication_failed"),
  SERVICE_UNAVAILABLE("service_unavailable"),
  UNKNOWN("unknown")
}

/**
 * After obtaining the grant, the structured facts with the provider cannot be connected: only the HTTP status code of the handshake, the rejection category emitted by the adapter, are taken.
 * States such as shutdown and timeout, without reading exception descriptions or provider response texts.
 */
sealed interface PressayProviderConnectFailure {
  /** HTTP status code returned by the provider during the handshake phase. */
  data class HttpStatus(val code: Int) : PressayProviderConnectFailure

  /** Failed frames in the provider agreement; [credentialRejected] indicates a non-retryable determination by the adapter. */
  data class Rejected(val credentialRejected: Boolean) : PressayProviderConnectFailure

  /** provider actively closes the connection before finalizing. */
  data object Closed : PressayProviderConnectFailure

  /** Socket timeout or local connection establishment deadline expired. */
  data object Timeout : PressayProviderConnectFailure

  /** Transmission failure without a handshake response, or unparseable provider frame. */
  data object Unknown : PressayProviderConnectFailure

  companion object {
    /** OkHttp `onFailure`: If there is a handshake response, the status code is obtained; otherwise, timeout is determined based on the exception type. */
    fun ofSocketFailure(httpStatus: Int?, error: Throwable): PressayProviderConnectFailure = when {
      httpStatus != null -> HttpStatus(httpStatus)
      error is SocketTimeoutException -> Timeout
      else -> Unknown
    }
  }
}

/**
 * Reporting gate for provider connection attempts that have been granted.
 *
 * The boundary is the first identification or progress message from the provider, not the first audio frame: The connection sends the cached audio as soon as it is opened.
 * Credentials, quotas, and concurrent request failures often arrive later than the first frame, still making it impossible to connect. The first message and failure are claimed at the same time.
 * Attempt to report at most once; successful confirmation and failed attempts are not clearly separated.
 */
internal class PressaySpeechConnectAttempts {
  private data class Attempt(val serial: Int, val provider: String)
  private val current = AtomicReference<Attempt?>(null)

  /** Open a provider socket that has been granted; [provider] is taken from the grant used in this operation. */
  fun open(serial: Int, provider: String) = current.set(Attempt(serial, provider))

  /** Attempt to be replaced or run to completion: previous attempts are no longer recognized for reporting. */
  fun clear() = current.set(null)

  /** The socket has received the first recognition or progress message: connected. Subsequent failures are not related to this event. */
  fun settle(serial: Int, event: ProviderDecodeEvent) {
    if (!settles(event)) return
    val attempt = current.get() ?: return
    if (attempt.serial == serial) current.compareAndSet(attempt, null)
  }

  /** Failed to claim once and returned to the provider; [serial] is null when attempting to claim now (connection expiration date). */
  fun claimFailure(serial: Int?): String? {
    val attempt = current.get() ?: return null
    if (serial != null && serial != attempt.serial) return null
    return if (current.compareAndSet(attempt, null)) attempt.provider else null
  }

  private fun settles(event: ProviderDecodeEvent): Boolean = when (event) {
    is ProviderDecodeEvent.Transcript, is ProviderDecodeEvent.AudioProgress, ProviderDecodeEvent.Finalized -> true
    ProviderDecodeEvent.Ready, is ProviderDecodeEvent.Failure -> false
  }
}

object PressaySpeechConnectFailurePolicy {
  /** The [PressayConnectionFailurePolicy] is shared for both offline judgment and connection failure classifications; device offline is prioritized over provider-side reasons. */
  fun reason(validatedNetworkAvailable: Boolean, failure: PressayProviderConnectFailure): PressaySpeechConnectFailureReason {
    if (PressayConnectionFailurePolicy.classify(validatedNetworkAvailable) == PressayConnectionFailureKind.NETWORK) {
      return PressaySpeechConnectFailureReason.NETWORK_UNAVAILABLE
    }
    return when (failure) {
      PressayProviderConnectFailure.Timeout -> PressaySpeechConnectFailureReason.TIMEOUT

      is PressayProviderConnectFailure.HttpStatus ->
        if (failure.code in 401..403) {
          PressaySpeechConnectFailureReason.AUTHENTICATION_FAILED
        } else {
          PressaySpeechConnectFailureReason.SERVICE_UNAVAILABLE
        }

      is PressayProviderConnectFailure.Rejected ->
        if (failure.credentialRejected) {
          PressaySpeechConnectFailureReason.AUTHENTICATION_FAILED
        } else {
          PressaySpeechConnectFailureReason.SERVICE_UNAVAILABLE
        }

      PressayProviderConnectFailure.Closed -> PressaySpeechConnectFailureReason.SERVICE_UNAVAILABLE

      PressayProviderConnectFailure.Unknown -> PressaySpeechConnectFailureReason.UNKNOWN
    }
  }
}

/** If there is an HTTP response, follow the contract action; only if there is no response at all, and the transmission/Socket fails, then inquire about the network status. */
object PressayHttpFailurePolicy {
  fun action(statusCode: Int, body: String?): PressayClientAction = if (statusCode == 401) {
    PressayClientAction.REAUTH
  } else {
    PressayClientAction.forCode(PressayNativeStrings.errorCodeOf(body))
  }
}

data class PressayQuotaSnapshot(val level: String, val periodEndsAt: String, val realtime: Boolean = false, val remaining: Int? = null)
data class PressayQuotaNotice(
  val level: String,
  val periodEndsAt: String,
  val hostSessionGeneration: Long = 0,
  val remaining: Int? = null
)

object PressayQuotaNoticePolicy {
  private fun rank(level: String): Int = when (level) {
    "low" -> 1
    "exhausted" -> 2
    else -> 0
  }

  /** Only the server configuration of /me is compared; local usage and ratios are not considered in the evaluation. */
  fun afterDelivery(
    before: PressayQuotaSnapshot?,
    after: PressayQuotaSnapshot?,
    currentOwnerId: String?,
    acknowledgedOwnerId: String?,
    acknowledgedPeriodEndsAt: String?,
    acknowledgedLevel: String?
  ): PressayQuotaNotice? {
    if (before == null || after == null || currentOwnerId.isNullOrBlank() ||
      before.periodEndsAt != after.periodEndsAt || before.realtime != after.realtime ||
      (after.realtime && (after.level != "low" || (after.remaining ?: 0) <= 0)) ||
      rank(after.level) <= rank(before.level)
    ) {
      return null
    }
    if (acknowledgedOwnerId == currentOwnerId &&
      after.periodEndsAt == acknowledgedPeriodEndsAt &&
      rank(acknowledgedLevel.orEmpty()) >= rank(after.level)
    ) {
      return null
    }
    return PressayQuotaNotice(after.level, after.periodEndsAt, remaining = after.remaining)
  }
}

/**
 * Preheated tickets are credentials issued by the account: The owner can retrieve them using the current read auth.json.
 * Compare with the owner at the time of issuance; if not equal, it is invalidated. TTL is just the second layer of protection and cannot replace the account comparison.
 */
object PressayWarmTicketPolicy {
  fun usable(
    issued: PressayAuthSnapshot,
    current: PressayAuthSnapshot,
    remainingMs: Long,
    minRemainingMs: Long
  ): Boolean = issued.ownerId != null && issued.accessToken != null && issued == current && remainingMs >= minRemainingMs
}

object PressayQuotaNoticeVisibility {
  fun canAcknowledge(expectedGeneration: Long, currentGeneration: Long, keyboardVisible: Boolean): Boolean = keyboardVisible && expectedGeneration == currentGeneration
}

/** The safe field switch and late arrival terminal can only claim a neutral discard receipt once. */
internal class PressaySecureDiscardGate {
  private var claimedGeneration: Long? = null

  @Synchronized fun claim(
    generation: Long,
    keyboardVisible: Boolean,
    secureInput: Boolean,
    hadConfirmedRun: Boolean
  ): Boolean {
    if (!keyboardVisible || !secureInput || !hadConfirmedRun || claimedGeneration == generation) return false
    claimedGeneration = generation
    return true
  }
}

internal enum class PressaySecureTransitionOutcome { NONE, CANCELLED, DISCARDED }

internal object PressaySecureTransitionPolicy {
  fun outcome(
    recording: Boolean,
    confirmed: Boolean,
    detachedFromUi: Boolean
  ): PressaySecureTransitionOutcome = when {
    detachedFromUi || (recording && confirmed) -> PressaySecureTransitionOutcome.DISCARDED
    recording -> PressaySecureTransitionOutcome.CANCELLED
    else -> PressaySecureTransitionOutcome.NONE
  }
}

object PressayAudioInterruptionPolicy {
  fun isFatalReadResult(readCount: Int): Boolean = readCount < 0
  fun isFatalSilencing(clientSilenced: Boolean): Boolean = clientSilenced

  fun isFatalFocusChange(
    change: Int,
    permanentLoss: Int,
    transientLoss: Int,
    duckLoss: Int
  ): Boolean = change == permanentLoss || change == transientLoss || change == duckLoss
}

enum class PressayDurationCue { NONE, GENTLE, URGENT, STOP }

internal object PressayTypingFeedback {
  fun pulse(enabled: Boolean, vibrate: () -> Unit) {
    if (!enabled) return
    try {
      vibrate()
    } catch (_: RuntimeException) {
      // Missing or denied vibration support must not interrupt typing.
    }
  }
}

/**
 * Keyboard List and Unique Voice Interface.
 *
 * The voice element is always the same: id `voice`; the historical direct writing surface `voice-direct` and the editing area surface `voice-composer`
 * Read and converge to this item in place, without repetition; for unknown IDs, only that line is discarded.
 */
object PressayKeyboardRoster {
  const val VOICE = "voice"

  /** Historical IDs for two voice aspects; only appear during reading migration, both converge to [VOICE]. */
  val LEGACY_VOICE_IDS = listOf("voice-direct", "voice-composer")

  /** The newly installed system defaults to having one item in the enabled list: Voice Interface. */
  fun defaultEnabledIds(): List<String> = listOf(VOICE)

  fun isVoicePane(id: String?): Boolean = id == VOICE

  fun initialPane(enabled: List<String>, saved: String?, continuing: String?): String =
    continuing?.takeIf { it in enabled }
      ?: VOICE.takeIf { it in enabled }
      ?: saved?.takeIf { it in enabled }
      ?: enabled.firstOrNull()
      ?: VOICE

  /**
   * Enabled list read-side normalization: Historical two voice surfaces converge into a single voice surface (second occurrence does not repeat).
   * Remove duplicates and discard IDs that are neither part of the voice aspect nor included in the typing catalog; also, switch the order of the segmenting bars.
   */
  fun normalizeEnabledIds(rawIds: List<String>, knownTypingIds: Set<String>): List<String> {
    val normalized = mutableListOf<String>()
    for (raw in rawIds) {
      val id = when {
        raw == VOICE || raw in LEGACY_VOICE_IDS -> VOICE
        raw in knownTypingIds -> raw
        else -> continue
      }
      if (id !in normalized) normalized.add(id)
    }
    return normalized
  }

  /** Two historically selected voice surfaces have been migrated to a unique voice surface; the remaining values remain unchanged (including null). */
  fun migrateSelectedId(raw: String?): String? = if (raw in LEGACY_VOICE_IDS) VOICE else raw
}

/** The hidden final state can be retained, but the old InputConnection must never be used as a deliverable target again. */
object PressayDetachedDeliveryPolicy {
  /** Direct writing without freezing the host: The keyboard is located in the host when the delivery is written to. Therefore, only visibility and connection are considered. */
  fun canCommitDirect(
    keyboardVisible: Boolean,
    detachedFromUi: Boolean,
    connectionAvailable: Boolean
  ): Boolean = keyboardVisible && !detachedFromUi && connectionAvailable
}

/** Pure function projection; three boundaries directly consume the generated [PressaySpeechTiming]. */
object PressayDurationPolicy {
  fun cueAt(phase: PressayRunPhase, elapsedMs: Long): PressayDurationCue {
    if (phase != PressayRunPhase.SUSTAINED) {
      return PressayDurationCue.NONE
    }
    val remainingMs = MAX_RUN_MS - elapsedMs
    return when {
      remainingMs <= 0 -> PressayDurationCue.STOP
      remainingMs <= URGENT_COUNTDOWN_MS -> PressayDurationCue.URGENT
      elapsedMs >= WARNING_AT_MS -> PressayDurationCue.GENTLE
      else -> PressayDurationCue.NONE
    }
  }

  private const val MAX_RUN_MS = PressaySpeechTiming.MAX_RUN_MS
  private const val WARNING_AT_MS = PressaySpeechTiming.WARNING_AT_MS
  private const val URGENT_COUNTDOWN_MS = PressaySpeechTiming.URGENT_COUNTDOWN_MS
}

/** The Stop notification from FGS always points to the current sole sound capture owner. The IME and the host app do not have separate button semantics. */
object PressayCaptureStopController {
  private var owner: Any? = null
  private var stopAction: (() -> Unit)? = null

  @Synchronized fun register(owner: Any, stopAction: () -> Unit) {
    this.owner = owner
    this.stopAction = stopAction
  }

  @Synchronized fun unregister(owner: Any) {
    if (this.owner === owner) {
      this.owner = null
      stopAction = null
    }
  }

  fun stop() {
    val action = synchronized(this) { stopAction }
    action?.invoke()
  }
}

/** Only contract actions that require processing by the host app provide an opening entry, no automatic retries. */
object PressayNotificationRecovery {
  fun forAction(action: PressayClientAction): PressayVoiceOutcome.Recovery = when (action) {
    PressayClientAction.WAIT_QUOTA -> PressayVoiceOutcome.Recovery.UPGRADE_PRO

    PressayClientAction.REAUTH,
    PressayClientAction.RESTART_FLOW, PressayClientAction.UPDATE_CLIENT -> PressayVoiceOutcome.Recovery.MAIN_APP

    else -> PressayVoiceOutcome.Recovery.NONE
  }
}
