package com.deepflywheel.pressay

import android.animation.ValueAnimator
import android.content.ClipData
import android.content.ClipboardManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.inputmethodservice.InputMethodService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.deepflywheel.pressay.ime.ImeSnapshot
import com.deepflywheel.pressay.ime.PressayRime
import java.util.UUID
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

/**
 * IME Unique Voice Interface: The final state of the "run" function is directly written into the current host input box, with no second destination.
 * What happens in one run is determined by the entry: tapping the microphone capsule is for dictation, holding the capsule and swiping up to select language is for translation.
 * Clicking the "Help me write" button is an instruction; whether there is a selection or not does not change the mode. The mode is frozen at `T_press`, and the translation target is frozen at `T_confirm`.
 * There is only one way to start and stop recording: tap to start recording, then tap again to stop. Hold the "Help Me Write" button to cross the prompt threshold, and it will only prompt "No Long Press" instead.
 * Press and hold the capsule to enter the selection mode; neither option works.
 * The text entered by the user is only used for selecting regions, providing oral testimony, and conducting post-experiment observations. It does not read any content outside of the input field, nor does it send any information to the user.
 */
class PressayKeyboardService :
  InputMethodService(),
  PressayVoiceClient.Callback,
  PressayKeyboardActions {

  /** The fallback result is only available in memory for short-term replication retries; no persistence of history is maintained. */
  private data class HistoryLanding(val runId: String, val ownerId: String, val text: String, val action: PressayRunMode, val copied: Boolean)

  /** 1.2 seconds after writing success (same as iOS): The capsule reports success, and RN takes the progress of organizing the capsule with it, without any text. */
  private var succeededShowing = false
  private val clearSucceeded = Runnable {
    succeededShowing = false
    publishModel()
  }

  /** Remaining time reminder: Covered by "Click to End", clears when the run ends. */
  private var voiceWarning: String? = null

  /** User clicked stop, result sorting not yet completed: Capsule retracts pill and displays sorting in progress. */
  private var stopRequested = false

  /** Run aborted during execution by ×: The delayed rewrite result is discarded. */
  private var activeRewrite: PressayRewriteClient.PendingRewrite? = null
  private var voiceClient: PressayVoiceClient? = null
  private var recording = false
  private var secureInput = false
  private val activationHandler = Handler(Looper.getMainLooper())
  private var activationPending = false

  /**
   * The capture of a candidate that is not confirmed yet. Pressing freezes the mode, the material and the context, but
   * the voice client is only prepared (microphone, foreground service) at `T_confirm`: holding, choosing and cancelling
   * never record. Null once the capture has started, and when there is no candidate.
   */
  private var pendingCapture: (() -> Unit)? = null
  private var voiceConfirmed = false
  private var voiceLocked = false
  private var endingLockedTap = false
  private var pressStartedAt = 0L
  private var voiceTargetPackage: String? = null
  private var purchaseRun: String? = null
  private var voiceDetachedFromUi = false

  /**
   * The pattern is frozen at the entry in `T_press`: No modifications are allowed during the ongoing slicing, hiding, or reconstruction process.
   * The candidate constant for the capsule is oral, and it will be changed to the translation only when confirmed in the translation target selection.
   */
  private var voiceRunMode = PressayRunMode.DICTATION

  /** The selection read at the moment the "Help Me Write" key was pressed; only this time, the selection will not change during the run (delivery written back to the determination). */
  private var commandHost = -1L
  private var rewriteAnchor: RewriteAnchor? = null
  private var commandCursor = -1
  private var writingContext: Map<String, String> = emptyMap()

  private fun readWritingContext(): Map<String, String> {
    if (secureInput) return emptyMap()
    val connection = currentInputConnection ?: return emptyMap()
    val beforeLimit = PressayCommandLimits.BEFORE_MAX_LENGTH
    val afterLimit = PressayCommandLimits.AFTER_MAX_LENGTH
    return buildMap {
      runCatching { connection.getTextBeforeCursor(beforeLimit, 0)?.toString() }.getOrNull()
        ?.takeLast(beforeLimit)?.dropWhile { it.isLowSurrogate() }?.takeIf { it.isNotEmpty() }?.let { put("before", it) }
      runCatching { connection.getTextAfterCursor(afterLimit, 0)?.toString() }.getOrNull()
        ?.take(afterLimit)?.dropLastWhile { it.isHighSurrogate() }?.takeIf { it.isNotEmpty() }?.let { put("after", it) }
    }
  }

  private var frozenSelection: String? = null

  /**
   * The rewrite range the material was frozen from (held "Help me write" key, released on a block); null when the
   * material is the selection read at `T_press`. Write-back recomputes this range instead of reading the selection.
   */
  private var frozenScope: PressayRewriteScope? = null

  /** Translation target is frozen in `T_confirm`; Non-translated runs are always empty. */
  private var translationLanguage: String? = null
  private var voicePhase = PressayRunPhase.IDLE

  /** Hold down to cross the prompt threshold: Do not enter any working state, only prompt in the title line. */
  private var holdHintShowing = false

  /** Open translation target selection after the capsule hold crosses the same threshold and the account has preferred targets. Prerecording continues while choosing a target, before a run starts. */
  private var translateChoosing = false

  /** Open the rewrite range picker after the "Help me write" hold crosses the same threshold. Prerecording continues, before a run starts. */
  private var rewriteChoosing = false
  private val showHoldHint = Runnable {
    activationPending = false
    if (!recording || voiceConfirmed) return@Runnable
    when {
      // "Help me write" held: choose which range of the field to rewrite.
      voiceRunMode == PressayRunMode.COMMAND -> rewriteChoosing = true

      // Capsule held without preferred translation targets: the title line says to add one first.
      translationLanguages().isEmpty() -> holdHintShowing = true

      else -> translateChoosing = true
    }
    publishModel()
  }

  // run state
  private var liveText = ""
  private var partialText = ""

  /** Rewriting the command mode result after reaching the final state; the capsule remains in the organized state, and clicking again will not trigger a new run. */
  private var editApplying = false

  /** The host selection in absolute offsets, as the editor last reported it (-1: unknown). */
  private var hostSelectionStart = -1
  private var hostSelectionEnd = -1

  override fun onUpdateSelection(
    oldSelStart: Int,
    oldSelEnd: Int,
    newSelStart: Int,
    newSelEnd: Int,
    candidatesStart: Int,
    candidatesEnd: Int
  ) {
    super.onUpdateSelection(oldSelStart, oldSelEnd, newSelStart, newSelEnd, candidatesStart, candidatesEnd)
    hostSelectionStart = minOf(newSelStart, newSelEnd)
    hostSelectionEnd = maxOf(newSelStart, newSelEnd)
  }

  /** Undo / redo of the latest dictation; cleared on any key, a new run, and a new host session. */
  private val dictationUndo = PressayDictationUndo()

  /** Dictionary usage lines of delivered runs; holds the IDs already counted so a run counts once. */
  private val dictionaryUsage = PressayDictionaryUsage()

  /** Local history key: The "voice run" refers to the "voice client" used for temporary storage of history, with the identity "run". */
  private var runId: String? = null
  private var runPressedAt: String? = null

  /**
   * Which account does the run body in memory belong to (account-level status carries ownerId).
   * If the userId of `auth.json` changes or disappears, the run state will be discarded and never written to another account directory.
   */
  private var runOwnerId: String? = null
  private var runHistoryAuth: PressayAuthSnapshot? = null

  /** Run final state metadata: Retrieved and discarded when the exit write history row is performed (storage history row); no history row is written without it. */
  private val runMetadata = HashMap<String, JSONObject>()

  /**
   * The context handed over to the model during this round of oral narration is bound by "run" and exists only in memory.
   * When writing the history of the run, bring it along and discard it immediately; when the run ends, is canceled, the account changes, or enters secure input, it is also discarded. It will be overwritten when the next round is initiated.
   * Do not read it separately, and do not log any information.
   */
  private var runContext: Pair<String, JSONObject?>? = null

  /** Enabled keyboard (device.json, host app write): ordered id list and typing surface details; selected items are from IME's keyboard.json. */
  private var enabledKeyboardIds: List<String> = emptyList()
  private var typingKeyboards: List<JSONObject> = emptyList()
  private var selectedKeyboardId: String? = null

  /** Recent typing surface for secure input fallback (only in memory; does not change the permanently selected item, and automatically resumes after leaving secure input). */
  private var lastTypingKeyboardId: String? = null
  private val rewriteClient by lazy { PressayRewriteClient(this) }
  private val lexemeClient by lazy { PressayLexemeClient(this) }
  private val clientEvents by lazy { PressayClientEventClient(this) }
  private val translationChoice by lazy { PressayTranslationChoiceClient(this) }
  private val nativeStrings by lazy { PressayNativeStrings(this) }
  private val store by lazy { PressayStore.forContext(this) }
  private var keyboardVisible = false

  /** Is the current host Pressay itself? Guided tutorials only appear on the home practice page. */
  private var hostIsSelf = false

  /** Last time, the surface guidance teaching values were pushed; the model is re-pushed only when there are changes. */
  private var renderedCoach: String? = null

  /** Asynchronous acknowledgment can only return to the host input session that triggered it. */
  private var hostSessionGeneration = 0L

  /** The final state reached after hiding or switching hosts has been discarded from history; the next non-security key input will receive a "read" confirmation. */
  private var pendingLanding: HistoryLanding? = null

  /** Direct writing observation window: After the direct writing is completed, observe the user's modifications to the newly written text. */
  private var observation: PressayDictionaryObservation? = null
  private var observationOwnerId: String? = null
  private var observationRunId: String? = null
  private var observationHostPackage: String? = null
  private var observationGeneration = 0L
  private val observationPoll = Runnable { pollDictionaryObservation() }
  private val secureDiscardGate = PressaySecureDiscardGate()

  private val sessionInvalidated: () -> Unit = {
    activationHandler.post {
      if (!destroyed) {
        rebindRunOwner()
        publishModel()
      }
    }
  }

  override fun onCreate() {
    super.onCreate()
    registerScreenOffReceiver()
    PressayVersionPolicy.observe(versionPolicyListener)
    PressayVersionPolicy.observeInvalidations(sessionInvalidated)
    // The practice page of the host app rejudges when the bootstrap marker is displayed or removed (running in the same process as the host app, callback may be in the RN thread, switching back to the main thread).
    PressayOnboardingCoach.attach { activationHandler.post { refreshOnboardingCoach() } }
    // The writer cleans the residual temporary files in his files when starting up: The IME process only cleans itself as the writer.
    // [keyboard.json] and [history.keyboard.jsonl] are `.<name>.tmp`.
    try {
      store.sweepImeTemporaries()
    } catch (_: Throwable) {}
  }

  /**
   * The input view is merely a container for the RN keyboard surface: no keys are drawn natively, and the total height is determined locally.
   * The remaining geometry and all rendering are handled in RN. The initial model is provided with its initial attributes, and the first frame is complete.
   */
  override fun onCreateInputView(): View {
    secureInput = isSecureInput(currentInputEditorInfo)
    reloadKeyboardRoster()
    val surface = this.surface ?: PressayKeyboardSurface(this, this).also { this.surface = it }
    val container = FrameLayout(this)
    container.addView(
      surface.createView(buildModel().toString()),
      FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(keyboardHeightDp()))
    )
    // When targeting API 35, the input method window in Android 15+ also becomes full-screen and extends all the way to the navigation bar behind it:
    // The bottom of the container is reserved for the navigation bar height, and the keyboard background color is applied. The key area remains entirely above the navigation bar.
    container.setBackgroundColor(keyboardBackground())
    ViewCompat.setOnApplyWindowInsetsListener(container) { view, insets ->
      view.setPadding(0, 0, 0, navigationBarReserve(insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom))
      insets
    }
    // Under three-key navigation, the system defaults to a dark translucent mask behind the column, covering a light-colored keyboard with a gray strip. When the mask is turned off, the color of the buttons matches the darkness of the keyboard.
    window.window?.let { inputWindow ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) inputWindow.isNavigationBarContrastEnforced = false
      WindowCompat.getInsetsController(inputWindow, inputWindow.decorView).isAppearanceLightNavigationBars = !darkChrome
    }
    ensureWarmVoiceClient()
    return container
  }

  /**
   * Bottom space reserved for the system navigation bar under the keyboard.
   * In gesture navigation the system draws "hide keyboard" and "switch keyboard" buttons in a bar of height
   * `navigation_bar_frame_height`. AOSP reports that full height to the IME window as its navigationBars inset,
   * but some ROMs (e.g. ColorOS / OxygenOS on OnePlus) only report the gesture-pill height (16dp vs 44dp),
   * so the bottom key row lands next to those buttons. Reserve at least the frame height whenever a bottom
   * navigation bar is present; where the reported inset is already that tall (AOSP, three-button) this changes nothing.
   */
  private fun navigationBarReserve(reportedBottom: Int): Int {
    if (reportedBottom <= 0) return reportedBottom
    val id = resources.getIdentifier("navigation_bar_frame_height", "dimen", "android")
    val frame = if (id != 0) runCatching { resources.getDimensionPixelSize(id) }.getOrDefault(0) else 0
    return maxOf(reportedBottom, frame)
  }

  /** With the same background color as the RN keyboard surface (src/keyboard/theme.ts's androidBackground), the area reserved for the navigation bar is seamlessly integrated with the key surface. */
  private fun keyboardBackground(): Int = if (darkChrome) 0xff222328.toInt() else 0xffd5d8df.toInt()

  /** Discard the preheated tickets retained during idle time when the screen is turned off (discard immediately after screen locking); ongoing runs are not affected. */
  private val screenOffReceiver = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: android.content.Intent) {
      if (recording || editApplying) return
      voiceClient?.cancel()
      voiceClient = null
    }
  }
  private var screenOffRegistered = false
  private var destroyed = false

  private fun registerScreenOffReceiver() {
    if (screenOffRegistered) return
    androidx.core.content.ContextCompat.registerReceiver(
      this,
      screenOffReceiver,
      android.content.IntentFilter(android.content.Intent.ACTION_SCREEN_OFF),
      androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED
    )
    screenOffRegistered = true
  }

  private fun unregisterScreenOffReceiver() {
    if (!screenOffRegistered) return
    try {
      unregisterReceiver(screenOffReceiver)
    } catch (_: Throwable) {}
    screenOffRegistered = false
  }

  private fun ensureWarmVoiceClient(): PressayVoiceClient? {
    // The user has switched away from this IME, so stop replenishing prewarm tickets for its keyboard surface.
    if (destroyed) return null
    val auth = store.authSnapshot()
    if (auth.accessToken.isNullOrBlank() || !store.hasDataSendingConsent(auth.ownerId)) {
      // The current account cannot initiate voice termination of idle clients and discard old tickets.
      // The ongoing run is not terminated here: account changes are handled by rebindRunOwner.
      if (!recording) {
        voiceClient?.cancel()
        voiceClient = null
      }
      return null
    }
    if (secureInput) {
      // Secure input does not send any requests: Idle clients only pause for renewal and retry, and issued tickets are reserved for reuse when returning to normal fields.
      // Each time a password is entered, one ticket is lost, allowing the same account to reach the upper limit of active tickets on the server before the ticket expires.
      if (!recording) voiceClient?.pauseWarm()
      return null
    }
    val client = voiceClient ?: PressayVoiceClient(this, this).also { voiceClient = it }
    // The current run has already received capacity, so ticket replenishment will not be done in parallel; the final state will create the next client to replenish the slot.
    if (!recording) client.prewarm()
    return client
  }

  /** The overall height of the keyboard is aligned with mainstream Android keyboards: 320dp for vertical orientation, 300dp for horizontal orientation. */
  private fun keyboardHeightDp(): Int = if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) {
    KEYBOARD_HEIGHT_LANDSCAPE_DP
  } else {
    KEYBOARD_HEIGHT_PORTRAIT_DP
  }

  // MARK: Overridden receipt (no increase, no tactile feedback; only returns to the host session that triggered it)

  /** Copy only uses the temporary results of the current account, without re-writing to the host. */
  private fun copyLanding(landing: HistoryLanding) {
    if (secureInput || !keyboardVisible || landing.ownerId != store.ownerId()) return
    showLandingReceipt(landing.copy(copied = copyResult(landing.text)))
  }

  private fun copyResult(text: String): Boolean = try {
    if (secureInput || runOwnerId == null || runOwnerId != store.ownerId()) {
      false
    } else {
      val clipboard = getSystemService(ClipboardManager::class.java)
      clipboard.setPrimaryClip(ClipData.newPlainText("Pressay", text))
      clipboard.primaryClip?.getItemAt(0)?.text?.toString() == text
    }
  } catch (_: Exception) {
    false
  }

  /** Account changes (logout, account switching) discard the account-level state in memory. No data is saved to disk, and the state is not carried over to a new directory. */
  private fun rebindRunOwner() {
    val current = store.authSnapshot()
    val owner = current.ownerId
    if (owner == runOwnerId && (runHistoryAuth == null || (runHistoryAuth == current && store.hasDataSendingConsent(owner)))) return
    // The voice client is invalidated along with the warm-up ticket and the ongoing run (credentials issued by the account)
    // Owner changes are invalid: Do not allow the narration of the new account to run on top of the run of the old account, and settle according to the old account.
    // The warm-up for the new account is handled by the ensureWarmVoiceClient slot at the end of onStartInputView.
    activationHandler.removeCallbacks(showHoldHint)
    activationPending = false
    holdHintShowing = false
    pendingCapture = null
    voiceClient?.cancel()
    voiceClient = null
    recording = false
    voiceConfirmed = false
    voiceLocked = false
    endingLockedTap = false
    voiceTargetPackage = null
    purchaseRun = null
    voiceDetachedFromUi = false
    voiceRunMode = PressayRunMode.DICTATION
    commandHost = -1L
    commandCursor = -1
    writingContext = emptyMap()
    frozenSelection = null
    rewriteAnchor = null
    frozenScope = null
    translationLanguage = null
    translateChoosing = false
    rewriteChoosing = false
    voicePhase = PressayRunPhase.IDLE
    editApplying = false
    activeRewrite?.cancel()
    activeRewrite = null
    stopRequested = false
    voiceWarning = null
    liveText = ""
    partialText = ""
    // The text in the observation window and the words to be acknowledged belong to the old account: no settlement, no acknowledgment, not recorded in the new account directory.
    activationHandler.removeCallbacks(observationPoll)
    observation = null
    observationOwnerId = null
    observationRunId = null
    observationHostPackage = null
    runId = null
    runPressedAt = null
    runMetadata.clear()
    runContext = null
    // The text to be returned after confirmation belongs to an old account: Copy operations shall not be provided on the key of a new account.
    pendingLanding = null
    // The last dictation kept for undo/redo is the old account's text: the new account never gets to remove or re-insert it.
    dictationUndo.clear()
    dictionaryUsage.clear()
    clearNotices()
    runOwnerId = owner
    runHistoryAuth = null
  }

  /**
   * One record is a string: the text delivered, plus non-body metadata.
   * Append to the IME's own log (one writer per file).
   * `wordCount` Only from run result metadata (both voice channel and rewrite response are included); this line is not written if there is no metadata.
   * `appName` Write the host package name—Android knows the delivery target, which is more informative than null. Returns whether a line was actually written.
   * Patterns and instruction details are explicitly provided by the caller (the new record must include the pattern), and the field shape is set to `PressayCommandModePolicy.historyFields`.
   *
   * Row-based decision-making is completed in the main thread synchronization (the run state that is retrieved and discarded must not cross threads); the data is stored in the background serial queue.
   * The result is handed over to [onSaved] in the main thread. When the conditions for the row are not met, [onSaved] synchronously returns false.
   */
  private fun appendHistory(
    runId: String,
    status: String,
    text: String,
    hostPackage: String?,
    mode: PressayRunMode,
    selection: String? = null,
    instruction: String? = null,
    onSaved: ((Boolean) -> Unit)? = null
  ) {
    val auth = runHistoryAuth
    val entry = historyEntry(runId, status, text, hostPackage, mode, selection, instruction)
    if (entry == null || auth == null) {
      onSaved?.invoke(false)
      return
    }
    val context = applicationContext
    PressayAccountQueue.keyboard.submit({ PressayAccountDatabase.appendKeyboardHistory(context, store, auth, entry) }) { result ->
      val saved = result.getOrDefault(false)
      if (saved) PressayKeyboardRunBroker.historyAppended()
      onSaved?.invoke(saved)
    }
  }

  /** History displayed in one line based on run results; null when no writeable data exists (no owner, account change, retention period not saved, missing metadata). */
  private fun historyEntry(
    runId: String,
    status: String,
    text: String,
    hostPackage: String?,
    mode: PressayRunMode,
    selection: String?,
    instruction: String?
  ): JSONObject? {
    // The context provided at the time of initiation is written only once: regardless of whether this line is finally written or not, it is discarded upon retrieval.
    val captured = runContext?.takeIf { it.first == runId && mode != PressayRunMode.COMMAND }
    if (runContext?.first == runId) runContext = null
    if (text.isEmpty()) return null
    val owner = runOwnerId ?: return null
    if (owner != store.ownerId()) return null
    val metadata = runMetadata.remove(runId) ?: return null
    if (!metadata.has("wordCount")) return null
    val entry = JSONObject()
      .put("id", runId)
      .put("recordingId", runId)
      .put("asrComplete", true)
      .apply { if (runId == this@PressayKeyboardService.runId) voiceClient?.historyDiagnostics()?.let { snapshot -> put("diagnostics", snapshot.putInto(JSONObject().put("schemaVersion", 1))) } }
      .put("status", status)
      .put("text", text)
      .put("appName", hostPackage?.ifBlank { null } ?: JSONObject.NULL)
      .put("detectedLanguage", metadata.opt("detectedLanguage") ?: JSONObject.NULL)
      .put("durationMs", metadata.optLong("durationMs", 0L))
      .put("wordCount", metadata.optInt("wordCount"))
      .put("createdAt", PressayStore.nowIso())
    // Oral text (full ASR original transcription, files): Only write when there is the original text; send only based on feedback.
    PressayRawTranscript.putInto(entry, metadata.optString("transcript"))
    // Oral context: Only oral and written translations are provided; no reading of the host is required here.
    if (captured != null) entry.put("context", captured.second ?: JSONObject.NULL)
    for ((key, value) in PressayCommandModePolicy.historyFields(mode, selection, instruction)) {
      entry.put(key, if (value is Map<*, *>) JSONObject(value) else value)
    }
    return entry
  }

  /**
   * Fallback: First attempt to copy; historical data is independently maintained with a retention setting. Whether to copy or store in the database is handled by [landed].
   * Launched in the background serial queue, [landed] received the result in the main thread; synchronization was not possible when launching (false, false).
   */
  private fun landInHistory(
    runId: String,
    text: String,
    action: PressayRunMode,
    selection: String? = null,
    instruction: String? = null,
    landed: (copied: Boolean, saved: Boolean) -> Unit
  ) {
    val owner = runOwnerId ?: return landed(false, false)
    if (owner != store.ownerId() || secureInput) return landed(false, false)
    val copied = copyResult(text)
    if (copied) recordDictionaryUsage(runId, text)
    appendHistory(runId, "closed", text, null, action, selection, instruction) { saved -> landed(copied, saved) }
    val landing = HistoryLanding(runId, owner, text, action, copied)
    if (keyboardVisible && !voiceDetachedFromUi) {
      showLandingReceipt(landing)
    } else {
      pendingLanding = landing
    }
  }

  /** Read the explicitly cached retention period of this account. Return null if it is missing or damaged. */
  private fun historyRetention(ownerId: String): PressayStore.HistoryRetention? {
    val preferences = store.preferences(ownerId)
    return PressayStore.HistoryRetention.parseOrNull(preferences.optString("historyRetention", ""))
  }

  /**
   * In onStartInputView, clean up the history of expired accounts.
   * If the retention period cannot be read, skip the entire cycle: Reading without deleting is a safe form of degradation; if deleted incorrectly, there is no way back.
   * Account database access goes through a backend serial queue; the entire round is not performed when the database is not yet migrated to the current version:
   * Migration and old log import are left for the host app, not executed first when the keyboard is not visible.
   */
  private fun compactKeyboardHistory() {
    val auth = store.authSnapshot()
    val owner = auth.ownerId ?: return
    val context = applicationContext
    PressayAccountQueue.keyboard.run {
      PressayAccountDatabase.compactKeyboardHistory(context, store, auth)
    }
    if (historyRetention(owner) != null) store.compactKeyboardDictionaryLog(owner)
  }

  // MARK: keyboard.json (Unique writer of IME; see storage KEYBOARD_FILE_SCHEMA for shape)

  /**
   * Rewrite the entire keyboard.json file: First, read the existing content (pass through unknown fields), fill in the four contract fields, and then apply `mutate`.
   * Android does not fully support the concept: `fullAccessGranted` is always true.
   */
  private fun writeKeyboardFile(mutate: (JSONObject) -> Unit) {
    val current = store.readOwnObject(store.keyboardFile) ?: JSONObject()
    if (!current.has("selectedKeyboardId")) current.put("selectedKeyboardId", JSONObject.NULL)
    if (!current.has("voiceKeyHintSeen")) current.put("voiceKeyHintSeen", false)
    current.put("fullAccessGranted", true)
    if (!current.has("lastSeenAt")) current.put("lastSeenAt", JSONObject.NULL)
    mutate(current)
    store.writeAtomic(store.keyboardFile, current.toString())
  }

  /** The moment of extension occurrence is only written once in onStartInputView. */
  private fun markKeyboardSeen() {
    writeKeyboardFile { it.put("lastSeenAt", PressayStore.nowIso()) }
  }

  // MARK: Keyboard List: The list corresponds to the device.json of the host app, and the selected items correspond to the keyboard.json of the IME.

  private fun reloadKeyboardRoster(continuing: String? = null) {
    val list = store.device().optJSONArray("keyboards") ?: JSONArray()
    val rawIds = mutableListOf<String>()
    val typing = mutableListOf<JSONObject>()
    for (index in 0 until list.length()) {
      val item = list.optJSONObject(index) ?: continue
      val id = item.optString("id")
      when (item.optString("type")) {
        // The two historical voice IDs are converged in place by PressayKeyboardRoster; the unknown voice ID is discarded there.
        "voice" -> rawIds.add(id)

        "ime" -> if (id in KNOWN_TYPING_IDS) {
          rawIds.add(id)
          typing.add(item)
        }
      }
    }
    // Device-level files are unreadable or the list is empty: Fallback to the default enabled list (unique voice interface, manage).
    enabledKeyboardIds = PressayKeyboardRoster.normalizeEnabledIds(rawIds, KNOWN_TYPING_IDS)
      .ifEmpty { PressayKeyboardRoster.defaultEnabledIds() }
    typingKeyboards = typing.filter { it.optString("id") in enabledKeyboardIds }
    val keyboardFile = store.readOwnObject(store.keyboardFile)
    voiceKeyHintSeen = keyboardFile?.optBoolean("voiceKeyHintSeen") == true
    val stored = keyboardFile?.optString("selectedKeyboardId")?.ifBlank { null }
    val migrated = PressayKeyboardRoster.migrateSelectedId(stored)
    // Two historically selected voice surfaces have been migrated to a unique voice surface; the writer of the keyboard.json file is the IME, which writes back the changes in place.
    if (migrated != stored) writeKeyboardFile { it.put("selectedKeyboardId", migrated ?: JSONObject.NULL) }
    selectedKeyboardId = PressayKeyboardRoster.initialPane(enabledKeyboardIds, migrated, continuing)
    if (migrated != null && !PressayKeyboardRoster.isVoicePane(migrated)) lastTypingKeyboardId = migrated
  }

  /** The keyboard being selected is currently cleared. When the selected item is removed, the first item in the list will be restored, without any remaining selected items remaining. */
  private fun activeKeyboardId(): String {
    val selected = selectedKeyboardId
    return if (selected != null && selected in enabledKeyboardIds) {
      selected
    } else {
      enabledKeyboardIds.firstOrNull() ?: PressayKeyboardRoster.VOICE
    }
  }

  /** Secure input context voice mode is not available: Automatically switch to typing mode, without changing the permanently selected item. */
  private fun activeVoicePaneId(): String? = if (secureInput) null else activeKeyboardId().takeIf(PressayKeyboardRoster::isVoicePane)

  /** When there is no typing surface in the list, it falls back to the built-in English wording. */
  private fun selectedTypingKeyboard(): JSONObject? {
    val active = activeKeyboardId()
    val preferred = if (PressayKeyboardRoster.isVoicePane(active)) lastTypingKeyboardId else active
    return typingKeyboards.firstOrNull { it.optString("id") == preferred } ?: typingKeyboards.firstOrNull()
  }

  /**
   * Guided Teaching: Only teach after the home exercise page has been marked on the front end; switch to the voice interface as soon as it appears.
   * (Just remember the selection as sliding past the user) Re-push the model, remove or expire it, and re-push again. The mask will disappear accordingly.
   */
  private fun refreshOnboardingCoach(force: Boolean = false) {
    val coach = if (secureInput || !hostIsSelf || !keyboardVisible) null else PressayOnboardingCoach.current()
    if (!force && coach == renderedCoach) return
    renderedCoach = coach
    val voice = enabledKeyboardIds.firstOrNull(PressayKeyboardRoster::isVoicePane)
    if (coach != null && !recording && activeVoicePaneId() == null && voice != null) {
      selectKeyboard(voice)
      return
    }
    publishModel()
  }

  /** Switch only the face, layout, and engine; the ongoing run is not affected. */
  override fun selectKeyboard(id: String) {
    if (recording || id !in enabledKeyboardIds) return
    selectedKeyboardId = id
    if (!PressayKeyboardRoster.isVoicePane(id)) lastTypingKeyboardId = id
    writeKeyboardFile { it.put("selectedKeyboardId", id) }
    publishModel()
  }

  /**
   * The first letter of the name of the layout is capitalized by default when it appears on the keyboard (keys, same logic as Typeless): The host requires all letters to be capitalized.
   * Locked: Email, website, and password input fields are disabled. EditorInfo is read-only; the host text is not read, so no sentence-by-sentence checks are performed.
   */
  private fun autoShift(layout: String): String {
    if (layout != LAYOUT_QWERTY) return "off"
    val type = currentInputEditorInfo?.inputType ?: return "off"
    if (type and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT) return "off"
    if (type and InputType.TYPE_MASK_VARIATION in LOWERCASE_VARIATIONS) return "off"
    return if (type and InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS != 0) "locked" else "shifted"
  }

  private fun typingGlyph(entry: JSONObject?): String = when {
    entry == null -> "EN"
    entry.optString("layout").startsWith("pinyin") -> "拼"
    else -> entry.optString("locale").take(2).uppercase()
  }

  /** Authentication auto-renewal is handled on the server side: when there is no token or a 401 error, the host app is launched for re-authentication (auth is stored on the mobile side). */
  private fun openMainApp() {
    val intent = packageManager.getLaunchIntentForPackage(packageName)
    try {
      checkNotNull(intent)
      intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
      startActivity(intent)
    } catch (_: Exception) {
      showNotice(NoticeKind.FAILURE, tr(R.string.hint_manual_open_app), null, FAILURE_NOTICE_MS)
    }
  }

  private fun showFailureNotice(message: String, opensApp: Boolean, upgrade: Boolean = false) {
    val generation = hostSessionGeneration
    val owner = store.ownerId()
    val action = when {
      upgrade -> tr(R.string.quota_backup_upgrade)
      opensApp -> tr(R.string.action_open_app)
      else -> null
    }
    showNotice(NoticeKind.FAILURE, message, action, FAILURE_NOTICE_MS) {
      if (keyboardVisible && generation == hostSessionGeneration && owner == store.ownerId()) {
        if (upgrade) openPurchases() else openMainApp()
      }
    }
  }

  // MARK: Enter route: Always write host

  private fun commitToTarget(text: String) {
    currentInputConnection?.commitText(text, 1)
  }

  private fun deleteAtTarget() {
    // Let the editor remove its selection or preceding grapheme. Deleting one UTF-16 unit
    // would remove text outside a selection and could split a surrogate pair.
    sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
  }

  // MARK: Panels

  /**
   * Explicit termination: No host writing, no clipboard entry, no receipt for the termination itself; the issued upstream work is closed with a cancel.
   * The finalized spoken text is permanently removed from the history, and the number of words is calculated locally according to the measurement rules.
   * The command transcription in command mode is not part of the main text and is not retained. When command execution is aborted, the delayed rewriting results are discarded as if they were executed in the 'run' mode.
   */
  private fun abortActiveRun() {
    if (!runActive()) return
    val id = runId
    val mode = voiceRunMode
    val formed = if (mode != PressayRunMode.COMMAND) (liveText + partialText).trim() else ""
    activeRewrite?.cancel()
    activeRewrite = null
    reportRunTerminal("run_cancelled")
    // Aborting the original transcription that has stabilized at the moment of interruption; the tail that is not yet stable in the formed text is not included.
    val rawTranscript = voiceClient?.rawTranscript()
    voiceClient?.cancel()
    voiceClient = null
    editApplying = false
    if (id != null && formed.isNotEmpty()) {
      runMetadata[id] = PressayRawTranscript.putInto(
        JSONObject()
          .put("durationMs", (SystemClock.uptimeMillis() - pressStartedAt).coerceAtLeast(0))
          .put("detectedLanguage", JSONObject.NULL)
          .put("wordCount", PressayWordCount.count(formed)),
        rawTranscript
      )
      appendHistory(id, "closed", formed, voiceTargetPackage, mode)
    } else {
      id?.let { runMetadata.remove(it) }
    }
    resetVoice(null)
  }

  /** Running (confirmed recording, organization, or command execution): Secondary key hidden, top bar switching voice status. */
  private fun runActive(): Boolean = (recording && voiceConfirmed) || editApplying

  /**
   * Terminal Response (voice keyboard, same as Typeless): No output if successful, only reports "success" and takes away the full progress;
   * The failure is moved to the top bar position for reading, no longer occupying the line above the capsule; `null` marks the start of a new run, both should be removed.
   */
  private fun setStatus(message: String?, positive: Boolean = false) {
    activationHandler.removeCallbacks(clearSucceeded)
    succeededShowing = positive
    if (positive) activationHandler.postDelayed(clearSucceeded, SUCCESS_NOTICE_MS)
    val failure = message?.takeIf { it.isNotBlank() && !positive }
    if (failure != null) {
      showNotice(NoticeKind.FAILURE, failure, null, FAILURE_NOTICE_MS)
    } else {
      dropNotice(NoticeKind.FAILURE)
      publishModel()
    }
  }

  // MARK: Click-to-speak (single-click semantics)

  /**
   * The host selection process only involves using the “Help Me Write” button. The `T_press` is read once by `getSelectedText` to generate the command materials:
   * Secure input fields do not read; if not read, they are treated as having no material and do not require text interface supplementation.
   */
  private fun readSelectionOnce(): String? = PressayCommandModePolicy.frozenSelection(currentSelection(currentInputConnection).getOrNull())

  /** The difference between read failure and no electoral district should be retained. When writing back, read failure must be downgraded. */
  private fun currentSelection(connection: android.view.inputmethod.InputConnection?): Result<String?> = runCatching {
    check(!secureInput && connection != null)
    connection.getSelectedText(0)?.toString()
  }

  /** For the translation target picker in voice keyboard, read the account's preferred targets fresh each time. The host app writes the preferences and the keyboard reads them. */
  private fun translationLanguages(): List<String> {
    if (secureInput) return emptyList()
    val saved = store.preferences(store.ownerId()).optJSONArray("translationLanguages") ?: return emptyList()
    return PressayTranslationTargets.parse((0 until saved.length()).map(saved::opt))
  }

  private val versionPolicyListener: (String) -> Unit = {
    activationHandler.post { reflectVersionPolicy() }
  }

  private fun reflectVersionPolicy() {
    if (!keyboardVisible || destroyed || secureInput) return
    val snapshot = JSONObject(PressayVersionPolicy.cached(this))
    val desired = when {
      snapshot.optBoolean("blocked") -> NoticeKind.VERSION_REQUIRED

      snapshot.isNull("dismissedAt") && snapshot.optJSONObject("policy")?.optString("status") == "deprecated" ->
        NoticeKind.VERSION_RECOMMENDED

      else -> null
    }
    val previous = noticeScheduler.entry("client-policy")?.content?.kind
    if (previous == desired) return
    if (desired != null) {
      showVersionNotice(desired == NoticeKind.VERSION_REQUIRED)
    } else if (previous != null) {
      dropNotice(previous)
    }
  }

  private fun showVersionNotice(blocked: Boolean) {
    if (blocked && runActive()) abortActiveRun()
    showNotice(
      if (blocked) NoticeKind.VERSION_REQUIRED else NoticeKind.VERSION_RECOMMENDED,
      tr(if (blocked) R.string.error_update_client else R.string.update_recommended),
      tr(R.string.update_action),
      null,
      tone = if (blocked) "error" else "info",
      key = "client-policy"
    ) {
      val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(PressayVersionPolicy.download))
      intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        startActivity(intent)
      } catch (_: android.content.ActivityNotFoundException) {
        openMainApp()
      }
    }
  }

  private fun prepareRecording(mode: PressayRunMode) {
    if (secureInput) return
    if (PressayVersionPolicy.blocked(this)) {
      showVersionNotice(true)
      PressayVersionPolicy.check(this)
      return
    }
    if (recording || editApplying) return
    // The capsule only exists on the voice interface; in case a touch is received on the typing interface, it will never run.
    if (activeVoicePaneId() == null) return
    val auth = store.authSnapshot()
    if (auth.accessToken.isNullOrBlank() || auth.ownerId.isNullOrBlank()) {
      showFailureNotice(tr(R.string.error_session_expired_open_app), opensApp = true)
      return
    }
    if (!store.hasDataSendingConsent(auth.ownerId)) {
      showFailureNotice(tr(R.string.error_data_sending_consent_required), opensApp = true)
      return
    }
    val blocker = PressayCapturePrerequisites.inspect(this).blocker()
    if (blocker != null) {
      // If permissions are insufficient, do not create FGS or AudioRecord; provide an explicit recovery action.
      showFailureNotice(tr(R.string.error_microphone_permission), opensApp = true)
      return
    }
    // The pattern is frozen at the entry in T_press: subsequent slicing, hiding, and reconstruction will not be rewritten.
    // Only the "Help Me Write" key selection is readable; otherwise, it will be frozen as material.
    voiceRunMode = mode
    commandHost = hostSessionGeneration
    commandCursor = hostSelectionStart
    writingContext = if (mode == PressayRunMode.COMMAND) readWritingContext() else emptyMap()
    frozenSelection = if (mode == PressayRunMode.COMMAND) readSelectionOnce() else null
    translationLanguage = null
    voiceTargetPackage = currentInputEditorInfo?.packageName
    PressayDevLog.w(COMMAND_TAG) { "press: mode=$voiceRunMode frozen=${frozenSelection?.length ?: 0} host=$voiceTargetPackage" }
    voiceDetachedFromUi = false
    liveText = ""
    partialText = ""
    recording = true
    voiceConfirmed = false
    voiceLocked = false
    endingLockedTap = false
    dropNotice(NoticeKind.FAILURE)
    dropNotice(NoticeKind.TRUNCATED)
    dropNotice(NoticeKind.QUOTA)
    dropNotice(NoticeKind.QUOTA_BACKUP)
    runPressedAt = java.time.Instant.now().toString()
    purchaseRun = null
    runId = UUID.randomUUID().toString()
    runHistoryAuth = auth
    runOwnerId = auth.ownerId
    stopRequested = false
    voiceWarning = null
    setStatus(null)
    run {
      // Translation and oral narration are identical with cursor positioning; capsules are not read aloud.
      val inputContext = if (!secureInput && voiceRunMode != PressayRunMode.COMMAND) {
        val connection = currentInputConnection
        PressayWirePayloads.dictationContext(
          currentInputEditorInfo?.packageName,
          runCatching { connection?.getTextBeforeCursor(1000, 0)?.toString() }.getOrNull(),
          runCatching { connection?.getTextAfterCursor(1000, 0)?.toString() }.getOrNull(),
          null
        )
      } else {
        null
      }
      val captured = inputContext?.takeIf(PressayWirePayloads::hasContextText)
      // The context that the historical lines need to include is provided to the model; if there are no instructions or security inputs in this round, the previous round will be cleared.
      val envelope = captured?.let { context ->
        val publicKey = runOwnerId?.let { store.account(it)?.optString("encryptionPublicKey") }
        PressayContextEnvelope.encrypt(context, publicKey)
      }
      runContext = captured?.let { runId!! to envelope }
      val capturedRunId = runId!!
      val capturedMode = voiceRunMode
      pendingCapture = {
        // Assigned before preparing: a failure to start resets the voice state (and this client) from its callback.
        val client = ensureWarmVoiceClient() ?: PressayVoiceClient(this, this)
        voiceClient = client
        client.setHostSessionGeneration(hostSessionGeneration)
        // The capture starts now: audio and durations count from the confirmation, not from the press.
        client.prepare(auth, SystemClock.uptimeMillis(), capturedRunId, capturedMode, envelope)
      }
    }
  }

  private fun confirmRecording() {
    if (!recording || voiceConfirmed) return
    val auth = store.authSnapshot()
    if (auth != runHistoryAuth || !store.hasDataSendingConsent(auth.ownerId)) {
      cancelPreparedRecording()
      return
    }
    pendingCapture?.let { start ->
      pendingCapture = null
      start()
    }
    // The client reports its own failure to start (permission, consent) through its terminal callback.
    if (!recording) return
    voiceConfirmed = true
    publishModel()
    // The translation process occurs during the T_confirm phase, when the start configuration is determined. No networking is allowed before confirmation, and the start signal is sent only after confirmation has been received.
    voiceClient?.confirm(translationLanguage, practice = hostIsSelf && PressayOnboardingCoach.current() != null)
  }

  private fun finishRecording(stopAtTicks: Long = android.os.SystemClock.uptimeMillis()) {
    if (!recording) return
    if (!voiceConfirmed) {
      cancelPreparedRecording()
      return
    }
    stopRequested = true
    publishModel()
    voiceClient?.stop(stopAtTicks)
  }

  private fun cancelPreparedRecording() {
    activationHandler.removeCallbacks(showHoldHint)
    activationPending = false
    holdHintShowing = false
    if (pendingCapture != null) {
      // Never started: the idle client keeps its warm-up tickets.
      pendingCapture = null
    } else {
      voiceClient?.cancel()
      voiceClient = null
    }
    recording = false
    voiceConfirmed = false
    voiceLocked = false
    endingLockedTap = false
    voiceTargetPackage = null
    voiceDetachedFromUi = false
    voiceRunMode = PressayRunMode.DICTATION
    writingContext = emptyMap()
    frozenSelection = null
    rewriteAnchor = null
    frozenScope = null
    translationLanguage = null
    translateChoosing = false
    rewriteChoosing = false
    voicePhase = PressayRunPhase.IDLE
    liveText = ""
    partialText = ""
    stopRequested = false
    voiceWarning = null
    publishModel()
    ensureWarmVoiceClient()
  }

  override fun onPhase(phase: PressayRunPhase) {
    if (voicePhase == PressayRunPhase.IDLE && phase != PressayRunPhase.IDLE) {
      PressayVersionPolicy.check(this)
    }
    voicePhase = phase
    if (!recording || voiceDetachedFromUi) return
    // Termination discipline requires a further click to stop: The end method is specified above the continuous capsule.
    when (phase) {
      PressayRunPhase.PREPARING, PressayRunPhase.SUSTAINED, PressayRunPhase.REFINING -> publishModel()
      PressayRunPhase.IDLE, PressayRunPhase.SUCCEEDED, PressayRunPhase.FAILED -> Unit
    }
  }

  override fun onLevel(level: Float) {
    // Android has real volume: the waveform is drawn accordingly (RN capsule), and it is only provided in confirmed recordings.
    if (!recording || !voiceConfirmed) return
    surface?.level(level)
  }

  override fun onLive(liveText: String, partialText: String) {
    if (!recording && voiceClient == null) return
    this.liveText = liveText
    this.partialText = partialText
  }

  override fun onWarning(remainingMs: Long, urgent: Boolean) {
    if (voiceDetachedFromUi) return
    val seconds = ((remainingMs + 999) / 1_000).coerceAtLeast(0)
    voiceWarning = if (urgent) tr(R.string.status_auto_ending, seconds) else tr(R.string.status_one_minute_remaining)
    publishModel()
  }

  override fun onRetryReady(id: String, temporary: Boolean) {
    if (runId != id) return
    val client = voiceClient ?: return
    fun valid() = keyboardVisible && !secureInput && !voiceDetachedFromUi && runOwnerId == store.ownerId() &&
      commandHost == hostSessionGeneration && (voiceRunMode != PressayRunMode.COMMAND ||
        (commandCursor >= 0 && commandCursor == hostSelectionStart &&
          (frozenScope?.let { scope ->
            rewriteAnchor != null && readRewriteRange(currentInputConnection, scope).getOrNull() == rewriteAnchor
          } ?: (frozenSelection == readSelectionOnce() && writingContext.isNotEmpty() && writingContext == readWritingContext()))))
    if (!valid()) { abortActiveRun(); return }
    dropNotice(NoticeKind.QUOTA_BACKUP)
    showNotice(NoticeKind.QUOTA_BACKUP, tr(if (temporary) R.string.asr_temporary else R.string.asr_failed), tr(R.string.asr_retry), null, "warning") {
      if (voiceClient === client && client.retryReady) {
        if (!valid()) { abortActiveRun(); return@showNotice }
        dropNotice(NoticeKind.QUOTA_BACKUP)
        showNotice(NoticeKind.QUOTA_BACKUP, tr(R.string.asr_running), tr(R.string.asr_cancel), null) { abortActiveRun() }
        client.retryFile()
      }
    }
  }

  override fun onDeliveryWait(requestId: String, quota: Boolean) {
    if (!PressayKeyboardTerminal.waiting(requestId, runId, recording, voicePhase)) return
    if (!voiceConfirmed || secureInput || !keyboardVisible || voiceDetachedFromUi ||
      runHistoryAuth != store.authSnapshot() || !store.hasDataSendingConsent(runOwnerId)) return
    val slow = tr(R.string.quota_backup_slow)
    val message = if (quota) tr(R.string.quota_backup_title) + "\n" + slow else slow
    showNotice(
      NoticeKind.QUOTA_BACKUP,
      message,
      if (quota) tr(R.string.quota_backup_upgrade) else null,
      visibleMs = null,
      tone = if (quota) "warning" else "info"
    ) {
      openPurchases()
    }
  }

  private fun openPurchases() {
    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("pressay://purchases"))
      .setPackage(packageName).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      startActivity(intent)
      if (runActive()) purchaseRun = runId
    } catch (_: Exception) {
      openMainApp()
    }
  }

  override fun onQuotaNotice(notice: PressayQuotaNotice) {
    if (!PressayQuotaNoticeVisibility.canAcknowledge(
        notice.hostSessionGeneration,
        hostSessionGeneration,
        keyboardVisible
      ) || recording || editApplying || secureInput || store.ownerId().isNullOrBlank()
    ) {
      return
    }
    showQuotaNotice(notice)
  }

  /** Run for final state event attribution: The final moment is finalized, and when the backend results are stored, the run state is cleared along with resetVoice. */
  private class RunTerminalTarget(
    val id: String,
    val mode: PressayRunMode,
    val serverRunId: String?,
    /** Realtime/file ASR diagnostics, frozen by the voice client at the run's terminal state. */
    val asrDiagnostics: PressayAsrDiagnostics.Snapshot?,
    val pressedAt: String?
  )

  private fun runTerminalTarget(): RunTerminalTarget? {
    val id = runId ?: return null
    if (!voiceConfirmed || secureInput || store.ownerId() != runOwnerId) return null
    val client = voiceClient
    return RunTerminalTarget(id, voiceRunMode, client?.serverRunId, client?.asrDiagnosticsSnapshot(), runPressedAt)
  }

  private fun reportRunTerminal(name: String, reason: String? = null, target: RunTerminalTarget? = runTerminalTarget()) {
    target ?: return
    clientEvents.reportRunTerminal(name, target.id, target.mode, reason, target.serverRunId, asrDiagnostics = target.asrDiagnostics, startKeyPressedAt = target.pressedAt)
  }

  /** Report the final state of historical data based on the actual drop point: first based on the copy result, then based on the historical storage result. */
  private fun reportLanding(copied: Boolean, saved: Boolean, target: RunTerminalTarget?) {
    val event = landingEvent(copied, saved)
    reportRunTerminal(event, reason = if (event == "run_editable_failed") "clipboard_write_failed" else null, target = target)
  }

  private fun landingEvent(copied: Boolean, saved: Boolean): String = when {
    copied -> "run_editable_clipboard"
    saved -> "run_editable_history"
    else -> "run_editable_failed"
  }

  override fun onTerminal(requestId: String, outcome: PressayVoiceOutcome) {
    // An explicit abort or a new press may have won while this result waited on the main queue.
    if (!PressayKeyboardTerminal.accepts(requestId, runId, recording)) return
    if (runHistoryAuth != store.authSnapshot() || !store.hasDataSendingConsent(runOwnerId)) {
      rebindRunOwner()
      publishModel()
      return
    }
    // The normal fields have been synchronized to cancelled/discarded after entering secure input; any queued terminals
    // Nothing shall be reinserted, stored on disk, vibrated, or overwritten in the secure field, nor shall it be discarded in a one-time manner.
    if (secureInput) return
    when (outcome) {
      is PressayVoiceOutcome.Completed -> completeVoice(outcome)

      PressayVoiceOutcome.Empty, PressayVoiceOutcome.Cancelled -> {
        reportRunTerminal(if (outcome == PressayVoiceOutcome.Empty) "run_empty" else "run_cancelled")
        // Empty transcription does not indicate failure: remains silent, does not report errors, does not record history, and does not write to the host.
        liveText = ""
        partialText = ""
        resetVoice(null)
      }

      is PressayVoiceOutcome.Failed -> failVoice(outcome)
    }
  }

  private fun completeVoice(outcome: PressayVoiceOutcome.Completed) {
    val durationMs = outcome.durationMs
    if (secureInput || store.ownerId() != runOwnerId) {
      // Delayed results under secure input context are terminated as failures: no screen display, no persistence, no logging of history.
      // The results of changes in the account should also be discarded and not written into another account directory.
      // In a secure context, even telemetry is not sent: One of the four consequences of setting security to "do not send any requests" is that no requests are sent at all.
      // Telemetry is no exception—there should be no outbound traffic beside the password field, even if the request body contains only a single event name.
      // The cost is that this run disappears from the metrics; the old run is not recorded in the new account after the account change.
      runId?.let { runMetadata.remove(it) }
      resetVoice(if (secureInput) tr(R.string.status_secure_voice_discarded) else null)
      return
    }
    runId?.let { id ->
      runMetadata[id] = PressayRawTranscript.putInto(
        JSONObject()
          .put("durationMs", durationMs)
          .put("detectedLanguage", outcome.detectedLanguage ?: JSONObject.NULL)
          .put("wordCount", outcome.wordCount),
        outcome.rawTranscript
      )
    }
    when (voiceRunMode) {
      PressayRunMode.COMMAND -> executeCommandMode(outcome)
      PressayRunMode.DICTATION, PressayRunMode.TRANSLATION -> deliverDirect(outcome)
    }
  }

  /**
   * Oral and Translation Final State: The keyboard is automatically written to the host during delivery; if it cannot be written, the text will be left in the history and a receipt will be generated.
   *, never use the old InputConnection, and do not expose it to any new hosts.
   * The `raw_recovery` result does not write the host, follows the same historical path with a receipt.
   */
  private fun deliverDirect(outcome: PressayVoiceOutcome.Completed) {
    val refinedText = outcome.refinedText
    val id = runId
    val mode = voiceRunMode
    val connection = currentInputConnection
    val committed = PressayTranslationTargets.writesHost(mode, outcome.quality) && PressayDetachedDeliveryPolicy.canCommitDirect(
      keyboardVisible = keyboardVisible,
      detachedFromUi = voiceDetachedFromUi,
      connectionAvailable = connection != null
    ) && connection?.commitText(refinedText, 1) == true
    if (committed) {
      // Write directly in plain text: no carriage return, no sending, no execution of target application actions.
      // The direct delivery result is a service event: Only the keyboard knows the success or failure of the host commit.
      reportRunTerminal("run_editable_inserted")
      // Only a write the keyboard itself saw land can be undone: resetVoice below publishes the undo key.
      dictationUndo.recorded(refinedText)
      id?.let { recordDictionaryUsage(it, refinedText) }
      id?.let { appendHistory(it, "inserted", refinedText, currentInputEditorInfo?.packageName, mode) }
      PressayKeyboardRunBroker.inserted(packageName, currentInputEditorInfo?.packageName, mode)
      // Only oral direct writing of window opening: The command mode change is about the content, not a mishearing.
      // What is written is the translation. Similarly, no window is opened, and no oral quality indicators are reported; the previous window continues to settle as usual.
      if (PressayTranslationTargets.opensObservation(mode)) {
        scheduleDictionaryObservation(refinedText)
      } else {
        endDictionaryObservation()
      }
      val surfaceVisible = !voiceDetachedFromUi
      resetVoice(tr(R.string.status_inserted))
      // The interrupted session will be recorded as usual, and the receipt description will be spoken out here.
      // The text has been written in, not a failure. The same position shows a warning receipt.
      if (outcome.partialAsr && surfaceVisible) {
        val label = when {
          outcome.quality == "raw_recovery" -> R.string.check_raw
          mode == PressayRunMode.TRANSLATION -> R.string.check_translation
          else -> R.string.check_dictation
        }
        showNotice(NoticeKind.TRUNCATED, tr(label), null, PressaySpeechFallback.REVIEW_NOTICE_MS)
      } else if (outcome.microphoneTruncated && surfaceVisible) {
        showNotice(NoticeKind.TRUNCATED, tr(R.string.status_microphone_truncated), null, FAILURE_NOTICE_MS)
      }
      return
    }
    val target = runTerminalTarget()
    if (id != null) {
      landInHistory(id, refinedText, mode) { copied, saved -> reportLanding(copied, saved, target) }
    } else {
      reportRunTerminal("run_editable_failed", reason = "clipboard_write_failed", target = target)
    }
    resetVoice(null)
  }

  /**
   * Instruction Final State: The instruction takes the stable transcription of 'run', without going through final editing.
   * The frozen selection is a material (optional), which has been obtained through the writing request of `commands` for the text and delivery intentions.
   */
  private fun executeCommandMode(outcome: PressayVoiceOutcome.Completed) {
    val id = runId
    val selection = frozenSelection
    val scope = frozenScope
    val instruction = PressayCommandModePolicy.instruction(outcome.transcript, outcome.refinedText)
    if (id == null || instruction == null) {
      PressayDevLog.w(COMMAND_TAG) { "rewrite skipped: run=${id != null} selection=${selection != null} instruction=${instruction != null}" }
      // Not hearing instructions is the empty final state; not having a selection is not a failure. Writing instructions allows the generation of content without materials.
      runId?.let { runMetadata.remove(it) }
      if (instruction == null) {
        reportRunTerminal("run_empty")
      } else {
        reportRunTerminal("run_failed", reason = "command_failed")
      }
      resetVoice(null)
      return
    }
    if (instruction.length > PressayCommandLimits.INSTRUCTION_MAX_LENGTH) {
      runMetadata.remove(id)
      reportRunTerminal("run_failed", reason = "command_failed")
      resetVoice(null)
      showFailureNotice(tr(R.string.error_fix_input), opensApp = false)
      return
    }
    editApplying = true
    val expectedOwner = runOwnerId
    val durationMs = outcome.durationMs
    publishModel()
    // Capture the main owner at the time of initiation (ownership network gate): The worker compares before exiting the network using the same auth snapshot.
    // The callback also uses the captured value. After rebindRunOwner, runOwnerId belongs to the new account.
    activeRewrite = rewriteClient.rewriteSelection(
      expectedOwnerId = expectedOwner,
      selection = selection.orEmpty(),
      writingContext = writingContext,
      instruction = instruction,
      onSuccess = { result, wordCount, delivery ->
        if (!editApplying || runId != id) return@rewriteSelection
        activeRewrite = null
        if (secureInput || runOwnerId != expectedOwner || runHistoryAuth != store.authSnapshot() || !store.hasDataSendingConsent(expectedOwner)) {
          finishEdit(null)
          return@rewriteSelection
        }
        // Rewrite the receipt with wordCount, and the number of characters in historical lines should only come from here.
        // The spoken command line text is the original identification of the spoken command, not the model result; values equivalent to `command.instruction` are also written as such.
        runMetadata[id] = PressayRawTranscript.putInto(
          JSONObject()
            .put("durationMs", durationMs)
            .put("detectedLanguage", JSONObject.NULL)
            .put("wordCount", wordCount),
          outcome.rawTranscript
        )
        writeBackCommandModeResult(id, selection, scope, instruction, result, delivery)
      },
      onFailure = { message, recovery ->
        if (!editApplying || runId != id) return@rewriteSelection
        PressayDevLog.w(COMMAND_TAG) { "rewrite failed" }
        activeRewrite = null
        // Neither ineffective instructions nor service failures will change the selection; if the account has changed, it will be silently closed.
        runMetadata.remove(id)
        if (!secureInput && runOwnerId == expectedOwner && runHistoryAuth == store.authSnapshot() && store.hasDataSendingConsent(expectedOwner)) {
          reportRunTerminal("run_failed", reason = "command_failed")
          finishEdit(null)
          showFailureNotice(
            message,
            recovery == PressayVoiceOutcome.Recovery.MAIN_APP,
            upgrade = recovery == PressayVoiceOutcome.Recovery.UPGRADE_PRO
          )
        } else {
          finishEdit(null)
        }
      }
    )
  }

  /**
   * Read the selection again before writing back, determine based on delivery intent: replace only when the frozen selection is not empty and different from the current selection
   * When the characters are identical, `commitText` is replaced entirely; insert occurs only when no selection is made, or currently no selection is made `commitText`, at the position where the cursor is located.
   * In other cases, the materials are archived and returned, and no other selections or materials are covered.
   * A rewrite range ([scope]) is recomputed around the current cursor instead: it is replaced only when its text is
   * identical to the frozen material, by selecting that material and committing over it in a single write.
   */
  private fun writeBackCommandModeResult(
    id: String,
    frozen: String?,
    scope: PressayRewriteScope?,
    instruction: String,
    result: String,
    delivery: PressayCommandDelivery
  ) {
    endDictionaryObservation()
    val connection = currentInputConnection
    val current = currentSelection(connection)
    val anchor = scope?.let { readRewriteRange(connection, it).getOrNull() }
    val around = anchor?.range
    val sameApp = !voiceTargetPackage.isNullOrBlank() && currentInputEditorInfo?.packageName == voiceTargetPackage
    val matches = if (scope == null) {
      current.isSuccess && PressayCommandModePolicy.canWriteBack(delivery, frozen, current.getOrNull())
    } else {
      current.isSuccess && anchor != null && anchor == rewriteAnchor && anchor.canReplace(current.getOrNull()) &&
        PressayCommandModePolicy.canWriteBack(delivery, frozen, around?.text)
    }
    val sameCursor = commandCursor < 0 || commandCursor == hostSelectionStart
    val writable = sameApp && commandHost == hostSessionGeneration && sameCursor && matches &&
      (scope != null || writingContext == readWritingContext()) &&
      PressayDetachedDeliveryPolicy.canCommitDirect(
        keyboardVisible = keyboardVisible,
        detachedFromUi = voiceDetachedFromUi,
        connectionAvailable = connection != null
      )
    PressayDevLog.w(COMMAND_TAG) {
      "write back: delivery=$delivery scope=${scope?.wire} frozen=${frozen?.length ?: -1} current=${current.getOrNull()?.length ?: -1} " +
        "range=${around?.text?.length ?: -1} sameApp=$sameApp " +
        "visible=$keyboardVisible detached=$voiceDetachedFromUi connection=${connection != null} writable=$writable"
    }
    val committed = writable && if (around == null || !current.getOrNull().isNullOrEmpty()) {
      connection?.commitText(result, 1) == true
    } else {
      replaceRewriteRange(connection!!, around, hostSelectionStart, hostSelectionEnd, result) {
        currentInputConnection === connection && keyboardVisible && !voiceDetachedFromUi &&
          commandHost == hostSessionGeneration && currentSelection(connection).getOrNull() == around.text
      }
    }
    if (committed) {
      // The command's write is the latest voice write: undo puts its material (the selection or the range) back.
      // Either way the result now ends right before the cursor.
      val material = around?.text ?: current.getOrNull().orEmpty()
      dictationUndo.recorded(result, if (delivery == PressayCommandDelivery.REPLACE) material else "")
      reportRunTerminal("run_editable_inserted")
      recordDictionaryUsage(id, result)
      appendHistory(id, "inserted", result, currentInputEditorInfo?.packageName, PressayRunMode.COMMAND, frozen, instruction)
      PressayKeyboardRunBroker.inserted(packageName, currentInputEditorInfo?.packageName, PressayRunMode.COMMAND)
      finishEdit(tr(R.string.status_inserted))
      return
    }
    val target = runTerminalTarget()
    landInHistory(id, result, PressayRunMode.COMMAND, frozen, instruction) { copied, saved -> reportLanding(copied, saved, target) }
    finishEdit(null)
  }

  private fun finishEdit(message: String?) {
    editApplying = false
    resetVoice(message)
  }

  private fun failVoice(outcome: PressayVoiceOutcome.Failed) {
    // No deliverable results: Both oral and directive modes were reported as complete failures; the rewritten directive transcription was not considered substantive and was not retained.
    val reason = when (outcome.kind) {
      PressayVoiceOutcome.FailureKind.MICROPHONE_BUSY -> "microphone_unavailable"
      PressayVoiceOutcome.FailureKind.MICROPHONE_PERMISSION -> "microphone_permission_denied"
      PressayVoiceOutcome.FailureKind.NETWORK -> "network_unavailable"
      PressayVoiceOutcome.FailureKind.SERVICE -> "service_unavailable"
      PressayVoiceOutcome.FailureKind.AUDIO_ENCODING -> "audio_encoding_failed"
    }
    reportRunTerminal("run_failed", reason = reason)
    runId?.let { runMetadata.remove(it) }
    liveText = ""
    partialText = ""
    resetVoice(null)
    showFailureNotice(
      outcome.message,
      outcome.recovery == PressayVoiceOutcome.Recovery.MAIN_APP,
      upgrade = outcome.recovery == PressayVoiceOutcome.Recovery.UPGRADE_PRO
    )
  }

  // MARK: Directly write observation window

  /** Read the selected area and the local text on both sides; if the limit is exceeded or the text cannot be read, this window will be abandoned. */
  private fun readFieldSnapshot(): String? {
    if (secureInput) return null
    val connection = currentInputConnection ?: return null
    return try {
      val before = connection.getTextBeforeCursor(5000, 0)?.toString() ?: return null
      val selected = connection.getSelectedText(0)?.toString() ?: ""
      val after = connection.getTextAfterCursor(5000, 0)?.toString() ?: return null
      PressayDictionaryObservation.snapshot(before, selected, after)
    } catch (_: Throwable) {
      null
    }
  }

  /**
   * Oral direct writing success means opening the window: The entire frame will be opened only after the text is written. To start a new direct writing session, first press "Switch Input Box" to end and settle the previous window.
   * At most one window at a time. No window will open for secure input fields.
   */

  /**
   * Wait for 200 milliseconds after writing to read the input again to determine the window condition:
   * The host (such as Chrome) updates InputConnection asynchronously, and what is read immediately is still the content before writing. This may lead to an incorrect judgment that "the snapshot does not contain written text" and thus no window is opened.
   * Read-only once, no retrying; abandonment occurs if the host session level changes or the keyboard is dismissed.
   */
  private fun scheduleDictionaryObservation(insertedText: String) {
    endDictionaryObservation()
    val generation = hostSessionGeneration
    val auth = runHistoryAuth ?: return
    activationHandler.postDelayed({
      if (hostSessionGeneration == generation && store.authSnapshot() == auth) {
        startDictionaryObservation(insertedText)
      } else {
        PressayDevLog.w(OBSERVATION_TAG) { "open skipped: host session changed" }
      }
    }, OBSERVATION_OPEN_DELAY_MS)
  }

  private fun startDictionaryObservation(insertedText: String) {
    endDictionaryObservation()
    if (secureInput || !keyboardVisible) {
      PressayDevLog.w(OBSERVATION_TAG) { "open skipped: secure=$secureInput visible=$keyboardVisible" }
      return
    }
    val owner = store.ownerId()?.takeIf(store::hasDataSendingConsent) ?: return
    val text = readFieldSnapshot()
    if (text == null) {
      PressayDevLog.w(OBSERVATION_TAG) { "open failed: snapshot unavailable (connection=${currentInputConnection != null})" }
      return
    }
    val session = PressayDictionaryObservation.open(insertedText, text, SystemClock.uptimeMillis())
    if (session == null) {
      PressayDevLog.w(OBSERVATION_TAG) { "open failed: contains=${PressayDictionaryObservation.containsInserted(text, insertedText)} fieldLength=${text.length}" }
      return
    }
    PressayDevLog.w(OBSERVATION_TAG) { "opened: fieldLength=${text.length}" }
    observation = session
    observationOwnerId = owner
    observationRunId = runId
    observationHostPackage = currentInputEditorInfo?.packageName
    observationGeneration = hostSessionGeneration
    activationHandler.postDelayed(observationPoll, PressayDictionaryObservation.POLL_MS)
  }

  /** End condition: changes in the host/input box, the entire box is cleared, no activity for 15 seconds since the last modification; Enter ends within performEnter. */
  private fun pollDictionaryObservation() {
    val session = observation ?: return
    if (hostSessionGeneration != observationGeneration || !keyboardVisible ||
      observationOwnerId != store.ownerId() || !store.hasDataSendingConsent(observationOwnerId)
    ) {
      PressayDevLog.w(OBSERVATION_TAG) { "ended: host changed or keyboard hidden" }
      endDictionaryObservation()
      return
    }
    val snapshot = readFieldSnapshot()
    // If the sampling fails once (cannot be read, selection exceeds limit), this window will end. The learning results will be calculated based on the last valid snapshot, consistent with Typeless.
    if (snapshot == null) {
      PressayDevLog.w(OBSERVATION_TAG) { "ended: snapshot unavailable" }
      endDictionaryObservation()
      return
    }
    if (snapshot.isEmpty()) {
      // Clearing may mean pressing the host's send button: After clearing the words, the last non-empty snapshot will be settled. Observe and confirm whether to keep it as it is.
      PressayDevLog.w(OBSERVATION_TAG) { "ended: field cleared" }
      endDictionaryObservation()
      return
    }
    if (session.observe(snapshot, SystemClock.uptimeMillis())) {
      PressayDevLog.w(OBSERVATION_TAG) { "ended: idle" }
      endDictionaryObservation(confirmed = true)
      return
    }
    activationHandler.postDelayed(observationPoll, PressayDictionaryObservation.POLL_MS)
  }

  /** End of the process means settlement: Observe and confirm independent supplementary reports; no changes or major changes will not be submitted for learning words. Other modifications will only be judged once. */
  private fun endDictionaryObservation(confirmed: Boolean = false) {
    val session = observation ?: return
    observation = null
    activationHandler.removeCallbacks(observationPoll)
    val observedRunId = observationRunId
    observationRunId = null
    if (confirmed && session.lastContent.isNotEmpty() && !secureInput && observedRunId != null && observationOwnerId == store.ownerId()) {
      clientEvents.reportRunTerminal(
        "run_editable_inserted",
        observedRunId,
        PressayRunMode.DICTATION,
        dictationObservation = if (PressayDictionaryObservation.containsInserted(session.lastContent, session.insertedText)) "unmodified" else "modified",
        expectedOwnerId = observationOwnerId
      )
    }
    val outcome = session.outcome(secureInput)
    PressayDevLog.w(OBSERVATION_TAG) { "settled: $outcome" }
    if (outcome != PressayDictionaryObservation.Outcome.UPLOAD) return
    val owner = observationOwnerId
    val generation = observationGeneration
    val hostPackage = observationHostPackage
    lexemeClient.judge(
      expectedOwnerId = owner,
      observation = session,
      applicationName = applicationLabel(hostPackage),
      applicationIdentifier = hostPackage,
      onSuccess = { candidates ->
        PressayDevLog.w(OBSERVATION_TAG) { "judged: ${candidates.size} candidate(s)" }
        learnCandidates(owner, candidates, generation)
      },
      onFailure = { PressayDevLog.w(OBSERVATION_TAG) { "judge failed" } }
    )
  }

  private fun applicationLabel(packageName: String?): String? = packageName?.let {
    try {
      packageManager.getApplicationLabel(packageManager.getApplicationInfo(it, 0)).toString()
    } catch (_: Throwable) {
      null
    }
  }

  private fun learnCandidates(owner: String?, candidates: List<PressayLexemeClient.Candidate>, generation: Long) {
    if (owner == null || owner != store.ownerId() || candidates.isEmpty()) return
    val file = store.keyboardDictionaryLogFile(owner)
    val entries = store.learningEntries(owner)
    val changes = mutableListOf<JSONObject>()
    for (candidate in candidates) {
      val line = PressayLearning.prepare(entries, candidate.word, candidate.heardAs) ?: continue
      if (store.appendLine(file, line.toString())) changes.add(line)
    }
    if (changes.isEmpty() || secureInput || generation != hostSessionGeneration) return
    val first = changes.first()
    val many = changes.size > 1
    val summary = if (many) {
      tr(if (changes.any { it.has("previous") }) R.string.learn_changes else R.string.learn_many)
        .replace("{count}", changes.size.toString())
    } else {
      tr(if (first.has("previous")) R.string.learn_reading else R.string.learn_one)
        .replace("{word}", PressayLearning.short(first.getString("word")))
    }
    val detail = if (many || first.has("previous")) "\n" + changes.joinToString(" · ") {
      val word = PressayLearning.short(it.getString("word"))
      if (it.has("previous")) PressayLearning.short(it.getString("heardAs")) + " → " + word else word
    } else ""
    val key = "learn:" + first.getString("id")
    showNotice(NoticeKind.LEARNING, summary + detail, tr(if (many) R.string.learn_all else R.string.learn_undo), 5000L, key = key) {
      if (secureInput || owner != store.ownerId()) return@showNotice
      val undo = JSONObject().put("op", "undo").put("id", UUID.randomUUID().toString())
        .put("createdAt", PressayStore.nowIso()).put("targets", JSONArray(changes.map { it.getString("id") }))
      val current = store.learningEntries(owner)
      val ok = changes.all { PressayLearning.matches(current, it) } && store.appendLine(file, undo.toString())
      showNotice(NoticeKind.LEARNING, tr(if (ok) R.string.learn_done else R.string.learn_failed), null,
        if (ok) 2400L else 5000L, key = key)
    }
  }

  /**
   * Append the run's dictionary hits as one `use` line of the keyboard dictionary log (storage
   * `DICTIONARY_USED_LINE_SCHEMA`); the host app adds them to `frequencyUsed` / `lastUsedAt`. Called only once
   * [text] actually reached the host field or the clipboard. Independent of history retention: a run kept out of
   * history is still counted. Nothing is written without a hit, under secure input, or after an account change.
   */
  private fun recordDictionaryUsage(runId: String, text: String) {
    val owner = runOwnerId ?: return
    if (secureInput || owner != store.ownerId()) return
    val terms = PressayDictionaryUsage.terms(store.vocabularyWithLearned(owner))
    val line = dictionaryUsage.line(runId, text, terms, PressayStore.nowIso()) ?: return
    store.appendLine(store.keyboardDictionaryLogFile(owner), line)
  }

  private fun resetVoice(message: String?) {
    dropNotice(NoticeKind.QUOTA_BACKUP)
    val detached = voiceDetachedFromUi
    activationHandler.removeCallbacks(showHoldHint)
    activationPending = false
    holdHintShowing = false
    pendingCapture = null
    recording = false
    voiceConfirmed = false
    voiceLocked = false
    endingLockedTap = false
    voiceClient = null
    voiceTargetPackage = null
    voiceDetachedFromUi = false
    voiceRunMode = PressayRunMode.DICTATION
    writingContext = emptyMap()
    frozenSelection = null
    rewriteAnchor = null
    frozenScope = null
    translationLanguage = null
    translateChoosing = false
    rewriteChoosing = false
    voicePhase = PressayRunPhase.IDLE
    runId = null
    runPressedAt = null
    // This run ends here (deliverables, obsolescence, failure, cancellation all pass through here): The context from the initiation is not carried over to the next round.
    runContext = null
    liveText = ""
    partialText = ""
    stopRequested = false
    voiceWarning = null
    // After using the voice once (quietly returning to standby or indicating successful writing), no further prompts will be given for the first time.
    if (!secureInput && (message == null || message == tr(R.string.status_inserted))) markVoiceKeyHintSeen()
    publishModel()
    // Success goes without words, failures are marked in the top bar.
    if (!detached) setStatus(message, positive = message == tr(R.string.status_inserted)) else publishModel()
    ensureWarmVoiceClient()
  }

  // MARK: Enter the implementation

  override fun haptic() {
    if (destroyed) return
    PressayTypingFeedback.pulse(shouldVibrateForKeyPress(store, keyboardVisible)) {
      val vibrator = getSystemService(Vibrator::class.java) ?: return@pulse
      if (!vibrator.hasVibrator()) return@pulse
      if (Build.VERSION.SDK_INT >= 26) {
        vibrator.vibrate(VibrationEffect.createOneShot(12, 45))
      } else {
        @Suppress("DEPRECATION")
        vibrator.vibrate(12)
      }
    }
  }

  // MARK: RN Keyboard Surface: Native mode only for sending models and performing actions.

  private var surface: PressayKeyboardSurface? = null

  /** Read-only prompt at the top of the keyboard: Only one item can be selected at a time; actions are returned with the ID, and clicks after expiration will be discarded. */
  private enum class NoticeKind { LEARNING, QUOTA_BACKUP, QUOTA, LANDING, SECURE_DISCARD, FAILURE, TRUNCATED, VERSION_RECOMMENDED, VERSION_REQUIRED }
  private class Notice(val id: Int, val kind: NoticeKind, val text: String, val action: String?, val perform: () -> Unit, val tone: String)
  private val noticeScheduler = PressayNotificationScheduler<Notice>()
  private val notice: Notice? get() = noticeScheduler.current?.content
  private var noticeSerial = 0
  private var noticeOwner: String? = null
  private var noticeDismiss: Runnable? = null

  /** Has the voice prompt been viewed for the first time? */
  private var voiceKeyHintSeen = true

  private var coveredLearning: Int? = null

  override fun noticeVisibility(id: Int, visible: Boolean) {
    if (notice?.id != id || notice?.kind != NoticeKind.LEARNING) return
    coveredLearning = if (visible) null else id
    commitNotice()
  }

  private fun commitNotice() {
    noticeDismiss?.let(activationHandler::removeCallbacks)
    noticeDismiss = null
    if (noticeOwner != store.ownerId()) {
      noticeScheduler.clear(SystemClock.uptimeMillis())
      noticeOwner = store.ownerId()
    }
    val now = SystemClock.uptimeMillis()
    noticeScheduler.advance(now)
    val covered = coveredLearning != null && notice?.id == coveredLearning
    noticeScheduler.setVisible(!covered, now)
    if (!covered) noticeScheduler.current?.remainingMs?.let { remaining ->
      val dismiss = Runnable { commitNotice() }
      noticeDismiss = dismiss
      activationHandler.postDelayed(dismiss, remaining)
    }
    publishModel()
  }

  private fun clearNotices() {
    coveredLearning = null
    noticeDismiss?.let(activationHandler::removeCallbacks)
    noticeDismiss = null
    noticeScheduler.clear(SystemClock.uptimeMillis())
    noticeOwner = store.ownerId()
    publishModel()
  }

  private fun showNotice(
    kind: NoticeKind,
    text: String,
    action: String?,
    visibleMs: Long?,
    tone: String = if (kind == NoticeKind.FAILURE) {
      "error"
    } else if (kind == NoticeKind.SECURE_DISCARD || kind == NoticeKind.TRUNCATED) {
      "warning"
    } else {
      "info"
    },
    key: String = kind.name,
    perform: () -> Unit = {}
  ) {
    if (!keyboardVisible || destroyed) return
    if (noticeOwner != store.ownerId()) clearNotices()
    val now = SystemClock.uptimeMillis()
    noticeScheduler.advance(now)
    val serial = ++noticeSerial
    val id = if (kind == NoticeKind.LANDING) noticeScheduler.entry(key)?.content?.id ?: serial else serial
    val owner = store.ownerId()
    val generation = hostSessionGeneration
    val value = Notice(id, kind, text, action, {
      if (keyboardVisible && !destroyed && generation == hostSessionGeneration && owner == store.ownerId() && notice?.id == id) perform()
    }, tone)
    if (kind == NoticeKind.LANDING && noticeScheduler.update(key, value, now)) {
      commitNotice()
      return
    }
    val priority = when (kind) {
      NoticeKind.LEARNING -> 5
      NoticeKind.LANDING -> 0
      NoticeKind.FAILURE, NoticeKind.VERSION_REQUIRED -> 0
      NoticeKind.VERSION_RECOMMENDED -> 2
      NoticeKind.SECURE_DISCARD -> 1
      NoticeKind.TRUNCATED -> 2
      NoticeKind.QUOTA, NoticeKind.QUOTA_BACKUP -> 4
    }
    noticeScheduler.post(key, kind == NoticeKind.LANDING, priority, visibleMs, value, now)
    commitNotice()
  }

  private fun dropNotice(kind: NoticeKind) {
    noticeScheduler.removeWhere({ it.content.kind == kind }, SystemClock.uptimeMillis())
    commitNotice()
  }

  /** The notification only displays the true copy result; the full text is retained for historical viewing as specified. */
  private fun showLandingReceipt(landing: HistoryLanding) {
    if (secureInput || !keyboardVisible || landing.ownerId != store.ownerId()) return
    val generation = hostSessionGeneration
    showNotice(
      NoticeKind.LANDING,
      tr(if (landing.copied) R.string.delivery_copied else R.string.delivery_copy_failed),
      tr(R.string.action_copy_result),
      LANDING_RECEIPT_VISIBLE_MS,
      tone = if (landing.copied) "info" else "warning",
      key = "landing:${landing.runId}"
    ) { if (generation == hostSessionGeneration) copyLanding(landing) }
  }

  /** Do not increase, do not touch; the same host level is only displayed once to avoid repeated acknowledgments of stop/cancel/terminal race conditions. */
  private fun showSecureDiscardNoticeOnce(hadConfirmedRun: Boolean) {
    if (!secureDiscardGate.claim(hostSessionGeneration, keyboardVisible, secureInput, hadConfirmedRun)) return
    showNotice(NoticeKind.SECURE_DISCARD, tr(R.string.status_secure_voice_discarded), null, SECURE_DISCARD_NOTICE_VISIBLE_MS)
  }

  /** No further confirmation required; the action to explicitly open the host app is exhausted. */
  private fun showQuotaNotice(quota: PressayQuotaNotice) {
    val generation = quota.hostSessionGeneration
    val owner = store.ownerId()
    val exhausted = quota.level == "exhausted"
    val remaining = quota.remaining
    val message = if (remaining != null) {
      val key = if (remaining == 1) R.string.quota_notice_week_low_one else R.string.quota_notice_week_low
      tr(key, java.text.NumberFormat.getIntegerInstance().format(remaining)) + "\n" + tr(R.string.quota_notice_low_slow)
    } else {
      tr(if (exhausted) R.string.quota_notice_exhausted else R.string.quota_notice_low)
    }
    showNotice(
      NoticeKind.QUOTA,
      message,
      tr(R.string.quota_backup_upgrade),
      QUOTA_NOTICE_VISIBLE_MS,
      tone = if (exhausted) "warning" else "info"
    ) {
      if (keyboardVisible && generation == hostSessionGeneration && owner == store.ownerId()) openPurchases()
    }
  }

  private fun markVoiceKeyHintSeen() {
    if (voiceKeyHintSeen) return
    voiceKeyHintSeen = true
    writeKeyboardFile { it.put("voiceKeyHintSeen", true) }
  }

  private fun returnKey() = PressayReturnKey.from(currentInputEditorInfo?.imeOptions)

  /**
   * Capsule Presentation (voice keyboard six states): The state machine and text determination remain in the native version. Here, it's just about "what the visuals look like"; where the text is placed is determined by RN based on the state.
   * Standby class status shows microphone; maintain standby size when ready, no icon displayed; during recording, it becomes a large circle with waveform.
   * Success prompts without text, failure prompts at the top bar (same as Typeless), both similar to standby status; success is reported as "success", and the RN takes the full progress accordingly.
   */
  private fun voicePresentation(): JSONObject {
    val refining = editApplying || (recording && (stopRequested || voicePhase == PressayRunPhase.REFINING))
    val listening = recording && voiceConfirmed && !refining
    val sustained = listening && voicePhase == PressayRunPhase.SUSTAINED
    var state = "idle"
    var text = tr(R.string.capsule_idle)
    var showMic = false
    var spokenTranslationLanguage: String? = null
    when {
      refining -> {
        // The copy is written on capsules, which do not convey actions: The command is rewritten and the spoken instructions are organized in the same sentence.
        state = "refining"
        text = tr(R.string.status_refining)
      }

      sustained -> {
        // Termination discipline requires a second click to stop: specify the method of ending.
        state = "listening"
        // The pattern is only written in this line; the remaining duration reminder is replaced in the same line.
        text = voiceWarning ?: when (voiceRunMode) {
          PressayRunMode.DICTATION -> tr(R.string.recording_tap_to_finish)

          // With material the edit layout titles the prompt itself ("Speak to edit"): this line only says how to stop.
          PressayRunMode.COMMAND ->
            if (frozenSelection.isNullOrEmpty()) tr(R.string.capsule_command_mode_listening) else tr(R.string.recording_tap_to_finish)

          PressayRunMode.TRANSLATION -> {
            // The language name is not taken as native: a placeholder is left in the prompt. For RN, use the same native language name as for the selected language block.
            spokenTranslationLanguage = translationLanguage
            tr(R.string.capsule_translation_listening, "{language}")
          }
        }
      }

      listening -> {
        state = "connecting"
        text = tr(R.string.status_connecting)
      }

      translateChoosing || rewriteChoosing -> {
        // The option to not run: no waveform display, no indication of interruption ×; the blocks are drawn by RN (translation targets from the model's language list, or the rewrite ranges).
        state = "choosing"
        showMic = true
      }

      holdHintShowing -> {
        state = "hinting"
        text = tr(R.string.hint_add_translation_languages)
        showMic = true
      }

      recording -> {
        state = "arming"
        showMic = true
      }

      succeededShowing -> {
        state = "success"
        showMic = true
      }

      else -> showMic = true
    }
    return JSONObject()
      .put("state", state)
      .put("text", text)
      .put("contentTone", "onOverlay")
      .put("showMic", showMic)
      // Android does not have a standby mechanism: the microphone is always on (standby is only available on iOS).
      .put("micFilled", true)
      // Tap to confirm to become a large circle: The preparation phase also involves drawing a large circle and a stationary point.
      .put("waving", listening)
      .put("runActive", runActive() && !secureInput && activeVoicePaneId() != null)
      .apply { spokenTranslationLanguage?.let { put("translationLanguage", it) } }
      .apply { if (state == "choosing" && rewriteChoosing) put("picker", "rewrite") }
      .apply {
        // Edit layout: the command run previews the material it rewrites while it connects and listens.
        val material = frozenSelection
        if ((state == "listening" || state == "connecting") && voiceRunMode == PressayRunMode.COMMAND && !material.isNullOrEmpty()) {
          put("editPreview", PressayRewriteRangePolicy.preview(material))
        }
      }
  }

  private val tutorialPreferences by lazy {
    getSharedPreferences("keyboard-tutorial", android.content.Context.MODE_PRIVATE)
  }

  override fun markSwitchTutorialSeen() {
    tutorialPreferences.edit().putBoolean("seen", true).apply()
    publishModel()
  }

  private fun showSwitchTutorial(): Boolean =
    !secureInput && !runActive() && renderedCoach == null && enabledKeyboardIds.size >= 2 &&
      !tutorialPreferences.getBoolean("seen", false)

  /** Unique line format for RN (src/keyboard/model.ts `KeyboardModel`); fields with the same name but different meanings are at both ends. */
  private fun buildModel(): JSONObject {
    val typing = selectedTypingKeyboard()
    val layout = if (typing?.optString("layout")?.startsWith("pinyin") == true) LAYOUT_PINYIN else LAYOUT_QWERTY
    val keyboards = JSONArray()
    enabledKeyboardIds.forEach { id ->
      val voice = PressayKeyboardRoster.isVoicePane(id)
      keyboards.put(
        JSONObject()
          .put("id", id)
          .put("kind", if (voice) "voice" else "ime")
          .put("glyph", if (voice) "" else typingGlyph(typingKeyboards.firstOrNull { it.optString("id") == id }))
      )
    }
    val current = notice
    val inputClass = (currentInputEditorInfo?.inputType ?: 0) and InputType.TYPE_MASK_CLASS
    return JSONObject()
      .put("platform", "android")
      .put("height", keyboardHeightDp())
      .put("appearance", if (darkChrome) "dark" else "light")
      .put("locale", store.displayLocale())
      .put("hostGeneration", hostSessionGeneration)
      .put("keyboards", keyboards)
      .put("selectedId", activeKeyboardId())
      .put("face", if (activeVoicePaneId() != null) "voice" else "typing")
      .put(
        "typing",
        JSONObject()
          .put("id", typing?.optString("id") ?: FALLBACK_TYPING_ID)
          .put("layout", layout)
          .put("schema", if (layout == LAYOUT_PINYIN) IME_SCHEMA else JSONObject.NULL)
      )
      .put("secureInput", secureInput)
      // For Android, use the system switch button; do not include the Earth button on the keyboard.
      .put("needsGlobe", false)
      .put("returnKey", returnKey().label)
      .put("autoShift", autoShift(layout))
      .put("numericField", inputClass == InputType.TYPE_CLASS_NUMBER || inputClass == InputType.TYPE_CLASS_PHONE)
      .put("coach", renderedCoach ?: JSONObject.NULL)
      .put("switchTutorial", showSwitchTutorial())
      .put("voiceHintPending", !secureInput && !voiceKeyHintSeen)
      .put("voice", voicePresentation())
      .put("voiceEdit", dictationUndo.edit ?: JSONObject.NULL)
      // Language code for common translation targets of account: Unreadable, not logged, or empty when security input is used; the language name is taken from RN.
      .put("translationLanguages", JSONArray(translationLanguages()))
      .put(
        "notice",
        current?.let {
          JSONObject()
            .put("id", it.id)
            .put("text", it.text)
            .put("action", it.action ?: JSONObject.NULL)
            .put("dismissLabel", if (it.kind == NoticeKind.VERSION_RECOMMENDED) tr(R.string.version_remind_later) else JSONObject.NULL)
            .put("tone", it.tone)
            .put("icon", if (it.tone == "info") "none" else "alert")
        }
          ?: JSONObject.NULL
      )
  }

  private fun publishModel() {
    surface?.publish(buildModel().toString())
  }

  override fun surfaceReady() {
    surface?.markReady()
  }

  /** Top screen; when there is a string group in the host, `commitText` replaces it entirely. */
  override fun insertText(text: String) {
    dropDictationUndo()
    commitToTarget(text)
  }

  /**
   * Group string inline written into the host (candidates, same as Typeless): Non-empty means composing text.
   * Empty strings are written with an empty character at the beginning and then terminated, without leaving any encoded half. When to write it is determined by RN; just follow the rules here.
   */
  override fun setComposition(text: String) {
    dropDictationUndo()
    val connection = currentInputConnection ?: return
    if (text.isEmpty()) {
      connection.setComposingText("", 1)
      connection.finishComposingText()
    } else {
      connection.setComposingText(text, 1)
    }
  }

  override fun deleteBackward() {
    dropDictationUndo()
    deleteAtTarget()
  }

  /** Any key typed on Pressay ends undo / redo of the latest dictation (as in Typeless). */
  private fun dropDictationUndo() {
    if (dictationUndo.clear()) publishModel()
  }

  /**
   * Undo key: take back the latest voice write (a dictation or translation insert, or a command result put back to
   * its material), only while the written text still sits right before the cursor with nothing selected. Otherwise
   * the host changed: drop the key and leave the host alone. The observation window of that run ends unsettled,
   * since its text is gone.
   */
  override fun undoDictation() {
    if (runActive() || editApplying) return
    val connection = currentInputConnection
    val before = connection?.getTextBeforeCursor(dictationUndo.undoWindow(), 0)
    val selected = connection?.getSelectedText(0)
    val step = connection?.let { dictationUndo.undo(before, selected) }
    // Lengths only: the text itself never reaches the log.
    PressayDevLog.w(COMMAND_TAG) {
      "undo: matched=${step != null} before=${before?.length ?: -1} selected=${selected?.length ?: -1} " +
        "delete=${step?.delete ?: -1} write=${step?.write?.length ?: -1}"
    }
    if (step != null && connection != null && applyUndoStep(connection, step)) {
      endDictionaryObservation()
    } else {
      dictationUndo.clear()
    }
    publishModel()
  }

  /** Redo key: write the undone text again at the cursor, only while the text before it is what undo left. */
  override fun redoDictation() {
    if (runActive() || editApplying) return
    val connection = currentInputConnection
    val step = connection?.let {
      dictationUndo.redo(it.getTextBeforeCursor(dictationUndo.redoWindow(), 0), it.getSelectedText(0))
    }
    PressayDevLog.w(COMMAND_TAG) { "redo: matched=${step != null} delete=${step?.delete ?: -1}" }
    if (step == null || connection == null || !applyUndoStep(connection, step)) dictationUndo.clear()
    publishModel()
  }

  /** One batch so the host sees a single edit: delete right before the cursor, then write at it. */
  private fun applyUndoStep(connection: android.view.inputmethod.InputConnection, step: PressayUndoStep): Boolean {
    connection.beginBatchEdit()
    val applied = (step.delete == 0 || connection.deleteSurroundingText(step.delete, 0)) &&
      (step.write.isEmpty() || connection.commitText(step.write, 1))
    connection.endBatchEdit()
    return applied
  }

  /** Return in non-grouped mode: First settle the observation window, then execute according to the subject's meaning. */
  override fun performReturn() {
    dropDictationUndo()
    // Take the final snapshot before the host processes Enter; cannot read without confirmation with the old snapshot.
    val snapshot = if (observation != null && observationOwnerId == store.ownerId() &&
      store.hasDataSendingConsent(observationOwnerId)
    ) {
      readFieldSnapshot()
    } else {
      null
    }
    if (snapshot != null) observation?.observe(snapshot, SystemClock.uptimeMillis())
    endDictionaryObservation(confirmed = snapshot != null)
    currentInputConnection?.let { returnKey().perform(it) }
  }

  /** When there are no typing surfaces in the list, click on "Add Entry": Open the keyboard page of the host app. */
  override fun openKeyboardSettings() = openSettingsPage("pressay://keyboards")
  override fun openTranslationSettings() = openSettingsPage("pressay://translation")

  private fun openSettingsPage(uri: String) {
    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(uri))
      .setPackage(packageName)
      .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      startActivity(intent)
    } catch (_: Throwable) {
      openMainApp()
    }
  }

  /**
   * Capsule Press (gestures Single Semantics): The timestamp is the `MotionEvent.eventTime` inherent to the touch event.
   * The same startup monotonic clock as `T_press`; the "run" button only has one meaning: stop.
   * The candidate constant for the capsule is oral, without reading the electoral district; hold down to cross the threshold to enter the translation target selection.
   */
  override fun voicePressIn(timestampMs: Long) {
    if (voiceClient?.retryReady == true) abortActiveRun()
    // The candidates for the "Help me write" button are still selected: the second finger touches the capsule without changing the T_press.
    if (commandCandidate()) return
    pressStartedAt = touchClock(timestampMs)
    if (recording && voiceLocked) {
      endingLockedTap = true
      return
    }
    if (!recording && !activationPending) beginCandidate(PressayRunMode.DICTATION)
  }

  override fun voicePressOut(timestampMs: Long, cancelled: Boolean) {
    // The candidate for the "Help me write" button only recognizes its own activation.
    if (commandCandidate()) return
    if (cancelled) {
      activationHandler.removeCallbacks(showHoldHint)
      activationPending = false
      cancelPreparedRecording()
      return
    }
    if (endingLockedTap) {
      endingLockedTap = false
      voiceLocked = false
      finishRecording(touchClock(timestampMs))
      return
    }
    if (activationPending) {
      confirmCandidate()
    } else if (recording && !voiceConfirmed && (holdHintShowing || translateChoosing)) {
      // Released after the hold threshold (prompt state, or outside a language of the translation target picker):
      // the candidate is dropped to standby. It never recorded, connected, billed or wrote history.
      cancelPreparedRecording()
    }
  }

  /**
   * Translate the translation target that involves releasing in a certain language: The language must be one of the commonly used translation targets of the current account.
   * The candidate is confirmed locally as the run. `T_confirm` represents the release moment; the confirmed run still requires another click to stop. If the verification fails, it will be canceled.
   */
  override fun voiceTranslate(timestampMs: Long, language: String) {
    if (!translateChoosing || !recording || voiceConfirmed) return
    translateChoosing = false
    if (!PressayTranslationTargets.accepts(language, translationLanguages())) {
      cancelPreparedRecording()
      return
    }
    voiceRunMode = PressayRunMode.TRANSLATION
    translationLanguage = language
    voiceLocked = true
    confirmRecording()
    // Confirmation means the account was last selected and synchronized to the cloud: one request, no retry in case of failure, does not affect the run, and the IME does not write the account file.
    translationChoice.remember(runOwnerId, language)
  }

  /**
   * "Help me write" key pressed: The semantic action is the same as the capsule. The mode freezes to the command. The selection is read once at the moment of pressing the key as material.
   * The "run" phase does nothing during execution—stopping still results in a point capsule.
   */
  override fun commandPressIn(timestampMs: Long) {
    if (voiceClient?.retryReady == true) abortActiveRun()
    if (recording || editApplying || activationPending) return
    pressStartedAt = touchClock(timestampMs)
    beginCandidate(PressayRunMode.COMMAND)
  }

  override fun commandPressOut(timestampMs: Long, cancelled: Boolean) {
    if (!commandCandidate()) return
    when {
      cancelled -> cancelPreparedRecording()

      activationPending -> confirmCandidate()

      // Released after the hold threshold outside a range (cancel zone): drop the candidate, which never recorded.
      holdHintShowing || rewriteChoosing -> cancelPreparedRecording()
    }
  }

  /**
   * The rewrite range picker is released on a range: that range of the field replaces the selection read at
   * `T_press` as the frozen material, and the candidate is confirmed as the command run (`T_confirm` = release).
   * A blank range has nothing to rewrite: say so and cancel, like a hold released in the cancel zone.
   */
  override fun commandRange(timestampMs: Long, scope: String) {
    if (!commandCandidate() || !rewriteChoosing) return
    rewriteChoosing = false
    val rewriteScope = PressayRewriteScope.of(scope)
    val read = rewriteScope?.let { readRewriteRange(currentInputConnection, it) }
    val anchor = read?.getOrNull()
    val range = anchor?.range
    PressayDevLog.w(COMMAND_TAG) { "range: scope=$scope length=${range?.text?.length ?: -1}" }
    if (range == null) {
      cancelPreparedRecording()
      showFailureNotice(tr(if (anchor == null) R.string.rewrite_range_unreadable else R.string.rewrite_range_empty), opensApp = false)
      return
    }
    writingContext = emptyMap()
    rewriteAnchor = anchor
    commandCursor = hostSelectionStart
    frozenSelection = range.text
    frozenScope = rewriteScope
    voiceLocked = true
    confirmRecording()
  }

  /**
   * One rewrite range of the host field around the current cursor ([PressayRewriteRangePolicy]). A null range is a
   * blank range; a failure is an unreadable field (no connection, secure input, host error) and must not be written.
   */
  private fun readRewriteRange(
    connection: android.view.inputmethod.InputConnection?,
    scope: PressayRewriteScope
  ): Result<RewriteAnchor> = currentSelection(connection).mapCatching { selected ->
    val limit = PressayRewriteRangePolicy.CONTEXT_LIMIT
    val before = connection!!.getTextBeforeCursor(limit, 0)?.toString() ?: error("before unreadable")
    val after = connection.getTextAfterCursor(limit, 0)?.toString() ?: error("after unreadable")
    PressayRewriteRangePolicy.snapshot(scope, hostSelectionStart, hostSelectionEnd, before, selected.orEmpty(), after)
  }

  /** Unconfirmed candidates initiated by the "Help Me Write" key; the candidate mode of the capsule is always oral. */
  private fun commandCandidate(): Boolean = recording && !voiceConfirmed && voiceRunMode == PressayRunMode.COMMAND

  /** Press to become a local candidate (nothing is recorded until it is confirmed); holding past the threshold opens a picker. */
  private fun beginCandidate(mode: PressayRunMode) {
    // A new run replaces the latest dictation: what was undoable before it no longer is.
    dropDictationUndo()
    prepareRecording(mode)
    if (recording) {
      activationPending = true
      activationHandler.postAtTime(showHoldHint, pressStartedAt + HOLD_HINT_MS)
    }
  }

  /**
   * Tap = Hint threshold before releasing cleanly: The same candidate is confirmed as a run locally, and T_confirm takes the release moment as the reference time.
   * The capture starts at this confirmation; continue speaking, switch hosts if desired, or turn off the screen. Press again to stop.
   */
  private fun confirmCandidate() {
    activationHandler.removeCallbacks(showHoldHint)
    activationPending = false
    if (recording) {
      voiceLocked = true
      confirmRecording()
    }
  }

  /** The touch timestamp is from the same source as `SystemClock.uptimeMillis`. It must not occur within the last 5 seconds (due to incorrect conversion). Otherwise, `T_press` will be lost. */
  private fun touchClock(timestampMs: Long): Long {
    val now = SystemClock.uptimeMillis()
    return if (timestampMs in (now - TOUCH_CLOCK_TOLERANCE_MS)..now) timestampMs else now
  }

  /** Top bar ×: Explicit termination. */
  override fun abortRun() {
    abortActiveRun()
  }

  override fun noticeAction(id: Int) {
    commitNotice()
    val current = notice ?: return
    if (current.id == id) current.perform()
  }

  override fun dismissVersionNotice(id: Int) {
    val visible = notice ?: return
    if (visible.id != id || visible.kind != NoticeKind.VERSION_RECOMMENDED) return
    PressayVersionPolicy.dismiss(this)
    dropNotice(NoticeKind.VERSION_RECOMMENDED)
  }

  override fun log(message: String) {
    PressayDevLog.w(SURFACE_TAG) { message }
  }

  private val darkChrome: Boolean
    get() = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  override fun onStartInputView(attribute: EditorInfo?, restarting: Boolean) {
    super.onStartInputView(attribute, restarting)
    PressayDevLog.w(COMMAND_TAG) { "start input: restarting=$restarting host=${attribute?.packageName} recording=$recording editing=$editApplying" }
    // Android can reuse the same IME for a new host/new field without calling onFinishInputView.
    // First, remove the old host receipt, then establish a new generation. The old asynchronous callback will silently fail due to asynchronous generation.
    // A transition to a secure editor discards the preceding field's observation without learning.
    // restartInput can refresh the same visible editor after a text update.
    val refresh = restarting && keyboardVisible && !secureInput && !isSecureInput(attribute) &&
      attribute != null && attribute.packageName == voiceTargetPackage && runActive()
    if (runActive() && (purchaseRun == null || runId != purchaseRun) && !refresh) abortActiveRun()
    val continuing = selectedKeyboardId.takeIf { restarting && keyboardVisible && !secureInput }
    secureInput = isSecureInput(attribute)
    endDictionaryObservation()
    if (!refresh) clearNotices()
    // A new host session (another field or app, or the keyboard shown again): the latest dictation is not undoable here.
    dictationUndo.clear()
    hostSelectionStart = attribute?.initialSelStart?.takeIf { it >= 0 }?.let { minOf(it, attribute.initialSelEnd) } ?: -1
    hostSelectionEnd = attribute?.initialSelEnd?.takeIf { it >= 0 }?.let { maxOf(it, attribute.initialSelStart) } ?: -1
    if (!refresh) hostSessionGeneration += 1
    keyboardVisible = true
    val currentPackage = attribute?.packageName ?: ""
    hostIsSelf = currentPackage == packageName
    val secureTransitionOutcome = PressaySecureTransitionPolicy.outcome(
      recording = recording,
      confirmed = voiceConfirmed,
      detachedFromUi = voiceDetachedFromUi
    )
    // Account changes discard the account-level state in memory; writing lastSeenAt in keyboard.json should be done only once here.
    rebindRunOwner()
    if (secureInput) {
      // Secure input context: no reading of election districts, no display of historical receipts, **no requests sent**, no screen display.
      // The ongoing run is directly terminated locally, and both ends must be identical at this boundary.
      activationHandler.removeCallbacks(showHoldHint)
      activationPending = false
      holdHintShowing = false
      // The idle clients have no tasks to perform: they only pause their preprocessing steps and keep the valid tickets around. When they return to normal operation, these tickets can be reused.
      if (recording && pendingCapture == null) {
        voiceClient?.abortForSecureInput()
        voiceClient = null
      } else {
        voiceClient?.pauseWarm()
      }
      pendingCapture = null
      recording = false
      voiceConfirmed = false
      voiceLocked = false
      endingLockedTap = false
      voiceDetachedFromUi = false
      voiceTargetPackage = null
      voiceRunMode = PressayRunMode.DICTATION
      writingContext = emptyMap()
      frozenSelection = null
      rewriteAnchor = null
      frozenScope = null
      translationLanguage = null
      translateChoosing = false
      rewriteChoosing = false
      voicePhase = PressayRunPhase.IDLE
      activeRewrite?.cancel()
      activeRewrite = null
      editApplying = false
      liveText = ""
      partialText = ""
      runId = null
      runPressedAt = null
      runMetadata.clear()
      runContext = null
      // Secure input automatically switches to the most recently used typing surface; if there is no typing surface, the default English typing surface is used.
      publishModel()
      showSecureDiscardNoticeOnce(secureTransitionOutcome == PressaySecureTransitionOutcome.DISCARDED)
      return
    }
    reflectVersionPolicy()
    markKeyboardSeen()
    // The run that was paused during the collection period is reattached when the keyboard reappears: the paused state is listened to, and the current input field is written at the end state.
    if (recording && voiceConfirmed && voiceDetachedFromUi && runId != purchaseRun) voiceDetachedFromUi = false
    if (recording && voiceTargetPackage != null && voiceTargetPackage != currentPackage) {
      if (voiceLocked) {
        // Decoupling of run from the host: Switch the host to end the recording, and the model released below allows the capsule to continue listening in place.
      } else {
        // Unconfirmed candidates (including those in the long-press state) do not have any meaningful “run” behavior. Switching to the target state essentially means canceling the current operation; the client must be completely released before proceeding.
        cancelPreparedRecording()
      }
    }
    // Read the files written in the host app whenever they appear, and compress your own historical logs (the writer only compresses their own files, and only does this here).
    reloadKeyboardRoster(continuing)
    compactKeyboardHistory()
    ensureWarmVoiceClient()
    // The new generation is sent along with the initial case determined by the current host; the host discards the old group characters.
    publishModel()
    renderedCoach = null
    refreshOnboardingCoach(force = true)
    // The hidden period falls into the history of the text: The next non-security key surface will receive a "read" receipt.
    pendingLanding?.let { landing ->
      pendingLanding = null
      showLandingReceipt(landing)
    }
  }

  override fun onFinishInputView(finishingInput: Boolean) {
    PressayDevLog.w(COMMAND_TAG) { "finish input: finishing=$finishingInput recording=$recording editing=$editApplying" }
    endDictionaryObservation()
    keyboardVisible = false
    clearNotices()
    if (runActive() && purchaseRun != null && runId == purchaseRun) {
      voiceDetachedFromUi = true
    } else if (runActive()) {
      abortActiveRun()
    } else if (recording || pendingCapture != null) {
      cancelPreparedRecording()
    } else voiceClient?.pauseWarm()
    super.onFinishInputView(finishingInput)
  }

  override fun onDestroy() {
    PressayVersionPolicy.remove(versionPolicyListener)
    PressayVersionPolicy.removeInvalidations(sessionInvalidated)
    PressayOnboardingCoach.detach()
    activationHandler.removeCallbacks(observationPoll)
    // The surface runtime is destroyed along with the input method engine session.
    surface?.destroy()
    surface = null
    observation = null
    clearNotices()
    unregisterScreenOffReceiver()
    destroyed = true
    if (runActive() && (purchaseRun == null || runId != purchaseRun)) {
      abortActiveRun()
    } else if (!voiceConfirmed && !voiceDetachedFromUi) {
      voiceClient?.cancel()
      runContext = null
    }
    super.onDestroy()
  }

  private fun tr(id: Int, vararg args: Any): String = nativeStrings.get(id, *args)

  /**
   * Secure Input Context: Password-based input variants, or the host sets `IME_FLAG_NO_PERSONALIZED_LEARNING`;
   * The state is unknown when the input view properties are not received, and unknown values are processed securely.
   */
  private fun isSecureInput(attribute: EditorInfo?): Boolean {
    if (attribute == null) return true
    if (attribute.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0) return true
    val inputType = attribute.inputType
    val inputClass = inputType and InputType.TYPE_MASK_CLASS
    val variation = inputType and InputType.TYPE_MASK_VARIATION
    return when (inputClass) {
      InputType.TYPE_CLASS_TEXT ->
        variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
          variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
          variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD

      InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD

      else -> false
    }
  }

  companion object {
    /** Long-press prompt threshold (gestures as the unique product threshold). */
    private const val HOLD_HINT_MS = 400L

    /** The overall keyboard height is aligned with mainstream Android keyboards: 320dp for vertical orientation and 300dp for horizontal orientation; all other geometric dimensions are on the RN surface. */
    private const val KEYBOARD_HEIGHT_PORTRAIT_DP = 320
    private const val KEYBOARD_HEIGHT_LANDSCAPE_DP = 300

    /** Waiting before opening the observation window: waiting for the host to write to the InputConnection. */
    private const val OBSERVATION_OPEN_DELAY_MS = 200L
    private const val OBSERVATION_TAG = "PressayObservation"
    private const val SUCCESS_NOTICE_MS = 1_200L
    private const val FAILURE_NOTICE_MS = 5_000L

    /** Read-only file: Historical drop-off receipts and quota receipts are shared for 5 seconds. */
    private const val LANDING_RECEIPT_VISIBLE_MS = 5_000L
    private const val QUOTA_NOTICE_VISIBLE_MS = 5_000L
    private const val SECURE_DISCARD_NOTICE_VISIBLE_MS = 5_000L

    /** Large initial letter input field variants: email, website, and password types. */
    private val LOWERCASE_VARIATIONS = setOf(
      InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
      InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS,
      InputType.TYPE_TEXT_VARIATION_URI,
      InputType.TYPE_TEXT_VARIATION_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
    )

    /** The typing keyboard ID is already implemented in the directory; only the ID outside the directory is omitted in that line. */
    private val KNOWN_TYPING_IDS = setOf(
      "ime:en-US:qwerty",
      "ime:zh-CN:pinyin-qwerty",
      "ime:nl-NL:qwerty",
      "ime:es-ES:qwerty",
      "ime:es-MX:qwerty",
      "ime:id-ID:qwerty",
      "ime:pt-PT:qwerty",
      "ime:pt-BR:qwerty",
      "ime:fr-FR:azerty",
      "ime:fr-CA:qwerty",
      "ime:ru-RU:jcuken",
      "ime:de-DE:qwertz",
      "ime:hr:qwerty",
      "ime:hu:qwerty",
      "ime:et:qwerty",
      "ime:fi:qwerty",
      "ime:it:qwerty",
      "ime:lv-LV:qwerty",
      "ime:lt-LT:qwerty",
      "ime:ms-MY:qwerty",
      "ime:nb-NO:qwerty",
      "ime:pl-PL:qwerty",
      "ime:bg:standard",
      "ime:ca:qwerty",
      "ime:da:qwerty",
      "ime:ro-RO:qwerty",
      "ime:sk-SK:qwerty",
      "ime:sl-SI:qwerty",
      "ime:sr-RS:qwerty",
      "ime:sv-SE:qwerty",
      "ime:sw-KE:qwerty",
      "ime:tr-TR:qwerty",
      "ime:uk-UA:jcuken"
    )

    /** Schema with full key binding, same value as iOS `KeyboardEntry.engineSchema`. */
    private const val IME_SCHEMA = "zh_hans_pinyin"

    /** Same name as the layout value in src/keyboard/model.ts. */
    private const val LAYOUT_QWERTY = "qwerty"
    private const val LAYOUT_PINYIN = "pinyin-qwerty"

    /** Built-in English fallback text: Not in the directory, not in the list. */
    private const val FALLBACK_TYPING_ID = "ime:en-US:qwerty"
    private const val SURFACE_TAG = "PressayKeyboardSurface"

    /** Frozen, rewritten, and written-back decisions of the command mode; only length and boolean values are recorded, not the actual text. */
    private const val COMMAND_TAG = "PressayCommand"
    private const val TOUCH_CLOCK_TOLERANCE_MS = 5_000L
  }
}

/** The bridge may deliver a key or candidate tap after the keyboard has closed or the setting changed. */
internal fun shouldVibrateForKeyPress(store: PressayStore, keyboardVisible: Boolean): Boolean =
  keyboardVisible && store.device().optBoolean("keyboardHaptics", true)

/**
 * A batch groups edits but cannot roll them back. Select only the frozen material (excluding surrounding blank
 * lines), verify that the editor selected it, and replace it in one call. Never delete before committing.
 */
internal fun replaceRewriteRange(
  connection: android.view.inputmethod.InputConnection,
  range: PressayRewriteRange,
  cursorStart: Int,
  cursorEnd: Int,
  result: String,
  selectionMatches: () -> Boolean
): Boolean {
  if (cursorStart < 0 || cursorEnd != cursorStart) return false
  val start = cursorStart - range.before + range.lead.length
  val end = cursorEnd + range.after - range.gap.length
  if (start < 0 || end <= start || end - start != range.text.length) return false
  if (!runCatching { connection.beginBatchEdit() }.getOrDefault(false)) return false
  try {
    return runCatching {
      connection.setSelection(start, end) && selectionMatches() && connection.commitText(result, 1)
    }.getOrDefault(false)
  } finally {
    // The editor can disappear while processing the selection or commit.
    runCatching { connection.endBatchEdit() }
  }
}
