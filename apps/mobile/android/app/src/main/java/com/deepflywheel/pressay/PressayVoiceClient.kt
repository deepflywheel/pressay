package com.deepflywheel.pressay

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.deepflywheel.pressay.audio.LiveOpusEncoder
import java.io.ByteArrayOutputStream
import java.net.URI
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject

/**
 * Provider-Direct voice client for the Android IME.
 *
 * The original PCM only flows to the grant statement for the provider's own domain WebSocket; Pressay WebSocket
 * Only standardized transcription events are accepted. Confirmed recordings are preserved using the account storage option, and file restoration requires separate authorization.
 * The provider agreement is uniquely mapped to PressayProviderAdapters (a mirror implementation of the speech package).
 */
class PressayVoiceClient(
  private val context: Context,
  callback: Callback,
  private val networkState: PressayNetworkState = AndroidPressayNetworkState(context)
) {
  interface Callback {
    fun onPhase(phase: PressayRunPhase)
    fun onLevel(level: Float)
    fun onLive(liveText: String, partialText: String)
    fun onWarning(remainingMs: Long, urgent: Boolean)
    fun onTerminal(requestId: String, outcome: PressayVoiceOutcome)
    fun onQuotaNotice(notice: PressayQuotaNotice)
    fun onRetryReady(id: String, temporary: Boolean) {}
    fun onDeliveryWait(requestId: String, quota: Boolean) {}
  }

  private data class Grant(
    val provider: String,
    val model: String,
    val credentialSecret: String,
    val websocketUrl: String,
    val expiresAt: Long
  )
  private data class Ticket(
    val baseUrl: String,
    /** Identity issued by the server when creating a run; start is no longer declared, history and rewrite are linked together using it. */
    val runId: String,
    val path: String,
    val value: String,
    val expiresAt: Long,
    val grant: Grant,
    val quotaAware: Boolean,
    val segmented: Boolean,
    /** The login that issued the ticket, even if the same owner signs in again. */
    val issuedAuth: PressayAuthSnapshot,
    val preferenceAtIssue: String
  )
  private enum class ConnectionState { NOT_STARTED, CONNECTING, READY, CLOSED }
  private class VoiceStartException(
    val action: PressayClientAction,
    val code: String? = null,
    /** HTTP status of the ticket rejection; null when no request was sent (no token / consent). */
    val httpStatus: Int? = null,
    val continuation: Boolean = false
  ) : IllegalStateException(action.wireValue)

  private val store = PressayStore.forContext(context)
  private val clientEvents by lazy { PressayClientEventClient(context) }

  /** Provider connection attempts with grants claimed: Identified by socket number, failure before the first recognition or progress message can be reported at most once. */
  private val connectAttempts = PressaySpeechConnectAttempts()
  private val nativeStrings = PressayNativeStrings(context)
  private val http = OkHttpClient.Builder().addInterceptor(PressayVersionPolicy.interceptor(context))
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(20, TimeUnit.SECONDS)
    .build()

  /** Ticket and /me requests. A ticket request is hedged ([PressayTicketHedge]): each attempt narrows the timeouts to what is left of the shared budget. */
  private val ticketHttp = http.newBuilder()
    .callTimeout(PressaySpeechTicket.TIMEOUT_MS, TimeUnit.MILLISECONDS)
    .readTimeout(PressaySpeechTicket.TIMEOUT_MS, TimeUnit.MILLISECONDS)
    .build()
  private val main = Handler(Looper.getMainLooper())
  private val recording = AtomicBoolean(false)
  private val terminated = AtomicBoolean(false)
  private val deliveryWaitAnnounced = AtomicBoolean(false)
  private val audioLock = Any()

  @Volatile private var callback = callback

  @Volatile private var visiblePhase = PressayRunPhase.IDLE

  /** Has the first compliant PCM been produced? The condition "sustained" only applies when both "confirmed + samples produced" are met. */
  @Volatile private var firstCompliantPcmDelivered = false
  private var audioRecord: AudioRecord? = null

  @Volatile private var audioThread: Thread? = null
  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var audioFocusListener: AudioManager.OnAudioFocusChangeListener? = null
  private var audioFocusRequest: AudioFocusRequest? = null
  private var recordingCallback: AudioManager.AudioRecordingCallback? = null
  private var pressaySocket: WebSocket? = null
  private var providerSocket: WebSocket? = null
  private var runId = ""

  @Volatile var serverRunId: String? = null
    private set

  /** Idempotent keys that are preheated at the same time; invalidated after successful execution. */
  @Volatile private var pendingRunRequest: Pair<PressayAuthSnapshot, String>? = null
  private var startedAt = 0L
  private var stoppedAt = 0L

  @Volatile private var stoppedAtNanos = 0L

  @Volatile private var confirmed = false

  @Volatile private var stopped = false

  @Volatile private var inputSealed = false

  @Volatile private var pressayReady = false

  @Volatile private var providerReady = false

  @Volatile private var connectionsReady = false

  @Volatile private var sentAnyAudio = false

  /** When the mic is stolen, audio has already been sent: terminate the process instead of failing. */
  @Volatile private var truncatedByMicrophone = false

  @Volatile private var sentLeadingBoundary = false

  @Volatile private var fallbackAttempted = false

  @Volatile private var quotaBackup = false

  @Volatile private var finishRequested = false

  @Volatile private var providerFinalized = false

  @Volatile private var connectionGeneration = 0

  @Volatile private var connectionState = ConnectionState.NOT_STARTED
  private val recordings = PressayRecordingStore.forContext(context)
  private val fileRecovery = PressayFileRecovery(context)
  private var runAuthSnapshot = PressayAuthSnapshot(null, null)

  private fun runAuthorized() = store.authSnapshot() == runAuthSnapshot && store.hasDataSendingConsent(runAuthSnapshot.ownerId)
  private var localRecording = false

  @Volatile private var fileRecoveryEnabled = false

  @Volatile private var fileRecoveryRequired = false

  @Volatile private var quotaContinuationTicket: String? = null
  private val continuationRequestIds = PressayContinuationRequestIds()

  @Volatile private var asrRace = PressayAsrRace()

  /** Realtime/file ASR diagnostics of the current run; frozen at its terminal state and read by the terminal product event. */
  @Volatile private var asrDiagnostics = PressayAsrDiagnostics()

  @Volatile private var filePending = false

  @Volatile private var fileEmpty = false

  @Volatile private var processedAudioMs = 0.0

  @Volatile private var submittedProtocolBytes = 0L
  private var previousStreamsAudioBytes = 0L

  @Volatile private var recordedSamples = 0L
  private var fallbackStart: Runnable? = null
  private var fileTextChannelActive = false

  @Volatile private var recoveredFileText: String? = null
  private var currentProvider: String? = null
  private var currentAdapter: ProviderAdapter? = null
  private var connectionDeadlineAt = 0L
  private var config = JSONObject()
  private val preReadyAudio = ByteArrayOutputStream()
  private val warmLock = Any()
  private var warmTicket: Ticket? = null
  private var warmFuture: CompletableFuture<Ticket>? = null
  private var warmEnabled = false
  private var warmGeneration = 0
  private var capturedAudioBytes = 0L
  private var sentAudioBytes = 0L
  private var committedRaw = ""
  private var pendingSegment = ""

  @Volatile private var segmentedFlow = false
  private var segmentedSnapshot: PressaySegmentedSnapshot? = null
  private var segmentedAsrPartial = ""

  @Volatile private var unsafeRealtime = false
  private var segmentedDeadlineReached = false
  private var recordingStoppedSent = false
  private var stopSent = false
  private var draftRevision = 0
  private var formattedSnapshot = ""
  private var acceptedRawChars = 0
  private var draftQuality = "formatted"
  private var quotaOwnerId: String? = null
  private var quotaBeforeFuture: CompletableFuture<PressayQuotaSnapshot?>? = null
  private var runHostSessionGeneration = 0L
  private val rawHistory = PressayRawHistory()

  /** The provider flow is disconnected after being ready and has not yet stopped: The disconnected frames remain in the standby queue, waiting for new flows. */
  @Volatile private var streamLost = false

  /** A dropped stream took audio it may never have finalized: with file recovery allowed, the stop goes to the file. */
  @Volatile private var knownAudioGap = false

  /** Truncated forcibly `T_stop`: Audio was not sent, and partial results were abandoned. Only text channel re-delivery remains `stop`. */
  private var reconnecting = false
  private var reconnectInFlight = false
  private var reconnectAttempt = 0
  private var reconnectDeadlineArmed = false

  /** Serial number of each socket: Continues the replacement of old connections. The late callback should not be applied to new connections; the connection order is separate. */
  @Volatile private var textSocketSerial = 0

  @Volatile private var providerSocketSerial = 0

  private val maxStop = Runnable { stop() }
  private val connectionTimeout = Runnable {
    if (connectionState == ConnectionState.CONNECTING) {
      // When the provider is ready and only the text channel remains, the Pressay channel timeout is not counted as a failure in the provider's connection establishment.
      val report = if (providerReady) null else claimConnectFailureReport(PressayProviderConnectFailure.Timeout)
      // Only the realtime ASR side counts: still waiting for the ticket (grant) or the provider (connect).
      if (!providerReady) asrDiagnostics.connectionAttemptEnded(PressayProviderConnectFailure.Timeout, retry = false)
      failConnection(timedOut = true)
      report?.invoke()
    }
  }
  private val reconnectTick = Runnable { reconnect() }

  /** Continued budget independent timing after termination: When changing tickets or creating consecutive cards, the budget still needs to be paid upon expiration. */
  private val reconnectDeadline = Runnable {
    synchronized(asrRace) { if (reconnecting && !terminated.get()) giveUpReconnect() }
  }

  /** Each text connection is waiting for the final draft: the new connection after continuation will be recalculated. */
  private val terminalTimeout = Runnable {
    synchronized(asrRace) {
      if (connectionState != ConnectionState.CLOSED) {
        if (segmentedFlow && localSegmentedText().isNotBlank()) {
          deliverLocalRaw()
        } else {
          fail(serviceFailureMessage(), PressayVoiceOutcome.FailureKind.TIMEOUT)
        }
      }
    }
  }
  private val segmentedAsrDeadline = Runnable {
    synchronized(asrRace) {
      if (!terminated.get() && asrRace.winner == null && stopped) {
        if (asrRace.fileStarted) cancelFileAttempt(report = true)
        if (segmentedFlow && inputSealed && config.optString("mode") != "command" && localSegmentedText().isNotBlank()) {
          finishSegmentedAtDeadline()
        } else {
          asrDiagnostics.reportFinish(PressayAsrDiagnostics.FinishResult.TIMEOUT)
          fail(serviceFailureMessage(), PressayVoiceOutcome.FailureKind.TIMEOUT, allowFile = false)
        }
      }
    }
  }
  private val warningTick = object : Runnable {
    override fun run() {
      if (stopped) return
      val remaining = MAX_DURATION_MS - elapsedDuration()
      val cue = PressayDurationPolicy.cueAt(visiblePhase, elapsedDuration())
      if (cue == PressayDurationCue.GENTLE || cue == PressayDurationCue.URGENT) {
        callback.onWarning(remaining.coerceAtLeast(0), cue == PressayDurationCue.URGENT)
      }
      if (remaining > 0) {
        main.postDelayed(
          this,
          if (cue == PressayDurationCue.GENTLE) {
            (remaining - PressaySpeechTiming.URGENT_COUNTDOWN_MS).coerceAtLeast(1_000)
          } else {
            1_000
          }
        )
      }
    }
  }

  fun setHostSessionGeneration(generation: Long) {
    runHostSessionGeneration = generation
  }

  private class WarmAccount(
    val auth: PressayAuthSnapshot,
    val until: Long,
    val result: CompletableFuture<PressayQuotaSnapshot?>
  )

  @Volatile private var warmAccount: WarmAccount? = null

  // Prepare account capabilities and an optional server grant, never a run or socket.
  fun prewarm() {
    val auth = store.authSnapshot()
    val token = auth.accessToken ?: return
    if (auth.ownerId == null || !store.hasDataSendingConsent(auth.ownerId)) return
    val now = SystemClock.elapsedRealtime()
    if (warmAccount?.let { it.auth == auth && now < it.until } != true) {
      val future = loadQuotaSnapshotAsync(token) ?: return
      val slot = WarmAccount(auth, now + PressaySpeechTicket.ACCOUNT_WARM_MS, future)
      warmAccount = slot
      future.whenCompleteAsync { snapshot, _ ->
        if (snapshot == null) {
          if (warmAccount === slot) warmAccount = null
        } else if (snapshot.realtime && snapshot.level != "exhausted" && warmAccount === slot &&
          SystemClock.elapsedRealtime() < slot.until && auth == store.authSnapshot() && store.hasDataSendingConsent(auth.ownerId)
        ) {
          runCatching {
            val body = JSONObject()
              .put("preferredProviderId", store.preferences(auth.ownerId).optString("speechProvider", "auto"))
              .put("supportedProviderIds", JSONArray(ProviderAdapters.supportedProviderIds))
            val request = Request.Builder()
              .url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/speech/runs/prepare-grant")
              .header("X-DF-Client", PressayVersionPolicy.header)
              .header("X-DF-Client-Capabilities", "quota-backup")
              .header("Authorization", "Bearer $token")
              .post(body.toString().toRequestBody(JSON))
              .build()
            ticketHttp.newCall(request).execute().close()
          }
        }
      }
    }
    if (knownFileRecovery?.takeIf { it.first == store.ownerId() }?.second != false) return
    warmEnabled = true
    // The tickets retained during the suspension can be reused directly, with only the scrolling and timing needs to be updated again.
    val kept = synchronized(warmLock) { warmTicket?.takeIf(::isWarmUsable) }
    if (kept != null) scheduleWarmRefresh(kept, warmGeneration) else ensureWarmTicket()
  }

  /**
   * Keyboard retract: Pauses scrolling, replaces with a new one, and retries if there are failures. However, issued and unexpired tickets are retained.
   * Re-signing every time allows an account to reach the maximum number of active sessions on the server before the credentials expire, and any subsequent requests will be rejected.
   */
  fun pauseWarm() {
    warmAccount = null
    warmEnabled = false
    main.removeCallbacks(warmRefresh)
    main.removeCallbacks(warmRetry)
  }

  private fun ensureWarmTicket(force: Boolean = false) {
    val generation: Int
    val future: CompletableFuture<Ticket>
    synchronized(warmLock) {
      // The temporarily stored bills of the current or upcoming accounts will be voided first, and then reheated as needed; no bills from the previous account will be left in the slot.
      val ready = warmTicket
      if (ready != null && !isWarmUsable(ready)) warmTicket = null
      if (!warmEnabled || (!force && warmTicket != null)) return
      if (warmFuture != null) return
      generation = warmGeneration
      future = CompletableFuture()
      warmFuture = future
    }
    thread(name = "pressay-ticket-warm", isDaemon = true) {
      try {
        val ticket = requestTicketWithRefresh(null, prewarm = true, abandoned = { generation != warmGeneration })
        var stored = false
        synchronized(warmLock) {
          if (warmEnabled && generation == warmGeneration && isWarmUsable(ticket)) {
            warmTicket = ticket
            stored = true
          }
        }
        future.complete(ticket)
        if (stored) scheduleWarmRefresh(ticket, generation) else scheduleWarmRetry(generation)
      } catch (error: Throwable) {
        future.completeExceptionally(error)
        scheduleWarmRetry(generation)
      } finally {
        synchronized(warmLock) {
          if (warmFuture === future) warmFuture = null
        }
      }
    }
  }

  private fun claimWarmTicket(avoidProvider: String?): Ticket? {
    warmEnabled = false
    main.removeCallbacks(warmRefresh)
    main.removeCallbacks(warmRetry)
    synchronized(warmLock) {
      val ready = warmTicket
      if (ready != null && ready.grant.provider != avoidProvider && isWarmUsable(ready)) {
        warmTicket = null
        return ready
      }
      warmTicket = null
    }
    val pending = synchronized(warmLock) { if (avoidProvider == null) warmFuture else null }
    if (pending != null) {
      try {
        val ready = pending.get(PressaySpeechTicket.TIMEOUT_MS, TimeUnit.MILLISECONDS)
        if (ready.grant.provider != avoidProvider && isWarmUsable(ready)) return ready
      } catch (_: Throwable) {}
    }
    return null
  }

  /** Availability = The issued account is the one used to read the auth.json file, and the TTL has not expired (Comparison before receiving the ticket). */
  private fun isWarmUsable(ticket: Ticket): Boolean = ticket.preferenceAtIssue == store.preferences(ticket.issuedAuth.ownerId).optString("speechProvider", "auto") && PressayWarmTicketPolicy.usable(
    ticket.issuedAuth,
    store.authSnapshot(),
    ticket.expiresAt - System.currentTimeMillis(),
    WARM_MIN_REMAINING_MS
  )

  private val warmRefresh = Runnable { ensureWarmTicket(force = true) }
  private val warmRetry = Runnable { ensureWarmTicket(force = true) }

  private fun scheduleWarmRefresh(ticket: Ticket, generation: Int) {
    if (!warmEnabled || generation != warmGeneration) return
    main.removeCallbacks(warmRefresh)
    main.postDelayed(
      warmRefresh,
      (ticket.expiresAt - System.currentTimeMillis() - WARM_REFRESH_BEFORE_MS).coerceAtLeast(1_000)
    )
  }

  private fun scheduleWarmRetry(generation: Int) {
    if (!warmEnabled || generation != warmGeneration) return
    main.removeCallbacks(warmRetry)
    main.postDelayed(warmRetry, WARM_RETRY_MS)
  }

  fun prepare(
    auth: PressayAuthSnapshot,
    pressAtTicks: Long,
    requestedRunId: String = UUID.randomUUID().toString(),
    mode: PressayRunMode = PressayRunMode.DICTATION,
    inputContext: JSONObject? = null
  ) {
    if (recording.get() || pressaySocket != null || providerSocket != null) return
    if (store.authSnapshot() != auth || !store.hasDataSendingConsent(auth.ownerId)) {
      callback.onTerminal(
        requestedRunId,
        PressayVoiceOutcome.Failed(
          PressayVoiceOutcome.FailureKind.INPUT_BLOCKED,
          nativeStrings.get(R.string.error_data_sending_consent_required),
          PressayVoiceOutcome.Recovery.MAIN_APP
        )
      )
      return
    }
    val blocker = PressayCapturePrerequisites.inspect(context).blocker()
    if (blocker != null) {
      val outcome = when (blocker) {
        PressayCaptureBlocker.MICROPHONE_PERMISSION -> PressayVoiceOutcome.Failed(
          PressayVoiceOutcome.FailureKind.MICROPHONE_PERMISSION,
          nativeStrings.get(R.string.error_microphone_permission),
          PressayVoiceOutcome.Recovery.MAIN_APP
        )
      }
      callback.onTerminal(requestedRunId, outcome)
      return
    }
    startedAt = pressAtTicks
    terminated.set(false)
    stoppedAt = 0L
    stoppedAtNanos = 0L
    confirmed = false
    localRecording = false
    fileRecoveryRequired = false
    knownAudioGap = false
    quotaContinuationTicket = null
    continuationRequestIds.reset()
    retryReady = false
    asrRace = PressayAsrRace()
    asrDiagnostics = PressayAsrDiagnostics()
    deliveryWaitAnnounced.set(false)
    filePending = false
    fileEmpty = false
    audioEncodingFailed = false
    processedAudioMs = 0.0
    submittedProtocolBytes = 0L
    previousStreamsAudioBytes = 0L
    recordedSamples = 0L
    fileTextChannelActive = false
    recoveredFileText = null
    stopped = false
    firstCompliantPcmDelivered = false
    inputSealed = false
    pressayReady = false
    providerReady = false
    connectionsReady = false
    sentAnyAudio = false
    truncatedByMicrophone = false
    sentLeadingBoundary = false
    fallbackAttempted = false
    quotaBackup = false
    finishRequested = false
    providerFinalized = false
    stopReconnecting()
    main.removeCallbacks(terminalTimeout)
    rawHistory.clear()
    main.removeCallbacks(segmentedAsrDeadline)
    segmentedFlow = false
    segmentedSnapshot = null
    segmentedAsrPartial = ""
    unsafeRealtime = false
    segmentedDeadlineReached = false
    recordingStoppedSent = false
    stopSent = false
    streamLost = false
    connectionState = ConnectionState.NOT_STARTED
    connectionDeadlineAt = 0L
    connectAttempts.clear()
    currentProvider = null
    currentAdapter = null
    committedRaw = ""
    pendingSegment = ""
    draftRevision = 0
    formattedSnapshot = ""
    acceptedRawChars = 0
    draftQuality = "formatted"
    runAuthSnapshot = auth
    quotaOwnerId = runAuthSnapshot.ownerId
    // Eligibility is refreshed with each oral statement of /me; before refreshing, the same account's previous known conclusions are used. Otherwise, eligibility cannot be checked when the network is unavailable.
    // File recovery is deemed unavailable just when it is most needed.
    fileRecoveryEnabled = knownFileRecovery?.takeIf { it.first == runAuthSnapshot.ownerId }?.second ?: false
    quotaBeforeFuture = warmAccount?.takeIf {
      it.auth == auth && SystemClock.elapsedRealtime() < it.until
    }?.result ?: loadQuotaSnapshotAsync(auth.accessToken)
    warmAccount = null
    config = PressayWirePayloads.startConfig(
      outputLanguage = "auto",
      displayLocale = store.displayLocale(),
      // Read and save the value as is, parsed and run by the product task constructor, without writing back to account preferences.
      spokenLanguages = store.preferences(auth.ownerId).optJSONArray("spokenLanguages") ?: JSONArray(),
      // Extended read-only derivative: Injection vocabulary written by the host app, filtered soft-deletion, sorted, and trimmed to the upper limit;
      // Each item is in the format of `{word, heardAs}`. It is organized by misheard, not by ASR bias.
      // The learned words are also carried forward with the next run before the host app is merged.
      vocabulary = auth.ownerId?.let { store.vocabularyWithLearned(it) } ?: JSONArray(),
      // Action frozen at T_press: The result of edit is a command, and the server transcribes the final draft for delivery without further processing.
      mode = mode.wireMode,
      context = inputContext
    )
    serverRunId = null
    runId = requestedRunId
    transitionTo(PressayRunPhase.PREPARING)
    synchronized(audioLock) {
      preReadyAudio.reset()
      capturedAudioBytes = 0L
      sentAudioBytes = 0L
    }
    startRecording()
  }

  /**
   * The target language for running in `T_confirm` is `start`, and it is not released until confirmed.
   * The server only recognizes the output language specified in `start`, so it should be written into the configuration before networking. Oral instructions and commands are not transmitted, so `auto` should be maintained.
   */
  fun confirm(outputLanguage: String? = null, practice: Boolean = false) {
    if (!recording.get() || confirmed || stopped) return
    if (outputLanguage != null) config.put("outputLanguage", outputLanguage)
    try {
      val inputMode = if (config.optString("mode") == "command") "command" else if (config.optString("outputLanguage", "auto") != "auto") "translation" else "dictation"
      localRecording = recordings.begin(runId, inputMode, runAuthSnapshot, allowTransient = true, practice = practice)
      synchronized(audioLock) {
        val candidate = preReadyAudio.toByteArray()
        if (localRecording && candidate.isNotEmpty()) recordings.append(runId, candidate, candidate.size)
        confirmed = true
      }
    } catch (_: Throwable) {
      fail(serviceFailureMessage(), allowFile = false)
      return
    }
    // T_speak selects the later of "confirmation + first compliant PCM": Phase migration will be performed when the samples arrive first.
    // Unconfirmed candidates (including the long-press prompt state) remain in the preparing state and should not be expanded for recording.
    if (firstCompliantPcmDelivered && visiblePhase == PressayRunPhase.PREPARING) {
      transitionTo(PressayRunPhase.SUSTAINED)
    }
    val elapsed = elapsedDuration()
    connectionState = ConnectionState.CONNECTING
    connectionDeadlineAt = SystemClock.uptimeMillis() + (PRE_READY_AUDIO_MAX_MS - elapsed).coerceAtLeast(0)
    armConnectionDeadline()
    main.postDelayed(maxStop, (MAX_DURATION_MS - elapsed).coerceAtLeast(0))
    main.postDelayed(warningTick, (WARNING_AT_MS - elapsed).coerceAtLeast(0))
    beginConnectionAttempt(null)
  }

  private fun beginConnectionAttempt(avoidProvider: String?) {
    if (connectionState != ConnectionState.CONNECTING) return
    pressayReady = false
    providerReady = false
    connectionsReady = false
    providerFinalized = false
    finishRequested = false
    sentLeadingBoundary = false
    val generation = ++connectionGeneration
    // The realtime branch now waits for its ticket (grant); a provider fallback starts over from here.
    asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.GRANT)
    requestAndOpen(avoidProvider, generation)
  }

  private fun requestAndOpen(avoidProvider: String?, generation: Int) {
    // Bound to this run: a ticket thread outliving it must not write into the next run's diagnostics.
    val diagnostics = asrDiagnostics
    // Set only when this run itself sent the hedged ticket request; a warm/prewarmed ticket leaves it null.
    var grantStats: PressayTicketHedge.Stats? = null
    val abandoned = { generation != connectionGeneration || terminated.get() }
    thread(name = "pressay-ticket", isDaemon = true) {
      try {
        if (avoidProvider == null && knownFileRecovery?.first != runAuthSnapshot.ownerId) {
          runCatching { quotaBeforeFuture?.get(PRE_READY_AUDIO_MAX_MS / 2, java.util.concurrent.TimeUnit.MILLISECONDS) }
        }
        if (generation != connectionGeneration || connectionState != ConnectionState.CONNECTING) return@thread
        val useWarm = knownFileRecovery?.takeIf { it.first == runAuthSnapshot.ownerId }?.second == false
        val cooling = if (avoidProvider == null && store.preferences(runAuthSnapshot.ownerId).optString("speechProvider", "auto") == "auto") currentAvoidProvider() else null
        val ticket = (if (useWarm && avoidProvider == null) claimWarmTicket(cooling) else null)
          ?: requestTicketWithRefresh(avoidProvider ?: cooling, initialFallback = avoidProvider != null, abandoned = abandoned, onGrantSettled = { grantStats = it })
        // The run's first ticket decides realtimeGrantWaitMs/Attempts; later reconnect tickets are ignored (first wins).
        diagnostics.reportGrantWait(grantStats)
        if (generation != connectionGeneration || connectionState != ConnectionState.CONNECTING) return@thread
        if (ticket.quotaAware) quotaContinuationTicket = ticket.value
        openConnections(ticket, generation)
      } catch (error: Throwable) {
        // A failed ticket wait still happened (null if it failed before any request was sent). An abandoned one
        // (connection replaced, run ended) never got its answer: a truncated sample would skew the hedge-delay p95.
        if (!abandoned()) diagnostics.reportGrantWait(grantStats)
        if (generation != connectionGeneration || connectionState != ConnectionState.CONNECTING) return@thread
        // The hedge is over (every attempt answered or failed): record the grant failure now, with its real reason.
        val rejection = error as? VoiceStartException
        val grantResult = PressayAsrDiagnostics.grantFailure(error, rejection?.action, rejection?.httpStatus)
        asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.GRANT, grantResult)
        val capturedAuth = runAuthSnapshot
        if (store.authSnapshot() != capturedAuth) return@thread
        if (recoverRejectedContinuation(rejection)) return@thread
        val quotaExhausted = error is VoiceStartException && error.code == "quota_exhausted"
        val canUseBackup = quotaExhausted && localRecording && quotaContinuationTicket == null &&
          (fileRecoveryEnabled || capturedAuth.accessToken?.let { requestQuotaSnapshot(it)?.realtime } == true)
        if (generation != connectionGeneration || terminated.get() || store.authSnapshot() != capturedAuth) return@thread
        if (canUseBackup) {
          main.post {
            if (generation != connectionGeneration || terminated.get() || connectionState != ConnectionState.CONNECTING) return@post
            fileRecoveryRequired = true
            connectionState = ConnectionState.CLOSED
            closeConnectionsForReplacement()
            synchronized(audioLock) { preReadyAudio.reset() }
            quotaBackup = true
            if (stopped) recoverFile()
          }
        } else if (error is VoiceStartException) {
          // HTTP has provided stable actions: 401/429/retry_later, all of which retain real actionable descriptions.
          // No longer to be discarded in the network classifier for socket/transfer failures.
          fail(
            nativeStrings.forAction(error.action, error.code),
            PressayVoiceOutcome.FailureKind.forAction(error.action, error.httpStatus),
            recovery = PressayNotificationRecovery.forAction(error.action),
            allowFile = error.action == PressayClientAction.RETRY_LATER
          )
        } else {
          handleConnectionFailure(generation, grantTimedOut = grantResult == PressayAsrDiagnostics.RealtimeResult.TIMEOUT)
        }
      }
    }
  }

  /** IME not renewed (auth mobile version stored): 401 indicates that the host app should be opened for renewal or relogin. */
  private fun requestTicketWithRefresh(
    avoidProvider: String?,
    prewarm: Boolean = false,
    initialFallback: Boolean = false,
    abandoned: () -> Boolean = { false },
    onGrantSettled: ((PressayTicketHedge.Stats) -> Unit)? = null
  ): Ticket {
    // Pre-network comparison and credential retrieval are from the same origin: The owner and token are retrieved from the same auth.json.
    // Use the same snapshot to bind the ticket and to authorize the request.
    val auth = store.authSnapshot()
    val accessToken = auth.accessToken
      ?: throw VoiceStartException(PressayClientAction.REAUTH)
    if ((!prewarm && auth != runAuthSnapshot) || !store.hasDataSendingConsent(auth.ownerId)) {
      throw VoiceStartException(PressayClientAction.REAUTH)
    }
    return createTicket(auth.ownerId, accessToken, avoidProvider, prewarm, abandoned, onGrantSettled, initialFallback)
  }

  /**
   * One hedged ticket request ([PressayTicketHedge]): every attempt carries the same requestId, so the server merges
   * concurrent duplicates and replays an issued one instead of minting a second grant. Any HTTP answer settles it.
   */
  private fun createTicket(
    issuedOwnerId: String?,
    accessToken: String,
    avoidProvider: String?,
    prewarm: Boolean,
    abandoned: () -> Boolean,
    onGrantSettled: ((PressayTicketHedge.Stats) -> Unit)? = null,
    initialFallback: Boolean = false
  ): Ticket {
    val baseUrl = PressayMobileRuntimeModule.apiBaseUrl(context)
    // Idempotent keys preheated at the same time: retry after timeout and invalidate if successful; changing the candidate set is considered a new preheating.
    // Limit continuation exception: Fixed according to the source ticket, retry (including switching homes) for reuse, to avoid hitting "continuation ticket already used".
    val issuedAuth = PressayAuthSnapshot(issuedOwnerId, accessToken)
    val preferenceAtIssue = store.preferences(issuedOwnerId).optString("speechProvider", "auto")
    val continuationTicket = if (prewarm) null else quotaContinuationTicket
    val requestId = if (continuationTicket != null) {
      continuationRequestIds.idFor(continuationTicket)
    } else if (avoidProvider != null) {
      UUID.randomUUID().toString()
    } else {
      synchronized(warmLock) {
        pendingRunRequest?.takeIf { it.first == issuedAuth }?.second
          ?: UUID.randomUUID().toString().also { pendingRunRequest = issuedAuth to it }
      }
    }
    // OkHttp can set headers during the handshake phase: declaring capabilities rather than identities, with the server routing based on these capabilities.
    // Declared that this mirror achieves true adaptation of the provider; only server-side candidates can be reduced.
    val body = PressayWirePayloads.createSpeechRun(
      requestId,
      avoidProvider,
      ProviderAdapters.supportedProviderIds,
      prewarm,
      continuationTicket,
      initialFallback,
      preferenceAtIssue
    )
    val request = Request.Builder()
      .url("$baseUrl/api/v1/speech/runs")
      .header("X-DF-Client", PressayVersionPolicy.header)
      .header("X-DF-Client-Capabilities", "quota-backup")
      .apply {
        if (!prewarm && config.optString("mode") != "command") header("X-DF-Speech-Flow", "segmented")
      }
      .header("Authorization", "Bearer $accessToken")
      .post(body.toString().toRequestBody(JSON))
      .build()
    val ticket = PressayTicketHedge.execute(ticketHttp, request, abandoned, onSettled = onGrantSettled) { response ->
      if (!response.isSuccessful) {
        val failure = PressayTicketFailureReader.read(response)
        throw VoiceStartException(failure.action, failure.code, response.code, continuationTicket != null)
      }
      val payload = JSONObject(response.body?.string() ?: throw IllegalStateException(nativeStrings.get(R.string.error_voice_response_empty)))
      val rawGrant = payload.getJSONObject("providerGrant")
      val grant = Grant(
        provider = rawGrant.getString("provider"),
        model = rawGrant.getString("model"),
        credentialSecret = rawGrant.getString("credentialSecret"),
        websocketUrl = rawGrant.getString("websocketUrl"),
        expiresAt = parseTimestamp(rawGrant.getString("expiresAt"))
      )
      require(!initialFallback || grant.provider != avoidProvider)
      require(ProviderAdapters.supportedProviderIds.contains(grant.provider))
      require(grant.credentialSecret.length >= 16)
      require(isTrustedProviderEndpoint(grant))
      Ticket(
        baseUrl,
        payload.getString("runId"),
        payload.getString("channelPath"),
        payload.getString("ticket"),
        minOf(parseTimestamp(payload.getString("expiresAt")), grant.expiresAt),
        grant,
        (payload.optString("flow") == "segmented" || fileRecoveryEnabled) && !prewarm,
        payload.optString("flow") == "segmented",
        // The account captured at the time of binding initiation (the same snapshot as the token) instead of when used: before the warm slot falls.
        // Compare it with the current read owner both before (ensureWarmTicket) and after claiming (claimWarmTicket).
        // (PressayWarmTicketPolicy), switching accounts between round trips results in ticket abandonment.
        issuedAuth,
        preferenceAtIssue
      )
    }
    // Only a usable ticket ends this idempotency key; a timeout or rejection keeps it for the next request.
    synchronized(warmLock) {
      if (pendingRunRequest?.second == requestId) pendingRunRequest = null
    }
    return ticket
  }

  private fun openConnections(ticket: Ticket, generation: Int) {
    if (generation != connectionGeneration || connectionState != ConnectionState.CONNECTING) return
    if (ticket.issuedAuth != runAuthSnapshot || !runAuthorized()) return
    serverRunId = ticket.runId
    // The ticket arrived: the realtime branch moves on to connecting the provider.
    asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.CONNECT)
    currentProvider = ticket.grant.provider
    // The Adapter has internal state (language weight / task id), which is created each time a connection is established.
    currentAdapter = ProviderAdapters.create(ticket.grant.provider)
    pressayReady = false
    providerReady = false
    connectionsReady = false
    providerFinalized = false
    openPressaySocket(ticket, generation)
    armSegmentedAsrDeadline()
    openProviderSocket(ticket.grant, generation)
  }

  private fun openPressaySocket(ticket: Ticket, generation: Int) {
    openTextSocket(ticket.baseUrl, ticket.path, ticket.value, generation, false, ticket.segmented)
  }

  /** [replayRunId] is non-empty, indicating the continuation of a new run. After being ready, the Raw History is replayed first, followed by the restoration and forwarding. */
  private fun openTextSocket(
    baseUrl: String,
    path: String,
    value: String,
    generation: Int,
    fileInput: Boolean,
    segmentedTicket: Boolean = false,
    replayRunId: String? = null
  ) {
    val segmented = !fileInput && segmentedTicket && config.optString("mode") != "command"
    val resume = segmentedSnapshot.takeIf { segmented && replayRunId != null }
    segmentedFlow = segmented
    if (!segmented) segmentedSnapshot = null
    recordingStoppedSent = false
    stopSent = false
    val websocketBase = baseUrl.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://")
    val request = Request.Builder().url("$websocketBase$path?ticket=$value").header("X-DF-Client", PressayVersionPolicy.header).build()
    val serial = ++textSocketSerial
    val current = { generation == connectionGeneration && serial == textSocketSerial }
    var ready = false
    pressaySocket?.cancel()
    pressaySocket = http.newWebSocket(
      request,
      object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          if (!current()) return
          // The "run" identity has been incorporated into the path (issued by the server), while "start" only declares the configuration. The protocol does not have a version number.
          webSocket.send(PressayWirePayloads.start(config, segmented, resume).toString())
        }

        override fun onMessage(webSocket: WebSocket, text: String) = synchronized(asrRace) {
          if (!current()) return
          try {
            val message = JSONObject(text)
            when (message.optString("type")) {
              "ready" -> {
                ready = true
                pressayReady = true
                if (!sendRecordingStopped(webSocket)) return@synchronized
                if (replayRunId != null) {
                  // The newly run revision is recalculated from version 1. The segmentation only replays the stable transcription after the confirmed cursor.
                  serverRunId = replayRunId
                  draftRevision = 0
                  formattedSnapshot = resume?.formattedText.orEmpty()
                  acceptedRawChars = resume?.acceptedRawChars ?: 0
                  for (final in rawHistory.replay(acceptedRawChars)) {
                    if (!webSocket.send(final.toString())) {
                      loseChannel(serial)
                      return@synchronized
                    }
                  }
                }
                if (fileInput) {
                  webSocket.send(PressayWirePayloads.stop().toString())
                } else if (segmentedDeadlineReached) {
                  sendStop()
                } else {
                  maybeActivate(generation)
                }
                if (replayRunId != null) reconnectProgress()
              }

              "transcript" -> {
                // The contract ensures two sections do not overlap: only concatenation, no slicing.
                committedRaw = message.optString("committedText")
                pendingSegment = message.optString("pendingText")
                emitLive()
              }

              "draft_snapshot" -> {
                val revision = message.optInt("revision")
                if (revision > draftRevision) {
                  draftRevision = revision
                  formattedSnapshot = message.optString("formattedText")
                  acceptedRawChars = message.optInt("acceptedRawChars").coerceAtLeast(0)
                  draftQuality = message.optString("quality", "formatted")
                  if (segmented) {
                    segmentedSnapshot = PressaySegmentedSnapshot(formattedSnapshot, acceptedRawChars, message.optString("rest"))
                  }
                  emitLive()
                }
              }

              "refining" -> transitionTo(PressayRunPhase.REFINING)

              "refined" -> { asrDiagnostics.milestone("refinementEndMs"); complete(message) }

              "error" -> message.optString("reason").let { reason ->
                when {
                  PressayChannelOutcomePolicy.isSilentEmpty(reason) -> completeEmpty()

                  // The retryable error only terminates the connection, not the oral narration: ticket replacement.
                  !fileInput && ready && message.optBoolean("retryable") -> loseChannel(serial)

                  !fileInput && replayRunId != null && message.optBoolean("retryable") -> reconnectAttemptFailed()

                  else -> fail(voiceErrorMessage(reason), PressayVoiceOutcome.FailureKind.forAction(PressayClientAction.forCode(reason)), allowFile = reason == "upstream_unavailable")
                }
              }
            }
          } catch (_: Throwable) {
            fail(serviceFailureMessage())
          }
        }

        override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
          onTextSocketLost(generation, serial, fileInput, ready, replayRunId != null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          if (connectionState != ConnectionState.CLOSED) onTextSocketLost(generation, serial, fileInput, ready, replayRunId != null)
        }
      }
    )
  }

  /** The failure to establish a connection with the file channel occurs along the original path; after becoming ready, the connection is disconnected and continues; a new connection during the continuation is only counted as one failure attempt. */
  private fun onTextSocketLost(generation: Int, serial: Int, fileInput: Boolean, ready: Boolean, replay: Boolean): Unit = synchronized(asrRace) {
    if (generation != connectionGeneration || serial != textSocketSerial) return
    when {
      fileInput || (!ready && !replay) -> handleConnectionFailure(generation)
      ready -> loseChannel(serial)
      else -> reconnectAttemptFailed()
    }
  }

  @Volatile private var audioEncodingFailed = false
  private var liveOpusEncoder: LiveOpusEncoder? = null

  private fun sessionInput(grant: Grant) = ProviderSessionInput(
    model = grant.model,
    credentialSecret = grant.credentialSecret,
    websocketUrl = grant.websocketUrl,
    sampleRateHz = SAMPLE_RATE,
    terms = providerTerms(config.optJSONArray("vocabulary")).also { terms ->
      if (grant.provider == "soniox" && terms.length() < PressayStore.DICTIONARY_INJECTION_LIMIT &&
        (0 until terms.length()).none { terms.optString(it).equals("Pressay", ignoreCase = true) }) {
        terms.put("Pressay")
      }
    },
    languageHints = config.optJSONArray("spokenLanguages") ?: JSONArray()
  )

  /**
   * Injection Vocabulary → Provider Bias Words. ASR recognizes only string forms of words: `heardAs` is a misheard form.
   * feeding a bias will only bring the wrong results closer; it only appears in the prompts that are organized in the cloud.
   */
  private fun providerTerms(vocabulary: JSONArray?): JSONArray {
    val terms = JSONArray()
    if (vocabulary == null) return terms
    for (index in 0 until vocabulary.length()) {
      val word = vocabulary.optJSONObject(index)?.optString("word")?.trim() ?: continue
      if (word.isNotEmpty()) terms.put(word)
    }
    return terms
  }

  private fun openProviderSocket(grant: Grant, generation: Int) {
    val adapter = currentAdapter
    if (adapter == null) {
      asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.PREPARE, PressayAsrDiagnostics.RealtimeResult.ERROR)
      handleConnectionFailure(generation)
      return
    }
    val serial = ++providerSocketSerial
    val current = { generation == connectionGeneration && serial == providerSocketSerial }
    providerSocket?.cancel()
    try {
      synchronized(audioLock) {
        liveOpusEncoder?.close()
        liveOpusEncoder = LiveOpusEncoder()
      }
    } catch (_: Throwable) {
      audioEncodingFailed = true
      asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.PREPARE, PressayAsrDiagnostics.RealtimeResult.ERROR)
      fail(serviceFailureMessage())
      return
    }
    processedAudioMs = 0.0
    previousStreamsAudioBytes += submittedProtocolBytes
    submittedProtocolBytes = 0L
    val input = sessionInput(grant)
    val request = Request.Builder().url(adapter.buildUrl(input)).apply {
      adapter.headers(input).forEach { (name, value) -> header(name, value) }
    }.build()
    // The provider is taken from the grant used in this process; this connection fails before the first identification or progress message, and a report is made accordingly.
    if (!fallbackAttempted && !streamLost) {
      val halfBudgetMs = (connectionDeadlineAt - SystemClock.uptimeMillis()).coerceIn(0L, PressaySpeechTicket.CONNECT_TIMEOUT_MS) / 2
      val timeoutMs = if (grant.provider == "soniox") minOf(halfBudgetMs, PressaySpeechTicket.SONIOX_PRIMARY_CONNECT_TIMEOUT_MS) else halfBudgetMs
      main.postDelayed({
        synchronized(asrRace) {
          if (current() && !providerReady && !terminated.get()) {
            handleProviderFailure(generation, serial, PressayProviderConnectFailure.Timeout)
          }
        }
      }, timeoutMs)
    }
    val diagnostics = asrDiagnostics
    diagnostics.connecting(grant.provider)
    connectAttempts.open(serial, grant.provider)
    providerSocket = http.newWebSocket(
      request,
      object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          if (!current()) return
          diagnostics.socketOpened()
          adapter.openMessages(input).forEach { webSocket.send(it) }
          if (adapter.readyOnOpen) onProviderReady(generation, serial)
        }

        override fun onMessage(webSocket: WebSocket, text: String) = synchronized(asrRace) {
          if (!current()) return
          try {
            adapter.decode(JSONObject(text)).forEach { event -> handleProviderEvent(event, generation, serial) }
          } catch (_: Throwable) {
            handleProviderFailure(generation, serial, PressayProviderConnectFailure.Unknown)
          }
        }

        override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
          handleProviderFailure(generation, serial, PressayProviderConnectFailure.ofSocketFailure(response?.code, error))
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          if (!providerFinalized && connectionState != ConnectionState.CLOSED) {
            handleProviderFailure(generation, serial, PressayProviderConnectFailure.Closed)
          }
        }
      }
    )
  }

  /** First establish the double connection activation along the edge; for the newly opened stream, fill the 200ms boundary first, then empty and disconnect the audio queued during the disconnection period. */
  private fun onProviderReady(generation: Int, serial: Int): Unit = synchronized(asrRace) {
    if (generation != connectionGeneration || serial != providerSocketSerial) return
    asrDiagnostics.endConnection()
    providerReady = true
    if (!streamLost) {
      maybeActivate(generation)
      return
    }
    streamLost = false
    synchronized(audioLock) { connectionsReady = true }
    if (!drainAudio(includeTail = false)) {
      onDrainFailure()
      return
    }
    if (stopped && inputSealed) finishProvider()
    reconnectProgress()
  }

  /**
   * First connection attempt failed along the backup path; the ready stream was interrupted and continued; new streams during the continuation failed, counted as only one attempt failure.
   * The failure before the first identification or progress message is reported as a connection failure at the current moment. The report is sent only after the recovery and backup retries are initiated.
   */
  private fun handleProviderFailure(
    generation: Int,
    serial: Int,
    failure: PressayProviderConnectFailure
  ): Unit = synchronized(asrRace) {
    if (generation != connectionGeneration || serial != providerSocketSerial || connectionState == ConnectionState.CLOSED) return
    val report = claimConnectFailureReport(failure, serial)
    when {
      streamLost -> {
        asrDiagnostics.connectionAttemptEnded(failure, retry = true)
        currentProvider?.let(::noteProviderFailure)
        reconnectAttemptFailed()
      }

      !connectionsReady -> {
        handleConnectionFailure(generation, failure)
      }

      else -> onStreamFailure(closed = failure == PressayProviderConnectFailure.Closed)
    }
    report?.invoke()
  }

  /**
   * Grant received, connection failed before receiving the first identification or progress message from the provider:
   * The cached audio has been sent and reported; each connection attempt can only be claimed once, as determined at the moment of failure; the returned send action only operates in the background thread.
   * Failed to establish the text channel, interruption after the first message, user cancellation, and termination of security fields cannot be claimed.
   */
  private fun claimConnectFailureReport(failure: PressayProviderConnectFailure, serial: Int? = null): (() -> Unit)? {
    if (terminated.get()) return null
    val provider = connectAttempts.claimFailure(serial) ?: return null
    val reason = PressaySpeechConnectFailurePolicy.reason(networkState.isValidatedOnline(), failure)
    val ownerId = runAuthSnapshot.ownerId
    return { runCatching { clientEvents.reportSpeechConnectFailed(provider, reason, ownerId) } }
  }

  private fun handleProviderEvent(event: ProviderDecodeEvent, generation: Int, serial: Int) = synchronized(asrRace) {
    if (generation != connectionGeneration || serial != providerSocketSerial || terminated.get() || asrRace.winner != null) return
    // The first recognition or progress message indicates the attempt has been terminated: any subsequent failures will be considered as disconnections, not as connection failures.
    connectAttempts.settle(serial, event)
    when (event) {
      is ProviderDecodeEvent.Ready -> onProviderReady(generation, serial)

      is ProviderDecodeEvent.AudioProgress -> synchronized(audioLock) {
        processedAudioMs = PressaySpeechFallbackPolicy.advanceProgressMs(
          processedAudioMs,
          event.processedAudioMs,
          submittedProtocolBytes / 2,
          SAMPLE_RATE
        )
      }

      is ProviderDecodeEvent.Transcript -> sendTranscript(event)

      is ProviderDecodeEvent.Finalized -> handleProviderFinalized(generation)

      is ProviderDecodeEvent.Failure -> handleProviderFailure(
        generation,
        serial,
        PressayProviderConnectFailure.Rejected(credentialRejected = !event.retryable)
      )
    }
  }

  private fun maybeActivate(generation: Int) {
    if (generation != connectionGeneration || !pressayReady || !providerReady || connectionsReady || segmentedDeadlineReached) return
    synchronized(audioLock) {
      if (connectionsReady) return
      connectionsReady = true
      connectionState = ConnectionState.READY
      main.removeCallbacks(connectionTimeout)
    }
    asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.STREAM)
    if (!drainAudio(includeTail = false)) {
      fail(serviceFailureMessage())
      return
    }
    if (stopped && inputSealed) finishProvider()
  }

  /** Unique sending entrance: The lock-empty mode ensures that the new frame cannot cross the preparatory frame during the switch. */
  private fun sendProviderAudio(socket: WebSocket, pcm: ByteArray): Boolean = synchronized(audioLock) {
    val bytes = try {
      (liveOpusEncoder ?: error("audio_encoding_failed")).encode(pcm)
    } catch (_: Throwable) {
      audioEncodingFailed = true
      return@synchronized false
    }
    bytes.isEmpty() || (runAuthorized() && socket.send(bytes.toByteString()))
  }

  private fun drainAudio(includeTail: Boolean): Boolean = synchronized(audioLock) {
    if (!connectionsReady || connectionState != ConnectionState.READY) return@synchronized false
    val socket = providerSocket ?: return@synchronized false
    if (!sentLeadingBoundary) {
      if (!sendProviderAudio(socket, ByteArray(BOUNDARY_SILENCE_BYTES))) return@synchronized false
      sentLeadingBoundary = true
      submittedProtocolBytes += BOUNDARY_SILENCE_BYTES
    }
    val bytes = preReadyAudio.toByteArray()
    val targetBytes = providerNetworkFrameBytes()
    var offset = 0
    while (bytes.size - offset >= targetBytes || (includeTail && offset < bytes.size)) {
      val sourceBytes = minOf(targetBytes, bytes.size - offset)
      val frame = if (sourceBytes == targetBytes || currentAdapter?.providerId == "soniox") {
        bytes.copyOfRange(offset, offset + sourceBytes)
      } else {
        bytes.copyOfRange(offset, bytes.size).copyOf(targetBytes)
      }
      if (!sendProviderAudio(socket, frame)) return@synchronized false
      if (!sentAnyAudio && sourceBytes > 0) {
        sentAnyAudio = true
        // When the data channel is disconnected, the first frame signal is discarded along with the disconnection; the transcription itself is preserved by replaying from the Raw History.
        if (pressayReady) pressaySocket?.send(PressayWirePayloads.asrStarted().toString())
      }
      sentAudioBytes += sourceBytes
      submittedProtocolBytes += frame.size
      offset += sourceBytes
    }
    preReadyAudio.reset()
    if (offset < bytes.size) preReadyAudio.write(bytes, offset, bytes.size - offset)
    true
  }

  /** The contract is defined only at `language` on `transcript_final`; the “partial” schema is a strict schema, and the language provided by the provider is discarded in this context. */
  private fun sendTranscript(event: ProviderDecodeEvent.Transcript) {
    asrDiagnostics.transcript()
    if (connectionState == ConnectionState.CLOSED) return
    val offsetMs = kotlin.math.round(previousStreamsAudioBytes * 1000.0 / PCM_BYTES_PER_SECOND)
    val startMs = if (segmentedFlow) event.startMs?.plus(offsetMs) else null
    val endMs = if (segmentedFlow) event.endMs?.plus(offsetMs) else null
    if (event.isFinal) rawHistory.add(event.text, event.language, startMs, endMs)
    if (segmentedFlow) {
      segmentedAsrPartial = if (event.isFinal) "" else event.text
      emitLive()
      if (!event.isFinal) return
    }
    // Disconnect during stable final, replay with the next cursor.
    if (!pressayReady) return
    val type = if (event.isFinal) "transcript_final" else "transcript_partial"
    val message = PressayWirePayloads.transcript(type, event.text, event.language, startMs, endMs)
    if (pressaySocket?.send(message.toString()) != true) loseChannel(textSocketSerial)
  }

  /** No freezing of text before the snapshot arrives: It has been determined that the entire text will be displayed as a processing tail (speech runs draft_snapshot). */
  private fun emitLive() {
    val snapshot = segmentedSnapshot.takeIf { segmentedFlow }
    val liveText = snapshot?.formattedText ?: if (draftRevision > 0) formattedSnapshot else ""
    val frozenRawLength = snapshot?.acceptedRawChars ?: if (draftRevision > 0) acceptedRawChars else 0
    val tail = if (segmentedFlow) {
      rawHistory.text().drop(frozenRawLength) + segmentedAsrPartial
    } else {
      committedRaw.drop(frozenRawLength) + pendingSegment
    }
    main.post { callback.onLive(liveText, tail) }
  }

  @Synchronized private fun transitionTo(next: PressayRunPhase, notify: Boolean = true) {
    val previous = visiblePhase
    if (previous == next) return
    check(previous.canTransitionTo(next)) {
      "illegal visible voice phase transition: ${previous.wireValue} -> ${next.wireValue}"
    }
    visiblePhase = next
    if (notify) main.post { callback.onPhase(next) }
  }

  /** Cancel is the orthogonal outcome; to maintain the six-state legal migration, the activity phase first concludes internally to refining and then returns to idle in silence. */
  private fun transitionCancelledToIdle() {
    when (visiblePhase) {
      PressayRunPhase.PREPARING -> transitionTo(PressayRunPhase.IDLE, notify = false)

      PressayRunPhase.SUSTAINED -> {
        transitionTo(PressayRunPhase.REFINING, notify = false)
        transitionTo(PressayRunPhase.IDLE, notify = false)
      }

      PressayRunPhase.REFINING -> transitionTo(PressayRunPhase.IDLE, notify = false)

      PressayRunPhase.IDLE -> Unit

      PressayRunPhase.SUCCEEDED, PressayRunPhase.FAILED -> transitionTo(PressayRunPhase.IDLE, notify = false)
    }
  }

  private fun startRecording() {
    if (recording.getAndSet(true)) return
    try {
      if (!requestAudioFocus()) {
        failMicrophoneBusy()
        return
      }
      PressayAudioForegroundService.start(context)
      val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      val recorder = AudioRecord(
        MediaRecorder.AudioSource.MIC,
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        maxOf(PressayMobileRuntimeModule.FRAME_BYTES * 2, minimum * 2)
      )
      if (recorder.state != AudioRecord.STATE_INITIALIZED) throw IllegalStateException(nativeStrings.get(R.string.error_microphone_init))
      audioRecord = recorder
      registerSilenceCallback(recorder)
      recorder.startRecording()
      PressayCaptureStopController.register(this) { stop() }
      audioThread = thread(name = "pressay-keyboard-audio", isDaemon = true) {
        val buffer = ByteArray(PressayMobileRuntimeModule.FRAME_BYTES / 10)
        var readyDelivered = false
        var lastLevelAt = 0L
        while (recording.get()) {
          val count = recorder.read(buffer, 0, buffer.size)
          if (PressayAudioInterruptionPolicy.isFatalReadResult(count)) {
            failMicrophoneBusy()
            break
          }
          if (count == 0) continue
          val keptCount = authorizedByteCount(count, SystemClock.elapsedRealtimeNanos(), stoppedAtNanos)
          if (keptCount <= 0) continue
          if (!readyDelivered) {
            readyDelivered = true
            firstCompliantPcmDelivered = true
            // Single click semantics: The recording remains sustained, and the click stops only after another click;
            // The unconfirmed candidates are not run. The samples are processed first, and only facts are recorded. The migration will be completed by confirm().
            if (confirmed && visiblePhase == PressayRunPhase.PREPARING) {
              transitionTo(PressayRunPhase.SUSTAINED)
            }
          }
          val now = SystemClock.uptimeMillis()
          if (now - lastLevelAt >= LEVEL_INTERVAL_MS) {
            lastLevelAt = now
            val level = pcmLevel(buffer, keptCount)
            main.post { callback.onLevel(level) }
          }
          var overflow = false
          var drain = false
          try {
            synchronized(audioLock) {
              if (confirmed && localRecording) recordings.append(runId, buffer, keptCount)
              if (!fileRecoveryRequired) {
                if (!connectionsReady && preReadyAudio.size() + keptCount > PRE_READY_MAX_BYTES) {
                  overflow = true
                } else {
                  preReadyAudio.write(buffer, 0, keptCount)
                  capturedAudioBytes += keptCount
                  drain = connectionsReady
                }
              }
            }
          } catch (_: Throwable) {
            fail(serviceFailureMessage(), allowFile = false)
            break
          }
          // A replacement stream cannot fill a gap caused by a full queue.
          if (overflow) {
            if (streamLost) truncate() else fail(serviceFailureMessage())
          } else if (drain && !drainAudio(includeTail = false)) {
            onDrainFailure()
          }
        }
      }
    } catch (_: Throwable) {
      fail(nativeStrings.get(R.string.error_microphone_start))
    }
  }

  private fun requestAudioFocus(): Boolean {
    val listener = AudioManager.OnAudioFocusChangeListener { change ->
      if (PressayAudioInterruptionPolicy.isFatalFocusChange(
          change,
          AudioManager.AUDIOFOCUS_LOSS,
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK
        )
      ) {
        failMicrophoneBusy()
      }
    }
    audioFocusListener = listener
    return if (Build.VERSION.SDK_INT >= 26) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        .setOnAudioFocusChangeListener(listener, main)
        .build()
      audioFocusRequest = request
      audioManager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    } else {
      @Suppress("DEPRECATION")
      audioManager.requestAudioFocus(
        listener,
        AudioManager.STREAM_MUSIC,
        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE
      ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }
  }

  private fun registerSilenceCallback(recorder: AudioRecord) {
    if (Build.VERSION.SDK_INT < 29) return
    val callback = object : AudioManager.AudioRecordingCallback() {
      override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
        val silenced = configs.firstOrNull { it.clientAudioSessionId == recorder.audioSessionId }
          ?.isClientSilenced == true
        if (PressayAudioInterruptionPolicy.isFatalSilencing(silenced)) failMicrophoneBusy()
      }
    }
    recordingCallback = callback
    audioManager.registerAudioRecordingCallback(callback, main)
  }

  private fun abandonAudioFocus() {
    if (Build.VERSION.SDK_INT >= 29) {
      recordingCallback?.let(audioManager::unregisterAudioRecordingCallback)
    }
    recordingCallback = null
    if (Build.VERSION.SDK_INT >= 26) {
      audioFocusRequest?.let(audioManager::abandonAudioFocusRequest)
    } else {
      @Suppress("DEPRECATION")
      audioFocusListener?.let(audioManager::abandonAudioFocus)
    }
    audioFocusListener = null
    audioFocusRequest = null
  }

  private fun providerNetworkFrameBytes() = currentAdapter?.networkFrameBytes ?: NETWORK_FRAME_BYTES

  fun stop(stopAtTicks: Long = SystemClock.uptimeMillis()) {
    if (!confirmed) {
      cancel()
      return
    }
    if (stopped) return
    stoppedAt = stopAtTicks
    asrDiagnostics.stopped()
    // The keyboard can still be applying a command after close() has frozen ASR.
    val noticeOwner = asrRace
    val noticeId = runId
    main.postDelayed({
      if (noticeOwner !== asrRace || retryReady || !deliveryWaitAnnounced.compareAndSet(false, true)) return@postDelayed
      if (!terminated.get()) asrDiagnostics.milestone("slowNoticeMs")
      callback.onDeliveryWait(noticeId, quotaBackup)
    }, (stoppedAt + PressaySpeechFallback.WAIT_NOTICE_MS - SystemClock.uptimeMillis()).coerceAtLeast(0))
    stoppedAtNanos = (
      SystemClock.elapsedRealtimeNanos() -
        (SystemClock.uptimeMillis() - stopAtTicks).coerceAtLeast(0L) * 1_000_000L
      )
    stopped = true
    armSegmentedAsrDeadline()
    // After stopping, only the fixed budget remains to be waited for; this is already ongoing, starting from the moment of stopping.
    synchronized(asrRace) {
      armReconnectDeadline()
      sendRecordingStopped(pressaySocket)
    }
    main.removeCallbacks(maxStop)
    main.removeCallbacks(warningTick)
    if (!stopRecording()) {
      fail(serviceFailureMessage())
      return
    }
    inputSealed = true
    try {
      val manifest = if (localRecording) recordings.finish(runId) else null
      recordedSamples = manifest?.optLong("sampleCount") ?: (capturedAudioBytes / 2)
      if (manifest?.optString("state") == "incomplete") {
        fail(serviceFailureMessage(), allowFile = false)
        return
      }
    } catch (_: Throwable) {
      fail(serviceFailureMessage(), allowFile = false)
      return
    }
    // Failure may occur in another thread at the same time as stopping: The terminated run no longer enters refining (failed -> refining is not a valid migration).
    // The final state marker is written before its phase migration. Here, it is rechecked within the same lock before migration, and either side can proceed as long as it is done before the other.
    synchronized(this) {
      if (terminated.get()) return
      transitionTo(PressayRunPhase.REFINING)
    }
    if (knownAudioGap && !fileRecoveryRequired && !canRecoverFile()) {
      rejectIncomplete()
      return
    }
    when (PressayFileRecoveryRoute.atStop(fileRecoveryRequired, knownAudioGap, canRecoverFile(), config.optString("mode") == "command")) {
      PressayFileRecoveryRoute.AtStop.REJECT_INCOMPLETE_COMMAND -> {
        asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.INCOMPLETE)
        fail(serviceFailureMessage(), allowFile = false)
      }

      // Realtime is already known to be over (e.g. the hedged ticket request definitively failed), or a dropped
      // stream left a gap the reconnected one cannot fill: no fallback delay.
      PressayFileRecoveryRoute.AtStop.RECOVER_FILE_NOW -> if (fileRecoveryRequired) {
        recoverFile()
      } else {
        asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.INCOMPLETE)
        fail(serviceFailureMessage())
      }

      // Includes a ticket still pending: keep the utterance for the connection (pressay-rf-2026-11-02).
      PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME -> {
        armSegmentedAsrDeadline()
        armFallbackTimer()
        if (connectionsReady) finishProvider()
      }
    }
  }

  private fun armSegmentedAsrDeadline() {
    if (!stopped || asrRace.winner != null) return
    val budget = PressaySpeechFallback.AUTOMATIC_ASR_MS
    main.removeCallbacks(segmentedAsrDeadline)
    main.postDelayed(segmentedAsrDeadline, (stoppedAt + budget - SystemClock.uptimeMillis()).coerceAtLeast(0))
  }

  private fun rejectIncomplete() {
    unsafeRealtime = true
    asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.INCOMPLETE)
    fail(serviceFailureMessage())
  }

  private fun finishSegmentedAtDeadline() {
    if (terminated.get() || asrRace.winner != null) return
    unsafeRealtime = false
    knownAudioGap = false
    if (!asrRace.claim(PressayAsrRace.Winner.REALTIME)) return
    asrDiagnostics.partial()
    // The realtime final did not arrive in time; the local transcript is delivered instead (desktop: finish/timeout).
    asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.TIMEOUT)
    asrDiagnostics.reportFinish(PressayAsrDiagnostics.FinishResult.TIMEOUT)
    segmentedDeadlineReached = true
    clearFallbackTimer()
    if (asrRace.fileStarted) cancelFileAttempt(report = true)
    val socket = providerSocket
    providerSocket = null
    providerSocketSerial += 1
    providerReady = false
    synchronized(audioLock) {
      connectionsReady = false
      preReadyAudio.reset()
      liveOpusEncoder?.close()
      liveOpusEncoder = null
    }
    socket?.cancel()
    if (pressayReady) sendStop() else deliverLocalRaw()
  }

  private fun stopRecording(): Boolean {
    recording.set(false)
    val recorder = audioRecord
    try {
      recorder?.stop()
    } catch (_: Throwable) {}
    val runningThread = audioThread
    if (runningThread != null && runningThread !== Thread.currentThread()) {
      try {
        runningThread.join(AUDIO_READ_DRAIN_TIMEOUT_MS)
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
    val drained = runningThread == null || runningThread === Thread.currentThread() || !runningThread.isAlive
    recorder?.release()
    audioRecord = null
    audioThread = null
    abandonAudioFocus()
    PressayAudioForegroundService.stop(context)
    return drained
  }

  private fun finishProvider() {
    if (
      finishRequested ||
      asrRace.winner != null ||
      providerFinalized ||
      connectionState != ConnectionState.READY ||
      !inputSealed
    ) {
      return
    }
    finishRequested = true
    asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.FINISH)
    if (!drainAudio(includeTail = true)) {
      asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.ERROR)
      if (audioEncodingFailed) fail(serviceFailureMessage()) else truncate()
      return
    }
    val inputComplete = synchronized(audioLock) {
      preReadyAudio.size() == 0 && capturedAudioBytes == sentAudioBytes
    }
    if (!inputComplete) {
      asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.ERROR)
      fail(serviceFailureMessage())
      return
    }
    val generation = connectionGeneration
    val socket = providerSocket
    // The realtime finish is issued from here on: its wait lasts until finalized, closed, timed out, failed or withdrawn.
    asrDiagnostics.audio(submittedProtocolBytes, processedAudioMs)
    asrDiagnostics.beginFinish(stoppedAt + PressaySpeechFallback.AUTOMATIC_ASR_MS - SystemClock.uptimeMillis())
    val boundarySent = socket != null && sendProviderAudio(socket, ByteArray(BOUNDARY_SILENCE_BYTES))
    if (boundarySent) submittedProtocolBytes += BOUNDARY_SILENCE_BYTES
    val encodingDrained = synchronized(audioLock) {
      try {
        val tail = (liveOpusEncoder ?: error("audio_encoding_failed")).finish()
        tail.isEmpty() || (runAuthorized() && socket?.send(tail.toByteString()) == true)
      } catch (_: Throwable) {
        audioEncodingFailed = true
        false
      }
    }
    val finishSent = boundarySent && encodingDrained && currentAdapter?.finishMessages()
      ?.all { message -> socket?.send(message) == true } == true
    if (!boundarySent || !finishSent) {
      // The provider flow failure after stopping is not continued, but is directly terminated.
      asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.ERROR)
      asrDiagnostics.reportFinish(PressayAsrDiagnostics.FinishResult.ERROR)
      if (audioEncodingFailed) fail(serviceFailureMessage()) else truncate()
      return
    }
    if (segmentedFlow) return
    main.postDelayed(
      {
        synchronized(asrRace) {
          if (generation == connectionGeneration && !providerFinalized && asrRace.winner == null && !terminated.get()) {
            asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.TIMEOUT)
            asrDiagnostics.reportFinish(PressayAsrDiagnostics.FinishResult.TIMEOUT)
            truncate()
          }
        }
      },
      if (canRecoverFile()) {
        (
          stoppedAt + PressaySpeechFallbackPolicy.realtimeWaitMs(recordedDurationMs()) -
            SystemClock.uptimeMillis()
          ).coerceAtLeast(1)
      } else {
        PROVIDER_FINALIZE_TIMEOUT_MS
      }
    )
  }

  private fun handleProviderFinalized(generation: Int) {
    if (generation != connectionGeneration || providerFinalized) return
    asrDiagnostics.reportFinish(PressayAsrDiagnostics.FinishResult.FINALIZED)
    val inputComplete = synchronized(audioLock) {
      inputSealed && preReadyAudio.size() == 0 && capturedAudioBytes == sentAudioBytes
    }
    if (!finishRequested || !inputComplete || knownAudioGap) {
      val reason = if (!finishRequested || !inputComplete) "audio_mismatch" else "known_gap"
      asrDiagnostics.coverage(mapOf("coverageReason" to reason))
      if (!finishRequested || !inputComplete) currentProvider?.let(::noteProviderFailure)
      rejectIncomplete()
      return
    }
    if (!rawHistory.hasStableText() && filePending) {
      fileRecoveryRequired = true
      asrDiagnostics.reportRealtime(PressayAsrDiagnostics.RealtimeStep.FINISH, PressayAsrDiagnostics.RealtimeResult.EMPTY)
      closeConnectionsForReplacement()
      return
    }
    if (!asrRace.claim(PressayAsrRace.Winner.REALTIME)) return
    // A complete final covering the whole recording: realtime succeeded (or heard nothing).
    asrDiagnostics.reportRealtime(
      PressayAsrDiagnostics.RealtimeStep.FINISH,
      if (rawHistory.hasStableText()) PressayAsrDiagnostics.RealtimeResult.SUCCEEDED else PressayAsrDiagnostics.RealtimeResult.EMPTY
    )
    clearFallbackTimer()
    if (asrRace.fileStarted) cancelFileAttempt(report = true)
    providerFinalized = true
    main.removeCallbacks(segmentedAsrDeadline)
    // While the text channel is being continued, the final state request is sent after replaying the Raw History.
    sendStop()
  }

  private fun sendRecordingStopped(socket: WebSocket?): Boolean {
    if (!segmentedFlow || !stopped || recordingStoppedSent || !pressayReady) return true
    if (socket?.send(PressayWirePayloads.recordingStopped().toString()) != true) {
      loseChannel(textSocketSerial)
      return false
    }
    recordingStoppedSent = true
    return true
  }

  private fun sendStop() {
    if (!pressayReady || stopSent || !sendRecordingStopped(pressaySocket)) return
    val deadlineTail = segmentedAsrPartial.takeIf { segmentedDeadlineReached }
    if (pressaySocket?.send(PressayWirePayloads.stop(segmentedFlow, deadlineTail).toString()) != true) {
      loseChannel(textSocketSerial)
      return
    }
    asrDiagnostics.milestone("refinementStartMs")
    stopSent = true
    main.removeCallbacks(terminalTimeout)
    main.postDelayed(terminalTimeout, if (segmentedFlow) PressaySegmentedSpeechTiming.REFINE_TIMEOUT_MS else TERMINAL_TIMEOUT_MS)
  }

  /**
   * The text channel was disconnected after being ready: the oral narration did not end.
   *
   * Audio continues to be sent to the provider. The local Raw History is complete. After establishing a new connection with the new ticket, it can be replayed as it was before to continue the process.
   * The server does not maintain a cross-connection state; it continues to be a regular run for it. The file recovery from the successfully organized channel is not continued.
   */
  private fun loseChannel(serial: Int): Unit = synchronized(asrRace) {
    if (terminated.get() || serial != textSocketSerial || connectionState == ConnectionState.CLOSED) return
    if (asrRace.winner == PressayAsrRace.Winner.FILE) {
      fail(serviceFailureMessage())
      return
    }
    val socket = pressaySocket
    pressaySocket = null
    textSocketSerial += 1
    pressayReady = false
    main.removeCallbacks(terminalTimeout)
    socket?.cancel()
    startReconnect()
  }

  /**
   * The ready provider stream failed (contracts `speechStreamLossAction`): while listening it is always reconnected,
   * even when file recovery is allowed, so the live preview resumes; the gap it leaves sends the stop to the file.
   * After the stop there is nothing left to preview: the file takes over, or what was recognised is delivered.
   */
  private fun onStreamFailure(closed: Boolean = false) {
    // As desktop: the ready stream failing ends the realtime attempt at its current step (stream, or finish after stop).
    asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.ERROR)
    asrDiagnostics.reportFinish(if (closed) PressayAsrDiagnostics.FinishResult.CLOSED else PressayAsrDiagnostics.FinishResult.ERROR)
    if (audioEncodingFailed) {
      fail(serviceFailureMessage())
      return
    }
    currentProvider?.let(::noteProviderFailure)
    when (PressaySpeechContinuityRoute.onStreamLoss(stopped, canRecoverFile())) {
      PressaySpeechContinuityRoute.OnStreamLoss.RECOVER_FILE -> fail(serviceFailureMessage())
      PressaySpeechContinuityRoute.OnStreamLoss.TRUNCATE -> truncate()
      PressaySpeechContinuityRoute.OnStreamLoss.RECONNECT -> loseStream()
    }
  }

  /** Real-time transmission failed: Encoding failure caused the direct failure; the stream was disconnected due to continuation or truncation, and will be rechecked at the transmission point. */
  private fun onDrainFailure(): Unit = synchronized(asrRace) {
    if (audioEncodingFailed) {
      fail(serviceFailureMessage())
      return
    }
    if (connectionsReady && connectionState == ConnectionState.READY) onStreamFailure()
  }

  /**
   * The provider flow is disconnected after being ready and has not yet stopped: the disconnected flow will not be reconnected, and the sent audio will not be replayed.
   * The frames collected after disconnection remain in the same bounded buffer queue. After switching tickets and starting a new flow, the boundaries are filled first before emptying.
   */
  private fun loseStream() {
    if (streamLost) return
    streamLost = true
    knownAudioGap = knownAudioGap || PressaySpeechContinuityRoute.lossLeavesGap(submittedProtocolBytes, BOUNDARY_SILENCE_BYTES)
    val socket = providerSocket
    providerSocket = null
    providerSocketSerial += 1
    providerReady = false
    synchronized(audioLock) {
      connectionsReady = false
      sentLeadingBoundary = false
      liveOpusEncoder?.close()
      liveOpusEncoder = null
    }
    socket?.cancel()
    startReconnect()
  }

  // A stable prefix is recoverable evidence, never a complete result.
  private fun truncate(): Unit = synchronized(asrRace) {
    if (terminated.get() || providerFinalized || asrRace.winner != null) return
    rejectIncomplete()
  }

  /** The text channel and provider flow share the same continuation loop: a cold-issued document carries both channel tickets and a new grant. */
  private fun startReconnect() {
    if (!reconnecting) {
      reconnecting = true
      reconnectAttempt = 0
    }
    armReconnectDeadline()
    if (!reconnectInFlight) scheduleReconnect()
  }

  private fun armReconnectDeadline() {
    if (!stopped || !reconnecting || reconnectDeadlineArmed) return
    reconnectDeadlineArmed = true
    main.postDelayed(reconnectDeadline, reconnectBudgetRemainingMs().coerceAtLeast(0))
  }

  private fun reconnectBudgetRemainingMs(): Long = PressaySpeechContinuityPolicy.budgetRemainingMs(stopped, stoppedAt, SystemClock.uptimeMillis())

  /** No upper limit on the number of recordings; after stopping, only a fixed budget is expected. */
  private fun scheduleReconnect() {
    main.removeCallbacks(reconnectTick)
    if (terminated.get() || !reconnecting) return
    val remaining = reconnectBudgetRemainingMs()
    if (remaining <= 0) {
      giveUpReconnect()
      return
    }
    main.postDelayed(reconnectTick, minOf(PressaySpeechContinuityPolicy.backoffMs(reconnectAttempt), remaining))
  }

  private fun stopReconnecting() {
    reconnecting = false
    reconnectInFlight = false
    reconnectDeadlineArmed = false
    main.removeCallbacks(reconnectTick)
    main.removeCallbacks(reconnectDeadline)
  }

  /** An issued successor may no longer be replayable on this instance. Do not request another one. */
  private fun recoverRejectedContinuation(error: VoiceStartException?): Boolean {
    if (error == null || !PressaySpeechContinuityPolicy.recoverRejectedContinuation(
        error.continuation,
        error.httpStatus,
        error.code,
        error.action,
        canRecoverFile()
      ) || asrRace.winner != null || store.authSnapshot() != runAuthSnapshot ||
      !store.hasDataSendingConsent(runAuthSnapshot.ownerId)
    ) {
      return false
    }
    stopReconnecting()
    fail(serviceFailureMessage())
    return true
  }

  private fun reconnectAttemptFailed() {
    reconnectInFlight = false
    scheduleReconnect()
  }

  /** Both channels are ready, so the continuation is complete; the completed transcription will be sent again after playback `stop`. */
  private fun reconnectProgress() {
    if (!reconnecting || streamLost || !pressayReady) return
    stopReconnecting()
    if (providerFinalized || segmentedDeadlineReached) sendStop()
  }

  /**
   * After the stop, the remaining budget is exhausted: the text channel is still being truncated (the server has processed the received portion).
   * When the text channel is also unavailable, and ASR is not completed with eligibility for file recovery, the entire file is handed over to segment-based recognition. Otherwise, the original text is delivered locally.
   */
  private fun giveUpReconnect() {
    stopReconnecting()
    if (terminated.get()) return
    if (segmentedFlow && localSegmentedText().isNotBlank()) {
      deliverLocalRaw()
      return
    }
    if (pressayReady) {
      truncate()
      return
    }
    if (canRecoverFile() && !providerFinalized) {
      failConnection()
      return
    }
    deliverLocalRaw()
  }

  /**
   * This machine delivers the Raw History in its original form using `raw_recovery`, with the number of characters calculated by this machine.
   * Fail to close when the account has been switched, in command mode, or there is no stable final.
   */
  private fun localSegmentedText(): String {
    val stable = rawHistory.text()
    val snapshot = segmentedSnapshot.takeIf { config.optString("outputLanguage", "auto") == "auto" }
    return snapshot?.recover(stable, segmentedAsrPartial) ?: (stable + segmentedAsrPartial)
  }

  private fun deliverLocalRaw() {
    if (unsafeRealtime || knownAudioGap || (!providerFinalized && !segmentedDeadlineReached)) {
      fail(serviceFailureMessage())
      return
    }
    val text = if (segmentedFlow) localSegmentedText() else rawHistory.text()
    if (text.isBlank() || config.optString("mode") == "command" ||
      runAuthSnapshot != PressayAuthSnapshot.of(store.readObject(store.authFile))
    ) {
      fail(serviceFailureMessage(), allowFile = false)
      return
    }
    // The realtime stream never finalized: the local transcript is delivered with a known gap.
    if (!providerFinalized) asrDiagnostics.failRealtime(PressayAsrDiagnostics.RealtimeResult.INCOMPLETE)
    complete(
      JSONObject()
        .put("refinedText", text)
        .put("wordCount", PressayWordCount.count(text))
        .put("quality", "raw_recovery")
        .put("detectedLanguage", rawHistory.language() ?: JSONObject.NULL),
      local = true
    )
  }

  private fun reconnect() {
    val generation: Int
    val avoidProvider: String?
    synchronized(asrRace) {
      if (terminated.get() || !reconnecting || reconnectInFlight) return
      if (reconnectBudgetRemainingMs() <= 0) {
        giveUpReconnect()
        return
      }
      reconnectInFlight = true
      reconnectAttempt += 1
      generation = connectionGeneration
      // When the provider flow is interrupted, avoid the recently failed provider; the next provider can be another one.
      avoidProvider = if (streamLost) currentAvoidProvider() else null
    }
    thread(name = "pressay-reconnect", isDaemon = true) {
      // Cold Issuance: Neither collected nor occupies a preheated slot; each attempt consumes one ticket and its grant.
      val ticket = try {
        requestTicketWithRefresh(avoidProvider, abandoned = { generation != connectionGeneration || terminated.get() })
      } catch (error: Throwable) {
        synchronized(asrRace) {
          if (generation != connectionGeneration || !reconnecting || terminated.get()) return@thread
          val rejection = error as? VoiceStartException
          if (recoverRejectedContinuation(rejection)) return@thread
          val action = rejection?.action
          // Authentication, quota, and non-retry errors are not continued; immediate failure handling is performed according to the corresponding failure mode.
          if (action == null || PressaySpeechContinuityPolicy.retryable(action, rejection.httpStatus)) {
            reconnectAttemptFailed()
          } else if (rejection.httpStatus == 429 && action == PressayClientAction.RETRY_LATER) {
            giveUpReconnect()
          } else {
            fail(
              nativeStrings.forAction(action),
              PressayVoiceOutcome.FailureKind.forAction(action, rejection.httpStatus),
              recovery = PressayNotificationRecovery.forAction(action),
              allowFile = false
            )
          }
        }
        return@thread
      }
      synchronized(asrRace) {
        if (generation != connectionGeneration || !reconnecting || terminated.get()) return@thread
        if (ticket.issuedAuth != runAuthSnapshot || !runAuthorized()) return@thread
        if (ticket.quotaAware) quotaContinuationTicket = ticket.value
        if (streamLost) {
          currentProvider = ticket.grant.provider
          currentAdapter = ProviderAdapters.create(ticket.grant.provider)
          providerReady = false
          openProviderSocket(ticket.grant, generation)
        }
        if (!pressayReady) {
          openTextSocket(
            ticket.baseUrl,
            ticket.path,
            ticket.value,
            generation,
            fileInput = false,
            segmentedTicket = ticket.segmented,
            replayRunId = ticket.runId
          )
        }
      }
    }
  }

  /** Local raw delivery requires a verified realtime winner. */
  private fun complete(message: JSONObject, local: Boolean = false) {
    val inputComplete = synchronized(audioLock) {
      local || fileTextChannelActive || (
        inputSealed && (
          segmentedDeadlineReached ||
            (providerFinalized && preReadyAudio.size() == 0 && capturedAudioBytes == sentAudioBytes)
          )
        )
    }
    if (!inputComplete || (knownAudioGap && !fileTextChannelActive)) {
      fail(serviceFailureMessage())
      return
    }
    val refined = message.optString("refinedText")
    if (!PressayRefinedTextPolicy.accepts(refined)) {
      // The final draft of the agreement is concluded based on service failures, and will never be downgraded to no-speech.
      fail(serviceFailureMessage())
      return
    }
    if (!terminated.compareAndSet(false, true)) return
    asrDiagnostics.freeze()
    stopped = true
    main.removeCallbacks(maxStop)
    main.removeCallbacks(warningTick)
    // If the model fails hard, refinedText is the original transcription (quality=raw_recovery), and there is no second text field to fall back on.
    val language = if (message.isNull("detectedLanguage")) null else message.optString("detectedLanguage")
    val duration = elapsedDuration()
    stopRecording()
    if (localRecording) runCatching { recordings.finish(runId) }
    transitionTo(PressayRunPhase.SUCCEEDED)
    // Stable transcription = The original text that has been submitted for the channel plus the tail section that has not been submitted; the instructions for the instruction mode run take it.
    val transcript = committedRaw + pendingSegment
    val rawTranscript = rawTranscript()
    val completedId = runId
    main.post {
      callback.onTerminal(
        completedId,
        PressayVoiceOutcome.Completed(
          refined,
          language,
          message.optInt("wordCount"),
          duration,
          transcript,
          truncatedByMicrophone,
          message.optString("quality", "formatted"),
          rawTranscript,
          segmentedDeadlineReached
        )
      )
    }
    scheduleQuotaNoticeAfterDelivery()
    close()
  }

  private fun completeEmpty() {
    if (unsafeRealtime) {
      fail(serviceFailureMessage(), allowFile = false)
      return
    }
    if (!terminated.compareAndSet(false, true)) return
    asrDiagnostics.freeze()
    stopped = true
    inputSealed = true
    main.removeCallbacks(maxStop)
    main.removeCallbacks(warningTick)
    stopRecording()
    if (localRecording) {
      runCatching { recordings.finish(runId) }
      discardSilentRecording()
    }
    transitionCancelledToIdle()
    // After the mic was cut off, no word was recognized: this is the final state of "mic occupied", not that the user didn't speak.
    val outcome = if (truncatedByMicrophone) {
      PressayVoiceOutcome.Failed(
        PressayVoiceOutcome.FailureKind.MICROPHONE_BUSY,
        nativeStrings.get(R.string.error_microphone_busy)
      )
    } else {
      PressayVoiceOutcome.Empty
    }
    val completedId = runId
    main.post { callback.onTerminal(completedId, outcome) }
    close()
  }

  /** settlement occurs before refinement; read again after a successful final state /me, only consuming the server-side noticeLevel, without pushing local proportions. */
  private fun scheduleQuotaNoticeAfterDelivery() {
    val ownerId = quotaOwnerId ?: return
    val accessToken = store.accessToken() ?: return
    val beforeFuture = quotaBeforeFuture ?: return
    val generation = runHostSessionGeneration
    thread(name = "pressay-quota-after-delivery", isDaemon = true) {
      val before = try {
        beforeFuture.get(QUOTA_SNAPSHOT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      } catch (_: Throwable) {
        null
      }
      val after = requestQuotaSnapshot(accessToken)
      if (store.ownerId() != ownerId) return@thread
      val acknowledgment = store.device().optJSONObject("quotaNoticeAcknowledgment")
      val notice = PressayQuotaNoticePolicy.afterDelivery(
        before,
        after,
        ownerId,
        acknowledgment?.optString("ownerId"),
        acknowledgment?.optString("periodEndsAt"),
        acknowledgment?.optString("level")
      )?.copy(hostSessionGeneration = generation) ?: return@thread
      main.post { callback.onQuotaNotice(notice) }
    }
  }

  private fun loadQuotaSnapshotAsync(accessToken: String?): CompletableFuture<PressayQuotaSnapshot?>? {
    if (accessToken.isNullOrBlank()) return null
    val future = CompletableFuture<PressayQuotaSnapshot?>()
    thread(name = "pressay-quota-before-delivery", isDaemon = true) {
      try {
        future.complete(requestQuotaSnapshot(accessToken))
      } catch (error: Throwable) {
        future.completeExceptionally(error)
      }
    }
    return future
  }

  private fun requestQuotaSnapshot(accessToken: String): PressayQuotaSnapshot? {
    val request = Request.Builder()
      .url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/me")
      .header("Authorization", "Bearer $accessToken")
      // File recovery eligibility is determined by the client platform: requests without identity submission are automatically marked as "unavailable," and the keyboard will never be used for file recovery.
      .header("X-DF-Client", PressayVersionPolicy.header)
      .header("X-DF-Client-Capabilities", "quota-backup")
      .get()
      .build()
    return try {
      ticketHttp.newCall(request).execute().use { response ->
        if (!response.isSuccessful) return null
        val payload = JSONObject(response.body?.string().orEmpty())
        val current = store.authSnapshot()
        if (accessToken == current.accessToken && store.hasDataSendingConsent(current.ownerId)) {
          fileRecoveryEnabled = payload.optJSONObject("speechFileCapabilities")?.optBoolean("enabled") == true
          knownFileRecovery = current.ownerId to fileRecoveryEnabled
        }
        val realtime = payload.optJSONObject("speechFileCapabilities")?.optBoolean("enabled") == true
        val quota = payload.optJSONObject("quota") ?: return null
        val limit = quota.optInt("wordsLimitPerPeriod", -1)
        val remaining = if (realtime && limit > 0) limit - quota.optInt("wordsUsedThisPeriod") else null
        val level = quota.optString("noticeLevel")
        val periodEndsAt = quota.optString("periodEndsAt")
        if (level !in setOf("none", "low", "exhausted") || periodEndsAt.isBlank()) {
          null
        } else {
          PressayQuotaSnapshot(level, periodEndsAt, realtime, remaining)
        }
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun handleConnectionFailure(
    generation: Int,
    providerFailure: PressayProviderConnectFailure? = null,
    grantTimedOut: Boolean = false
  ) = synchronized(asrRace) {
    if (generation != connectionGeneration || connectionState == ConnectionState.CLOSED) return
    val online = networkState.isValidatedOnline()
    val failedProvider = PressayConnectionFailurePolicy.cooldownProvider(online, providerFailure, currentProvider)
    val retry = failedProvider != null && !providerReady && !sentAnyAudio && !fallbackAttempted &&
      SystemClock.uptimeMillis() < connectionDeadlineAt
    asrDiagnostics.connectionAttemptEnded(providerFailure, retry)
    if (!online) {
      failConnection()
      return
    }
    failedProvider?.let(::noteProviderFailure)
    if (retry) {
      fallbackAttempted = true
      closeConnectionsForReplacement()
      connectionState = ConnectionState.CONNECTING
      armConnectionDeadline()
      beginConnectionAttempt(failedProvider)
      return
    }
    fail(serviceFailureMessage(), if (grantTimedOut || providerFailure == PressayProviderConnectFailure.Timeout) PressayVoiceOutcome.FailureKind.TIMEOUT else PressayVoiceOutcome.FailureKind.SERVICE)
  }

  private fun failConnection(timedOut: Boolean = false) {
    when (PressayConnectionFailurePolicy.classify(networkState.isValidatedOnline())) {
      PressayConnectionFailureKind.NETWORK -> fail(
        nativeStrings.get(R.string.error_network_unavailable),
        PressayVoiceOutcome.FailureKind.NETWORK
      )

      PressayConnectionFailureKind.SERVICE -> fail(serviceFailureMessage(), if (timedOut) PressayVoiceOutcome.FailureKind.TIMEOUT else PressayVoiceOutcome.FailureKind.SERVICE)
    }
  }

  /** Remove two connections to end the continuation: After the file recovery is completed, late ticket changes cannot be recreated in the real-time branch. */
  private fun closeConnectionsForReplacement() {
    // A realtime finish still waiting is withdrawn with its connection.
    asrDiagnostics.reportFinish(PressayAsrDiagnostics.FinishResult.CANCELLED)
    stopReconnecting()
    streamLost = false
    main.removeCallbacks(terminalTimeout)
    connectionGeneration += 1
    // The replaced attempt is no longer claimed for reporting: The text channel failed during the switch, and the timeout was not attributed to the innocent provider.
    connectAttempts.clear()
    pressayReady = false
    providerReady = false
    connectionsReady = false
    finishRequested = false
    providerFinalized = false
    sentLeadingBoundary = false
    pressaySocket?.close(1000, "replace")
    providerSocket?.close(1000, "replace")
    pressaySocket = null
    providerSocket = null
    synchronized(audioLock) {
      liveOpusEncoder?.close()
      liveOpusEncoder = null
    }
  }

  /** Current oral transcript ([PressayRawTranscript]); read by the caller before [cancel] when stopped for historical records. */
  fun rawTranscript(): String? = PressayRawTranscript.of(recoveredFileText, rawHistory)

  /** ASR diagnostics of the current run for its terminal product event; freezes them (pending steps become cancelled). */
  fun historyDiagnostics() = asrDiagnostics.snapshot()

  fun asrDiagnosticsSnapshot(): PressayAsrDiagnostics.Snapshot = asrDiagnostics.freeze().also { snapshot ->
    if (localRecording && snapshot.runDiagnostics != null && runAuthSnapshot == store.authSnapshot()) runCatching {
      recordings.updateLater(runId, JSONObject().put("diagnostics", snapshot.putInto(JSONObject().put("schemaVersion", 1))))
    }
  }

  /** Local cancellation returns to orthogonal outcome; the surface call is responsible for silent idle mode, without forging the eighth visible phase. */
  fun cancel(): PressayVoiceOutcome.Cancelled {
    if (!terminated.compareAndSet(false, true)) return PressayVoiceOutcome.Cancelled
    asrDiagnostics.freeze()
    pressaySocket?.send(PressayWirePayloads.cancel().toString())
    stopped = true
    main.removeCallbacks(maxStop)
    main.removeCallbacks(warningTick)
    main.removeCallbacks(connectionTimeout)
    stopRecording()
    cancelFileAttempt(report = true)
    if (localRecording) {
      runCatching {
        recordings.finish(runId, false)
        recordings.updateLater(runId, JSONObject().put("cancelled", true))
      }
    }
    transitionCancelledToIdle()
    close()
    return PressayVoiceOutcome.Cancelled
  }

  /**
   * Common fields are transferred into secure input: First, seal the PCM and all callbacks, then only perform transmission release.
   * Do not send channel cancel messages; application layer network payload will not be generated again after the security context is established.
   */
  fun abortForSecureInput() {
    // Even an already queued terminal will be ignored by the service. Remove its disk copy too.
    if (!terminated.compareAndSet(false, true)) {
      if (localRecording) recordings.discardSecureRun(runId, runAuthSnapshot)
      return
    }
    asrDiagnostics.freeze()
    stopped = true
    inputSealed = true
    main.removeCallbacks(maxStop)
    main.removeCallbacks(warningTick)
    main.removeCallbacks(connectionTimeout)
    stopRecording()
    if (localRecording) recordings.discardSecureRun(runId, runAuthSnapshot)
    close()
  }

  private fun fail(
    message: String,
    kind: PressayVoiceOutcome.FailureKind = PressayVoiceOutcome.FailureKind.SERVICE,
    recovery: PressayVoiceOutcome.Recovery = PressayVoiceOutcome.Recovery.NONE,
    allowFile: Boolean = true
  ) {
    PressayDevLog.w("PressayVoiceFail") {
      "kind=$kind allowFile=$allowFile local=$localRecording fileEnabled=$fileRecoveryEnabled confirmed=$confirmed " +
        "stopped=$stopped sealed=$inputSealed filePending=$filePending fileStarted=${asrRace.fileStarted} winner=${asrRace.winner}"
    }
    val raw = recoveredFileText
    if (allowFile && !raw.isNullOrBlank() && config.optString("mode") != "command" && !terminated.get() &&
      runAuthSnapshot == PressayAuthSnapshot.of(store.readObject(store.authFile))
    ) {
      fileTextChannelActive = true
      complete(JSONObject().put("refinedText", raw).put("wordCount", PressayWordCount.count(raw)).put("quality", "raw_recovery"))
      return
    }
    if (PressayFileRecoveryRoute.realtimeWithdrawsForFile(
        allowFile = allowFile,
        canRecoverFile = canRecoverFile(),
        winnerDecided = asrRace.winner != null,
        microphoneBusy = kind == PressayVoiceOutcome.FailureKind.MICROPHONE_BUSY,
        terminated = terminated.get()
      )
    ) {
      // The realtime branch is definitively over (e.g. no ticket will come): the file path takes over, and a stop
      // that already happened (or the next one) starts it immediately instead of waiting out the fallback delay.
      fileRecoveryRequired = true
      asrDiagnostics.supersedeRealtime()
      clearFallbackTimer()
      closeConnectionsForReplacement()
      main.removeCallbacks(connectionTimeout)
      synchronized(audioLock) { preReadyAudio.reset() }
      if (!stopped || !inputSealed || filePending) return
      if (!asrRace.fileStarted) {
        recoverFile()
        return
      }
      if (segmentedFlow && config.optString("mode") != "command" && localSegmentedText().isNotBlank()) {
        finishSegmentedAtDeadline()
        return
      }
      if (fileEmpty) {
        completeEmpty()
        return
      }
    }
    if (recovery == PressayVoiceOutcome.Recovery.NONE && !audioEncodingFailed && stopped && inputSealed &&
      !terminated.get() && asrRace.winner == null && !fileEmpty && kind != PressayVoiceOutcome.FailureKind.MICROPHONE_BUSY &&
      runAuthSnapshot == store.authSnapshot()
    ) {
      if (segmentedFlow && config.optString("mode") != "command" && localSegmentedText().isNotBlank()) {
        finishSegmentedAtDeadline()
        return
      }
      if (canRecoverFile() && recordedSamples > 0 && localSegmentedText().isBlank() && asrRace.fileStarted) {
        if (retryReady) return
        asrDiagnostics.milestone("retryOfferedMs")
        retryReady = true
        asrRace.cancel()
        closeConnectionsForReplacement()
        main.removeCallbacks(segmentedAsrDeadline)
        main.removeCallbacks(connectionTimeout)
        main.removeCallbacks(terminalTimeout)
        val id = runId
        main.post {
          if (!terminated.get() && retryReady && id == runId) callback.onRetryReady(id, recordings.isTransient(id))
        }
        return
      }
    }
    if (!terminated.compareAndSet(false, true)) return
    asrDiagnostics.freeze()
    stopped = true
    inputSealed = true
    main.removeCallbacks(maxStop)
    main.removeCallbacks(warningTick)
    stopRecording()
    if (localRecording) runCatching { recordings.finish(runId, false) }
    transitionTo(PressayRunPhase.FAILED)
    val failedId = runId
    main.post { callback.onTerminal(failedId, PressayVoiceOutcome.Failed(if (audioEncodingFailed && kind == PressayVoiceOutcome.FailureKind.SERVICE) PressayVoiceOutcome.FailureKind.AUDIO_ENCODING else kind, message, recovery)) }
    close()
  }

  /**
   * Other applications have taken the mic or the call was muted by the system: Force `T_stop` immediately, and no silent samples will be sent anymore.
   * The already delivered oral records have been organized and delivered as truncated (recognition "Truncated", same logic as Typeless);
   * Not sending any message is the final state of "microphone occupied". The preemptive action after the user clicks to stop does not affect the completion of the task.
   */
  private fun canRecoverFile() = localRecording && fileRecoveryEnabled && confirmed
  private fun recordedDurationMs() = recordedSamples * 1000.0 / SAMPLE_RATE

  private fun clearFallbackTimer() {
    fallbackStart?.let { main.removeCallbacks(it) }
    fallbackStart = null
  }

  private fun armFallbackTimer() {
    if (!canRecoverFile() || asrRace.winner != null || asrRace.fileStarted) return
    clearFallbackTimer()
    val race = asrRace
    val timer = Runnable { if (race === asrRace && !terminated.get()) recoverFile(racing = true) }
    fallbackStart = timer
    main.postDelayed(
      timer,
      (
        stoppedAt + PressaySpeechFallbackPolicy.delayMs(recordedDurationMs()) -
          SystemClock.uptimeMillis()
        ).coerceAtLeast(0)
    )
  }

  /**
   * A run confirmed silent returns to standby without leaving history (delivery contract, same as iOS), so its
   * local recording is dropped instead of being listed as "Audio is silent.". A file task already granted is
   * abandoned first; when that report is lost, [PressayRecordingStore.removeLater] keeps only the content-free
   * cleanup intent.
   */
  private fun discardSilentRecording() {
    val id = runId
    val auth = runAuthSnapshot
    thread(name = "pressay-silent-discard", isDaemon = true) {
      runCatching { fileRecovery.abandon(id, auth) }
      if (auth.ownerId != null && auth == store.authSnapshot()) recordings.removeLater(id)
    }
  }

  private fun cancelFileAttempt(report: Boolean) {
    val id = runId
    val auth = runAuthSnapshot
    fileRecovery.cancel(id)
    // A file attempt still in flight is withdrawn at its current step.
    asrDiagnostics.cancelFile()
    if (report) thread(name = "pressay-file-abandon", isDaemon = true) { runCatching { fileRecovery.abandon(id, auth) } }
  }

  @Volatile var retryReady = false
    private set

  fun retryFile() {
    if (!retryReady || terminated.get() || runAuthSnapshot != store.authSnapshot()) return
    retryReady = false
    asrRace = PressayAsrRace()
    fileRecoveryRequired = true
    recoverFile(manual = true)
  }

  private fun recoverFile(racing: Boolean = false, manual: Boolean = false) {
    val race = asrRace
    val diagnostics = asrDiagnostics
    synchronized(race) {
      if (terminated.get() || !race.startFile()) return
      filePending = true
      diagnostics.beginFile(manual, racing, quotaBackup)
      clearFallbackTimer()
      if (!racing) {
        // File-only from here: an unfinished realtime branch is withdrawn (still at grant → timeout@grant).
        diagnostics.supersedeRealtime()
        closeConnectionsForReplacement()
      }
    }
    transitionTo(PressayRunPhase.REFINING)
    val id = runId
    val capturedAuth = runAuthSnapshot
    val current = {
      race === asrRace && !race.cancelled && race.winner != PressayAsrRace.Winner.REALTIME && !terminated.get() &&
        capturedAuth == store.authSnapshot() && store.hasDataSendingConsent(capturedAuth.ownerId)
    }
    thread(name = "pressay-file-recovery", isDaemon = true) {
      var wholeText: String? = null
      try {
        // The authorization cannot be connected or exceeds the time limit, resulting in retries until the real-time branch is hard-stopped; the deadline is fixed from the first stop.
        val grantRetryUntil = stoppedAt + PressaySpeechFallbackPolicy.realtimeWaitMs(recordedDurationMs())
        val manifest = fileRecovery.recover(
          id,
          current,
          deferComplete = true,
          grantRetryUntilUptimeMs = if (manual) null else grantRetryUntil,
          manual = manual,
          onStep = diagnostics::reportFileStep
        )
        synchronized(race) {
          if (!current()) return@thread
          filePending = false
          if (manifest.optBoolean("noSpeech")) {
            fileEmpty = true
            diagnostics.reportFile(PressayAsrDiagnostics.FileResult.EMPTY)
          } else {
            val text = manifest.getString("recoveredText")
            check(text.isNotBlank() && manifest.has("taskId"))
            diagnostics.reportFile(PressayAsrDiagnostics.FileResult.SUCCEEDED)
            if (!race.claim(PressayAsrRace.Winner.FILE)) return@thread
            // The file path won: an unfinished realtime branch is withdrawn (or, still waiting for its ticket, timed out).
            diagnostics.supersedeRealtime()
            rawTranscript()?.takeIf { it.isNotBlank() }?.let {
              diagnostics.coverage(mapOf("recoveryMatched" to (it.filterNot(Char::isWhitespace) == text.filterNot(Char::isWhitespace))))
            }
            wholeText = text
            recoveredFileText = text
            closeConnectionsForReplacement()
            main.removeCallbacks(connectionTimeout)
            committedRaw = text
            pendingSegment = ""
            draftRevision = 0
            formattedSnapshot = ""
          }
        }
        if (fileEmpty) {
          runCatching { fileRecovery.recover(id, current) }
          if (current() && fileRecoveryRequired) completeEmpty()
          return@thread
        }
        // The full text has been saved and won; Complete, ticket replacement, and text organization do not affect the outcome determination.
        main.postDelayed(
          { if (current()) fail(serviceFailureMessage()) },
          // complete + text ticket request + text channel ready + final draft
          PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS + PressaySpeechTicket.TIMEOUT_MS + PRE_READY_AUDIO_MAX_MS + TERMINAL_TIMEOUT_MS
        )
        fileRecovery.recover(id, current)
        if (!current()) return@thread
        diagnostics.milestone("refinementStartMs")
        val ticket = fileRecovery.textTicket(id, manifest, config, TERMINAL_TIMEOUT_MS + PressaySpeechTicket.TIMEOUT_MS, current)
        if (!current()) return@thread
        serverRunId = ticket.getString("runId")
        fileTextChannelActive = true
        connectionState = ConnectionState.READY
        ticket.optJSONObject("fileResult")?.let { result ->
          diagnostics.milestone("refinementEndMs")
          complete(result)
          return@thread
        }
        openTextSocket(PressayMobileRuntimeModule.apiBaseUrl(context), ticket.getString("channelPath"), ticket.getString("ticket"), connectionGeneration, true)
      } catch (error: Throwable) {
        // Only the first stage (prepare → text) is the file ASR attempt; later complete/ticket failures do not change it.
        if (wholeText == null && !fileEmpty) {
          diagnostics.transport(error)
          diagnostics.reportFile(PressayAsrDiagnostics.fileFailure(error, cancelled = !current()))
        }
        if (!current()) return@thread
        filePending = false
        if (race.winner == null && !fileRecoveryRequired &&
          (error !is PressayFileRecovery.Failure || error.action != PressayClientAction.REAUTH)
        ) {
          return@thread
        }
        if (error is PressayFileRecovery.RecordingFailure) localRecording = false
        val raw = wholeText
        if (!raw.isNullOrBlank() && config.optString("mode") != "command" && (error !is PressayFileRecovery.Failure || error.action != PressayClientAction.REAUTH)) {
          fileTextChannelActive = true
          complete(JSONObject().put("refinedText", raw).put("wordCount", PressayWordCount.count(raw)).put("quality", "raw_recovery"))
        } else {
          val rejection = error as? PressayFileRecovery.Failure
          fail(
            rejection?.let { nativeStrings.forAction(it.action, it.code) } ?: serviceFailureMessage(),
            when (error) {
              is PressayFileRecovery.Failure -> PressayVoiceOutcome.FailureKind.forAction(error.action)
              is java.net.SocketTimeoutException -> PressayVoiceOutcome.FailureKind.TIMEOUT
              else -> PressayVoiceOutcome.FailureKind.SERVICE
            },
            recovery = rejection?.action?.let(PressayNotificationRecovery::forAction) ?: PressayVoiceOutcome.Recovery.NONE,
            allowFile = false
          )
        }
      }
    }
  }

  private fun failMicrophoneBusy() {
    if (stopped) return
    if (confirmed && sentAnyAudio) {
      truncatedByMicrophone = true
      stop()
      return
    }
    fail(
      nativeStrings.get(R.string.error_microphone_busy),
      PressayVoiceOutcome.FailureKind.MICROPHONE_BUSY
    )
  }

  private fun close() {
    warmAccount = null
    stopReconnecting()
    main.removeCallbacks(segmentedAsrDeadline)
    main.removeCallbacks(terminalTimeout)
    clearFallbackTimer()
    asrRace.cancel()
    fileRecovery.cancel(runId)
    recordings.discardTransient(runId)
    config.remove("context")
    clearWarmTicket()
    main.removeCallbacks(connectionTimeout)
    connectionState = ConnectionState.CLOSED
    connectionGeneration += 1
    connectAttempts.clear()
    val pressay = pressaySocket
    val provider = providerSocket
    pressaySocket = null
    providerSocket = null
    pressay?.close(1000, "done")
    provider?.close(1000, "done")
    synchronized(audioLock) {
      preReadyAudio.reset()
      liveOpusEncoder?.close()
      liveOpusEncoder = null
    }
    PressayCaptureStopController.unregister(this)
  }

  private fun clearWarmTicket() {
    warmEnabled = false
    warmGeneration += 1
    main.removeCallbacks(warmRefresh)
    main.removeCallbacks(warmRetry)
    synchronized(warmLock) {
      warmTicket = null
      warmFuture = null
    }
  }

  private fun armConnectionDeadline() {
    main.removeCallbacks(connectionTimeout)
    main.postDelayed(
      connectionTimeout,
      (connectionDeadlineAt - SystemClock.uptimeMillis()).coerceAtLeast(0)
    )
  }

  /** Volume of keyboard waveform (surface runtime, same as Typeless): Root mean square converted to decibels, (dBFS + 40) / 40 ranging from 0–1. */
  private fun pcmLevel(bytes: ByteArray, count: Int): Float {
    var sumSquares = 0.0
    var samples = 0
    var index = 0
    while (index + 1 < count) {
      val sample = ((bytes[index + 1].toInt() shl 8) or (bytes[index].toInt() and 0xff)).toShort() / 32_767.0
      sumSquares += sample * sample
      samples += 1
      index += 2
    }
    if (samples == 0 || sumSquares <= 0.0) return 0f
    val decibels = 20.0 * kotlin.math.log10(kotlin.math.sqrt(sumSquares / samples))
    return ((decibels + 40.0) / 40.0).coerceIn(0.0, 1.0).toFloat()
  }

  private fun authorizedByteCount(count: Int, readEndedAtNanos: Long, stopAtNanos: Long): Int {
    if (stopAtNanos <= 0L || stopAtNanos >= readEndedAtNanos) return count - (count % 2)
    val blockNanos = count.toDouble() / PCM_BYTES_PER_SECOND.toDouble() * 1_000_000_000.0
    val startedAtNanos = readEndedAtNanos - blockNanos.toLong()
    if (stopAtNanos <= startedAtNanos) return 0
    val authorizedRatio = (stopAtNanos - startedAtNanos).toDouble() / blockNanos
    return (count * authorizedRatio).toInt().coerceIn(0, count).let { it - (it % 2) }
  }

  private fun elapsedDuration(): Long = ((if (stoppedAt > 0) stoppedAt else SystemClock.uptimeMillis()) - startedAt).coerceAtLeast(0)

  private fun serviceFailureMessage() = nativeStrings.get(R.string.error_voice_service_retry)

  /**
   * The `reason` of channel `error` is a ticket-level issue (ticket exchange failure, invalid message, no voice), not an account session failure.
   * Do not map to "login invalid"; `message` indicates that the server cannot diagnose the issue. Provide a retrial-friendly message.
   */
  private fun voiceErrorMessage(@Suppress("UNUSED_PARAMETER") reason: String): String = serviceFailureMessage()

  private data class ProviderFailure(val owner: String, val provider: String, val until: Long)

  private fun noteProviderFailure(provider: String) {
    val owner = runAuthSnapshot.ownerId ?: return
    if (store.preferences(owner).optString("speechProvider", "auto") != "auto") return
    recentProviderFailure = ProviderFailure(owner, provider, SystemClock.elapsedRealtime() + PressaySpeechTicket.PROVIDER_COOLDOWN_MS)
  }

  private fun currentAvoidProvider(): String? = recentProviderFailure?.takeIf { it.owner == runAuthSnapshot.ownerId && SystemClock.elapsedRealtime() < it.until }?.provider

  companion object {
    /** Eligibility to restore files read from the server last time by the same account; valid within the process, not applicable when switching accounts. */
    @Volatile private var knownFileRecovery: Pair<String?, Boolean>? = null

    private const val MAX_DURATION_MS = PressaySpeechTiming.MAX_RUN_MS
    private const val WARNING_AT_MS = PressaySpeechTiming.WARNING_AT_MS
    private const val TERMINAL_TIMEOUT_MS = PressaySpeechFallback.TERMINAL_TIMEOUT_MS

    /** Wait for the pre-run /me quota snapshot (its own request; not the realtime ticket budget). */
    private const val QUOTA_SNAPSHOT_TIMEOUT_MS = 10 * 1_000L

    // Consistent with shared clients: The vendor's long recording tests have shown that occasional short timeouts exceed the original limit, requiring sufficient budget for finalization.
    private const val PROVIDER_FINALIZE_TIMEOUT_MS = 12 * 1_000L
    private const val WARM_MIN_REMAINING_MS = 20 * 1_000L
    private const val WARM_REFRESH_BEFORE_MS = 60 * 1_000L
    private const val WARM_RETRY_MS = 15 * 1_000L
    private const val AUDIO_READ_DRAIN_TIMEOUT_MS = 250L
    private const val SAMPLE_RATE = 16_000
    private const val PCM_BYTES_PER_SECOND = SAMPLE_RATE * 2L
    private const val NETWORK_FRAME_BYTES = SAMPLE_RATE * 2 * 20 / 1_000
    private const val BOUNDARY_SILENCE_BYTES = SAMPLE_RATE * 2 / 5
    private const val PRE_READY_AUDIO_MAX_MS = 20 * 1_000L
    private const val PRE_READY_MAX_BYTES = SAMPLE_RATE * 2 * 20
    private const val LEVEL_INTERVAL_MS = 50L
    private val JSON = "application/json; charset=utf-8".toMediaType()

    @Volatile private var recentProviderFailure: ProviderFailure? = null

    private fun isTrustedProviderEndpoint(grant: Grant): Boolean {
      return try {
        val uri = URI(grant.websocketUrl)
        val host = uri.host?.lowercase() ?: return false
        uri.scheme == "wss" &&
          uri.userInfo == null &&
          ProviderAdapters.create(grant.provider)?.isTrustedHost(host) == true
      } catch (_: Throwable) {
        false
      }
    }

    private fun parseTimestamp(raw: String): Long {
      val normalized = raw.replace(Regex("\\.(\\d{3})\\d+(?=Z|[+-])"), ".$1")
      val formats = listOf(
        "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
        "yyyy-MM-dd'T'HH:mm:ssXXX"
      )
      for (pattern in formats) {
        try {
          return SimpleDateFormat(pattern, Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
            isLenient = false
          }.parse(normalized)?.time ?: continue
        } catch (_: Throwable) {}
      }
      throw IllegalArgumentException("invalid ticket expiry")
    }

    /** The keyboard actual output is archived after it occurs; it is overwritten with the runId to ensure that the state and the written text are the final facts. */
  }
}
