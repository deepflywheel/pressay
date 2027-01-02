package com.deepflywheel.pressay

import java.io.IOException
import java.io.InterruptedIOException
import org.json.JSONArray
import org.json.JSONObject

/**
 * ASR diagnostics for one IME run, sent with its terminal product event (contracts `CLIENT_ASR_DIAGNOSTIC_FIELDS`).
 *
 * Mirrors the desktop accumulator (`voice-asr-diagnostics.ts`):
 * - The realtime branch starts as `not_attempted`. A step without a result marks it pending at that step; the first
 *   result wins and is never overwritten.
 * - At the terminal state ([freeze]) a pending realtime step becomes `cancelled`, a pending finish wait becomes
 *   `cancelled`, and a pending file recovery becomes `cancelled` at its current step.
 * - When the file path takes over while the realtime ticket (grant) is still pending, the realtime branch is recorded as
 *   `timeout` at `grant`, not `superseded`: it never got far enough to be withdrawn ([supersedeRealtime]).
 *
 * Every method is safe to call from any thread; nothing changes after [freeze].
 */
class PressayAsrDiagnostics(private val now: () -> Long = { System.nanoTime() / 1_000_000L }) {
  enum class RealtimeResult(val wireValue: String) {
    SUCCEEDED("succeeded"),
    EMPTY("empty"),
    ERROR("error"),
    TIMEOUT("timeout"),
    REJECTED("rejected"),
    INCOMPLETE("incomplete"),
    CANCELLED("cancelled"),
    SUPERSEDED("superseded"),
    NOT_ATTEMPTED("not_attempted")
  }

  enum class RealtimeStep(val wireValue: String) {
    PREPARE("prepare"),
    GRANT("grant"),
    CONNECT("connect"),
    STREAM("stream"),
    FINISH("finish")
  }

  enum class FinishResult(val wireValue: String) {
    FINALIZED("finalized"),
    CLOSED("closed"),
    TIMEOUT("timeout"),
    CANCELLED("cancelled"),
    ERROR("error")
  }

  enum class FileStep(val wireValue: String) {
    PREPARE("prepare"),
    GRANT("grant"),
    REQUEST("request"),
    COMPLETE("complete")
  }

  enum class FileResult(val wireValue: String) {
    SUCCEEDED("succeeded"),
    EMPTY("empty"),
    RECORDING_EMPTY("recording_empty"),
    RECORDING_INVALID("recording_invalid"),
    TIMEOUT("timeout"),
    CANCELLED("cancelled"),
    REJECTED("rejected"),
    UNAVAILABLE("unavailable"),
    ERROR("error")
  }

  /** Transport only. No URLs, credentials, provider messages or user content. */
  data class Connection(
    val provider: String,
    val startMs: Long,
    val durationMs: Long,
    val openedMs: Long?,
    val error: String?,
    val truncated: Boolean = false
  ) {
    fun json(): JSONObject = JSONObject()
      .put("kind", "realtime")
      .put("provider", provider)
      .put("startMs", startMs)
      .put("durationMs", durationMs)
      .put("stage", if (error == null) "ready" else if (openedMs != null) "upgrade" else "start")
      .put("headersMs", openedMs)
      .put("readyMs", if (error == null) durationMs else null)
      .put("error", error)
      .apply { if (truncated) put("truncated", true) }
  }

  private val origin = now()
  private var stop: Long? = null
  private var lastText: Long? = null
  private val metrics = mutableMapOf<String, Any>()
  private val attempts = mutableListOf<MutableMap<String, Any>>()
  private var phaseStart = 0L
  private var manualCount = 0
  private fun elapsed() = clampMs(now() - (stop ?: now()))
  @Synchronized fun stopped() {
    if (stop == null) stop = now()
    lastText?.let { metrics["lastResponseAgeMs"] = clampMs(now()-it) }
  }
  @Synchronized fun transcript() {
    lastText = now()
    metrics.putIfAbsent("firstTextMs", clampMs(now()-origin))
  }
  @Synchronized fun audio(bytes: Long, processed: Double) {
    metrics["submittedAudioMs"] = clampMs(bytes / 32)
    if (processed > 0) {
      metrics["processedAudioMs"] = clampMs(processed.toLong())
      metrics["pendingAudioMs"] = clampMs(bytes / 32 - processed.toLong())
    }
  }
  @Synchronized fun coverage(evidence: Map<String, Any>) {
    if (frozen == null) metrics.putAll(evidence)
  }
  @Synchronized fun milestone(key: String) { if (frozen == null) metrics[key] = elapsed() }
  @Synchronized fun partial() { metrics["partial"] = true }
  @Synchronized fun transport(error: Throwable) {
    if (!filePending || error !is PressayFileUpload.FileUploadFailure) return
    error.status?.let { attempts.lastOrNull()?.put("httpStatus", it) }
    attempts.lastOrNull()?.put("errorCategory", error.category)
  }
  private fun phase() {
    val key = when (fileStep) {
      FileStep.GRANT -> "grantMs"
      FileStep.REQUEST -> "requestMs"
      else -> null
    }
    if (key != null) attempts.lastOrNull()?.put(key, clampMs(now()-phaseStart))
    phaseStart = now()
  }
  private val connections = mutableListOf<Connection>()
  private var pendingConnection: Connection? = null

  @Synchronized fun connecting(provider: String) {
    if (frozen != null || provider !in ProviderAdapters.supportedProviderIds) return
    metrics["provider"] = provider
    pendingConnection = Connection(provider, clampMs(now() - origin), 0, null, null)
  }

  @Synchronized fun socketOpened() {
    val pending = pendingConnection ?: return
    pendingConnection = pending.copy(openedMs = clampMs(now() - origin - pending.startMs))
  }

  @Synchronized fun endConnection(error: String? = null) {
    val pending = pendingConnection ?: return
    pendingConnection = null
    if (connections.size == 16) {
      connections[0] = connections[0].copy(truncated = true)
      connections.removeAt(1)
    }
    connections.add(pending.copy(durationMs = clampMs(now() - origin - pending.startMs), error = error))
  }

  data class Snapshot(
    val realtimeAsrResult: RealtimeResult?,
    val realtimeAsrFailureStep: RealtimeStep?,
    val asrFinishWaitMs: Long?,
    val asrFinishResult: FinishResult?,
    val fileAsrWaitMs: Long?,
    val fileAsrFailureStep: FileStep?,
    val fileAsrResult: FileResult?,
    val realtimeGrantWaitMs: Long? = null,
    val realtimeGrantAttempts: Int? = null,
    val connections: List<Connection> = emptyList(),
    val runDiagnostics: Map<String, Any>? = null
  ) {
    /** Writes all nine contract fields; an unknown value is sent as JSON null. */
    fun putInto(body: JSONObject): JSONObject = body
      .apply { runDiagnostics?.let { put("runDiagnostics", JSONObject(it)) } }
      .apply { if (connections.isNotEmpty()) put("speechTrace", JSONArray(connections.map { it.json() })) }
      .put("realtimeAsrResult", realtimeAsrResult?.wireValue ?: JSONObject.NULL)
      .put("realtimeAsrFailureStep", realtimeAsrFailureStep?.wireValue ?: JSONObject.NULL)
      .put("asrFinishWaitMs", asrFinishWaitMs?.let(::clampMs) ?: JSONObject.NULL)
      .put("asrFinishResult", asrFinishResult?.wireValue ?: JSONObject.NULL)
      .put("fileAsrWaitMs", fileAsrWaitMs?.let(::clampMs) ?: JSONObject.NULL)
      .put("fileAsrFailureStep", fileAsrFailureStep?.wireValue ?: JSONObject.NULL)
      .put("fileAsrResult", fileAsrResult?.wireValue ?: JSONObject.NULL)
      // The two travel together: attempts is null exactly when the wait is.
      .put("realtimeGrantWaitMs", realtimeGrantWaitMs?.let(::clampMs) ?: JSONObject.NULL)
      .put(
        "realtimeGrantAttempts",
        realtimeGrantWaitMs?.let { realtimeGrantAttempts?.let(::clampAttempts) } ?: JSONObject.NULL
      )
  }

  private var realtimeResult: RealtimeResult? = RealtimeResult.NOT_ATTEMPTED
  private var realtimeFailureStep: RealtimeStep? = null
  private var realtimeStep: RealtimeStep? = null
  private var finishStartedAt: Long? = null
  private var finishWaitMs: Long? = null
  private var finishResult: FinishResult? = null
  private var fileStartedAt: Long? = null
  private var filePending = false
  private var fileStep = FileStep.PREPARE
  private var fileWaitMs: Long? = null
  private var fileFailureStep: FileStep? = null
  private var fileResult: FileResult? = null
  private var grantReported = false
  private var grantWaitMs: Long? = null
  private var grantAttempts: Int? = null
  private var frozen: Snapshot? = null

  /** The realtime step reached so far (pending or failed); null before the run confirmed. */
  @get:Synchronized val currentRealtimeStep: RealtimeStep? get() = realtimeStep

  /** Step without a result: the realtime branch is pending there. With a result: the first result wins. */
  @Synchronized fun reportRealtime(step: RealtimeStep?, result: RealtimeResult? = null) {
    if (frozen != null || (realtimeResult != null && realtimeResult != RealtimeResult.NOT_ATTEMPTED)) return
    realtimeStep = step ?: realtimeStep
    realtimeResult = result
    realtimeFailureStep = when (result) {
      null, RealtimeResult.SUCCEEDED, RealtimeResult.EMPTY, RealtimeResult.NOT_ATTEMPTED -> null
      else -> realtimeStep
    }
  }

  /** Individual socket failures have their own event. A replacement can still cover the full recording. */
  fun connectionAttemptEnded(failure: PressayProviderConnectFailure?, retry: Boolean) {
    if (failure == null) return
    val result = connectFailure(failure)
    endConnection(when (result) {
      RealtimeResult.TIMEOUT -> "timeout"
      RealtimeResult.REJECTED -> "rejected"
      else -> if (failure == PressayProviderConnectFailure.Closed) "closed" else "unknown"
    })
    if (!retry) failRealtime(result)
  }

  /** A failure at whatever step the realtime branch has reached. */
  @Synchronized fun failRealtime(result: RealtimeResult) = reportRealtime(realtimeStep, result)

  /**
   * The file path took over (won the race, or the realtime branch was withdrawn for it) while realtime was unfinished.
   * Still waiting for the ticket → `timeout` at `grant`; already connecting/streaming/finishing → `superseded`.
   */
  @Synchronized fun supersedeRealtime() {
    if (realtimeResult != null) return
    val step = realtimeStep ?: return
    if (step == RealtimeStep.GRANT || step == RealtimeStep.PREPARE) {
      reportRealtime(RealtimeStep.GRANT, RealtimeResult.TIMEOUT)
    } else {
      reportRealtime(step, RealtimeResult.SUPERSEDED)
    }
  }

  /**
   * How the run got its first realtime ticket: [stats] of the hedged request the run itself sent (success or
   * failure — the wait still happened), or null when it used a ticket already held (warm slot / prewarm) or never
   * sent one. Only the first report counts, so a later reconnect ticket never overwrites it.
   */
  @Synchronized internal fun reportGrantWait(stats: PressayTicketHedge.Stats?) {
    if (frozen != null || grantReported) return
    grantReported = true
    grantWaitMs = stats?.let { clampMs(it.elapsedMs) }
    grantAttempts = stats?.let { clampAttempts(it.attempts) }
  }

  /** The realtime finish was issued: the wait runs until [reportFinish] or the terminal state. */
  @Synchronized fun beginFinish(budgetMs: Long? = null) {
    if (frozen != null) return
    milestone("finishAtMs")
    budgetMs?.let { metrics["finishBudgetMs"] = clampMs(it) }
    finishStartedAt = now()
  }

  @Synchronized fun reportFinish(result: FinishResult) {
    val startedAt = finishStartedAt ?: return
    if (frozen != null) return
    milestone("finishEndMs")
    finishWaitMs = clampMs(now() - startedAt)
    finishResult = result
    finishStartedAt = null
  }

  /** Automatic file recovery started; the wait counts from its preparation. */
  @Synchronized fun beginFile(manual: Boolean = false, racing: Boolean = false, quota: Boolean = false) {
    if (frozen != null) return
    if (filePending) return
    metrics.putIfAbsent("trigger", if (quota) "quota" else if (racing) "race" else if (manual) "manual" else if (realtimeResult == RealtimeResult.INCOMPLETE) "incomplete" else "unavailable")
    if (manual) metrics["retryCount"] = ++manualCount
    if (attempts.size >= 12) attempts.removeAt(1)
    attempts.add(mutableMapOf("atMs" to elapsed(), "manual" to manual))
    fileStartedAt = now()
    phaseStart = now()
    filePending = true
    fileStep = FileStep.PREPARE
  }

  @Synchronized fun reportFileStep(step: FileStep) {
    if (frozen != null || !filePending) return
    if (step != fileStep) phase()
    if (step == FileStep.REQUEST) metrics["fileProvider"] = "elevenlabs"
    fileStep = step
  }

  /** The file attempt ended; only its first end is recorded. */
  @Synchronized fun reportFile(result: FileResult) {
    if (frozen != null || !filePending) return
    filePending = false
    phase()
    attempts.lastOrNull()?.apply {
      put("durationMs", clampMs(now() - (fileStartedAt ?: now())))
      put("step", fileStep.wireValue)
      put("result", result.wireValue)
    }
    if (manualCount > 0 && result == FileResult.SUCCEEDED) metrics["retrySuccessCount"] = 1
    if (fileResult != null) return
    fileWaitMs = clampMs(now() - (fileStartedAt ?: now()))
    fileResult = result
    fileFailureStep = if (result == FileResult.SUCCEEDED || result == FileResult.EMPTY) null else fileStep
  }

  /** The realtime branch won or the run ended: a file attempt still in flight is cancelled at its current step. */
  @Synchronized fun cancelFile() = reportFile(FileResult.CANCELLED)

  /** Terminal state: settles anything pending as cancelled and freezes the result. Idempotent. */
  @Synchronized fun freeze(): Snapshot {
    frozen?.let { return it }
    if (realtimeStep != null && realtimeResult == null) reportRealtime(realtimeStep, RealtimeResult.CANCELLED)
    if (finishStartedAt != null) reportFinish(FinishResult.CANCELLED)
    if (filePending) reportFile(FileResult.CANCELLED)
    endConnection("cancelled")
    return snapshot().also { frozen = it }
  }

  @Synchronized fun snapshot(): Snapshot {
    frozen?.let { return it }
    return Snapshot(
      realtimeResult,
      realtimeFailureStep,
      finishWaitMs,
      finishResult,
      fileWaitMs,
      fileFailureStep,
      fileResult,
      grantWaitMs,
      grantAttempts,
      connections.toList(),
      stop?.let {
        metrics["schemaVersion"] = 1
        metrics["terminalMs"] = elapsed()
        if (attempts.isNotEmpty()) metrics["attempts"] = attempts.map { it.toMap() }
        if (realtimeResult == RealtimeResult.INCOMPLETE) metrics["incompleteReason"] = "coverage"
        metrics["winner"] = when {
          metrics["partial"] == true -> "partial"
          attempts.any { it["result"] == "succeeded" } -> "file"
          realtimeResult == RealtimeResult.SUCCEEDED -> "realtime"
          else -> "none"
        }
        metrics.toMap()
      }
    )
  }

  companion object {
    private const val MAX_INT_MS = 2_147_483_647L
    private val MAX_GRANT_ATTEMPTS = PressaySpeechTicket.MAX_ATTEMPTS.toInt()

    fun clampMs(value: Long): Long = value.coerceIn(0L, MAX_INT_MS)

    fun clampAttempts(value: Int): Int = value.coerceIn(1, MAX_GRANT_ATTEMPTS)

    /**
     * Realtime ticket (grant) failure, as desktop's `reportGrantOutcome`: a server judgement on auth, quota or client
     * version (or HTTP 403/429) is `rejected`; no answer before the budget ran out is `timeout`; the run's own
     * cancellation is `cancelled`; anything else is `error`.
     */
    fun grantFailure(error: Throwable, action: PressayClientAction?, httpStatus: Int?): RealtimeResult = when {
      action == PressayClientAction.REAUTH ||
        action == PressayClientAction.WAIT_QUOTA ||
        action == PressayClientAction.UPDATE_CLIENT ||
        httpStatus == 403 || httpStatus == 429 -> RealtimeResult.REJECTED

      action != null -> RealtimeResult.ERROR

      isCancellation(error) -> RealtimeResult.CANCELLED

      error is InterruptedIOException -> RealtimeResult.TIMEOUT

      else -> RealtimeResult.ERROR
    }

    /** Provider connection failed before it was ready. */
    fun connectFailure(failure: PressayProviderConnectFailure): RealtimeResult = when (failure) {
      PressayProviderConnectFailure.Timeout -> RealtimeResult.TIMEOUT
      is PressayProviderConnectFailure.Rejected ->
        if (failure.credentialRejected) RealtimeResult.REJECTED else RealtimeResult.ERROR
      is PressayProviderConnectFailure.HttpStatus ->
        if (failure.code == 401 || failure.code == 403 || failure.code == 429) RealtimeResult.REJECTED else RealtimeResult.ERROR
      PressayProviderConnectFailure.Closed, PressayProviderConnectFailure.Unknown -> RealtimeResult.ERROR
    }

    /**
     * File recovery failure, as desktop's file-recovery classification. [cancelled]: the attempt was withdrawn by
     * the run (realtime won, run ended, owner changed) rather than failing on its own.
     */
    fun fileFailure(error: Throwable, cancelled: Boolean): FileResult = when {
      cancelled -> FileResult.CANCELLED

      error is PressayFileRecovery.RecordingFailure ->
        if (error.empty) FileResult.RECORDING_EMPTY else FileResult.RECORDING_INVALID

      error is PressayFileRecovery.Failure -> when {
        error.action == PressayClientAction.REAUTH ||
          error.action == PressayClientAction.WAIT_QUOTA ||
          error.action == PressayClientAction.UPDATE_CLIENT ||
          error.code == "forbidden" || error.code == "rate_limited" || error.code == "quota_exhausted" -> FileResult.REJECTED
        else -> FileResult.UNAVAILABLE
      }

      error is PressayFileUpload.FileUploadFailure -> when {
        error.outcome == "rejected" -> FileResult.REJECTED
        error.timedOut -> FileResult.TIMEOUT
        else -> FileResult.ERROR
      }

      isCancellation(error) -> FileResult.CANCELLED

      error is InterruptedIOException -> FileResult.TIMEOUT

      error is IOException -> FileResult.UNAVAILABLE

      else -> FileResult.ERROR
    }

    /** OkHttp reports `Call.cancel()` as an IOException with this message. */
    private fun isCancellation(error: Throwable): Boolean =
      error is IOException && error !is InterruptedIOException && error.message == "Canceled"
  }
}
