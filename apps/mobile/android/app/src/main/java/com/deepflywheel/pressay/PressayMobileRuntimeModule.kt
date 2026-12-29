package com.deepflywheel.pressay

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.content.ContentValues
import android.provider.MediaStore
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.view.inputmethod.InputMethodManager
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.QueryPurchasesParams
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.packagerconnection.PackagerConnectionSettings
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import org.json.JSONObject

class PressayMobileRuntimeModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val store = PressayStore.forContext(context)
  private val nativeStrings = PressayNativeStrings(context)
  private val capturing = AtomicBoolean(false)
  private val interruptionReported = AtomicBoolean(false)
  private val emittedCaptureBytes = AtomicLong(0L)
  private val main = Handler(Looper.getMainLooper())
  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val recordingCandidateLock = Any()
  private val recordingCandidate = java.io.ByteArrayOutputStream()
  private var captureConfirmed = false
  private var audioRecord: AudioRecord? = null
  private var audioThread: Thread? = null
  private var audioFocusListener: AudioManager.OnAudioFocusChangeListener? = null
  private var audioFocusRequest: AudioFocusRequest? = null
  private var recordingCallback: AudioManager.AudioRecordingCallback? = null
  private var quotaNoticeEmitter: ((org.json.JSONObject) -> Boolean)? = null

  /** System authorization page for website login; only one in-progress process is active at the same time. */
  private val browserSignIn = PressayBrowserSignIn(context)

  @Volatile private var audioStoppedAtNanos = 0L
  private val captureHardStop = Runnable {
    if (capturing.get()) stopAudioFromNotification()
  }

  init {
    // The writer cleans the residual temporary files in their files when starting up; only touches `.<name>.tmp`.
    // Similar to account file reading and writing, it is a low-level IO operation. Executed in a background thread to avoid slowing down the React module assembly process.
    thread(name = "pressay-temp-sweep", isDaemon = true) {
      try {
        store.sweepMainAppTemporaries()
      } catch (_: Throwable) {}
    }
  }

  private val policyListener: (String) -> Unit = { json ->
    if (context.hasActiveReactInstance()) {
      context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("PressayClientPolicyChanged", json)
    }
  }

  override fun initialize() {
    super.initialize()
    PressayVersionPolicy.observe(policyListener)
  }

  @ReactMethod
  fun checkClientPolicy(reason: String, promise: Promise) {
    PressayVersionPolicy.check(context, reason) { policy -> promise.resolve(policy?.toString()) }
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun readClientPolicy(): String = PressayVersionPolicy.cached(context)

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun dismissClientPolicy(): String {
    PressayVersionPolicy.dismiss(context)
    return PressayVersionPolicy.cached(context)
  }

  override fun getName() = "PressayMobileRuntime"

  override fun getConstants(): Map<String, Any> = mapOf(
    "clientKind" to PressayVersionPolicy.kind,
    "clientVersion" to PressayVersionPolicy.version,
    "versionName" to BuildConfig.VERSION_NAME,
    "versionCode" to BuildConfig.VERSION_CODE.toString(),
    "clientPolicyCache" to PressayVersionPolicy.cached(context),
    "bundledDevelopment" to (BuildConfig.BUILD_TYPE == "developmentPlay")
  )

  private val playCancellation = PressayPlayCancellation(store)

  @ReactMethod
  fun readPlayCancellation(token: String, promise: Promise) {
    runCatching { playCancellation.read(token) }
      .onSuccess { promise.resolve(it) }
      .onFailure { promise.reject("play_cancellation", "Cannot read pending cancellation") }
  }

  @ReactMethod
  fun rememberPlayCancellation(token: String, id: String, promise: Promise) {
    runCatching { playCancellation.remember(token, id) }
      .onSuccess { promise.resolve(null) }
      .onFailure { promise.reject("play_cancellation", "Cannot record pending cancellation") }
  }

  // Do not yield the JS queue between clearing the marker and invoking the SDK.
  @ReactMethod(isBlockingSynchronousMethod = true)
  fun clearPlayCancellation(token: String, id: String): Boolean = runCatching { playCancellation.clear(token, id) }.getOrDefault(false)

  @ReactMethod
  fun getPurchaseInstallation(promise: Promise) {
    val installer = runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
      } else {
        @Suppress("DEPRECATION")
        context.packageManager.getInstallerPackageName(context.packageName)
      }
    }.getOrNull()
    promise.resolve(
      Arguments.createMap().apply {
        putString("platform", "android")
        putString("channel", BuildConfig.DISTRIBUTION_CHANNEL)
        putString("installer", installer)
        putBoolean("development", BuildConfig.DEBUG || BuildConfig.BUILD_TYPE == "developmentPlay")
      }
    )
  }

  // MARK: Local Storage
  //
  // The host app includes auth.json, device.json, accounts/<id>/{account,dictionary,vocabulary}.json, and
  // The sole author of history.app.jsonl; keyboard.json of IME and history.keyboard.jsonl are never touched here.
  // Native layer only moves bytes: readStore returns the original data, without verification, renaming, or deletion; container determination and merging are performed in JS (readLocalContainer).
  // Isolation is initiated by JS through quarantineFile for files owned by the host app itself. The written JSON string has been verified according to the contract by JS.

  /** 7 items or null. When `ownerId` is null, only `userId` is taken from auth.json (parse failed if not logged in). */
  @ReactMethod
  fun readStore(ownerId: String?, promise: Promise) {
    try {
      val owner = ownerId?.ifBlank { null } ?: store.storedOwnerId()
      val confirmedDeletion = owner != null && store.hasPendingDeletion(owner)
      val result = Arguments.createMap().apply {
        putString("device", store.readJsonText(store.deviceFile))
        putString("auth", if (store.statePending(store.authFile)) null else store.readJsonText(store.authFile))
        putString("keyboard", store.readJsonText(store.keyboardFile))
        if (confirmedDeletion) putBoolean("confirmedDeletion", true)
        if (owner != null && !confirmedDeletion) {
          putString("account", if (store.statePending(store.accountFile(owner))) null else store.readJsonText(store.accountFile(owner)))
          putString("dictionary", store.readJsonText(store.dictionaryFile(owner)))
          try {
            putString("historyApp", PressayAccountDatabase.access(reactApplicationContext, store.accountDirectory(owner)) { it.history() })
          } catch (_: Exception) {
            putNull("historyApp")
            putBoolean("historyReadFailed", true)
          }
          putNull("historyKeyboard")
          putString("dictionaryKeyboard", store.readLog(store.keyboardDictionaryLogFile(owner)))
        } else {
          putNull("account")
          putNull("dictionary")
          putNull("historyApp")
          putNull("historyKeyboard")
          putNull("dictionaryKeyboard")
        }
      }
      promise.resolve(result)
    } catch (error: Throwable) {
      promise.reject("state_read_failed", nativeStrings.get(R.string.error_state_read), error)
    }
  }

  @ReactMethod
  fun writeDevice(json: String, promise: Promise) {
    if (store.writeAtomic(store.deviceFile, json)) {
      promise.resolve(null)
    } else {
      promise.reject("state_write_failed", "state_write_failed")
    }
  }

  /** null means deleting the session file (logout, session expiration, inability to read credentials file, number deletion). */
  @ReactMethod
  fun writeAuth(json: String?, promise: Promise) {
    synchronized(PressayStore.AUTH_LOCK) {
      val before = PressayAuthSnapshot.of(store.readObject(store.authFile))
      val after = PressayAuthSnapshot.of(json?.takeIf { it.isNotBlank() }?.let { JSONObject(it) })
      if (before != after) stopAccountTasks(context)
      val written = store.writeState(store.authFile, json?.takeIf { it.isNotBlank() })
      if (before != after || !written) PressayVersionPolicy.notifySessionChanged()
      if (!written) {
        promise.reject("state_write_failed", "state_write_failed")
        return
      }
    }
    PressayQuotaNoticeAckBroker.requestEmit(context)
    promise.resolve(null)
  }

  @ReactMethod
  fun writeAccount(ownerId: String, json: String, promise: Promise) {
    if (!store.writeState(store.accountFile(ownerId), json)) {
      if (store.storedOwnerId() == ownerId) stopAccountTasks(context)
      promise.reject("state_write_failed", "state_write_failed")
      return
    }
    if (JSONObject(json).optJSONObject("preferences")?.optString("historyRetention") == "none") PressayFileUpload(context).cancelAll()
    PressayRecordingStore.forContext(context).applyRetention(ownerId)
    promise.resolve(null)
  }

  @ReactMethod
  fun writeDictionary(ownerId: String, fileJson: String, vocabularyJson: String, promise: Promise) {
    // Derive vocabulary first, authoritative dictionary last; no successful receipt will be issued if any step fails.
    val written = store.writeAtomic(store.vocabularyFile(ownerId), vocabularyJson) &&
      store.writeAtomic(store.dictionaryFile(ownerId), fileJson)
    if (written) {
      promise.resolve(null)
    } else {
      promise.reject("state_write_failed", "state_write_failed")
    }
  }

  /** Append to history.app.jsonl; one line per JS file. */
  @ReactMethod
  fun appendHistory(ownerId: String, lineJson: String, promise: Promise) {
    mutateHistory(ownerId, lineJson, "append", promise)
  }

  @ReactMethod
  fun replaceHistoryEntry(ownerId: String, lineJson: String, promise: Promise) {
    mutateHistory(ownerId, lineJson, "update", promise)
  }
  private fun mutateHistory(owner: String, line: String, policy: String, promise: Promise) {
    try {
      PressayAccountDatabase.access(reactApplicationContext, store.accountDirectory(owner)) { it.write(JSONObject(line), policy) }
      promise.resolve(null)
    } catch (error: Exception) {
      promise.reject("state_write_failed", error)
    }
  }

  @ReactMethod
  fun pruneHistory(owner: String, retention: String, promise: Promise) {
    try {
      PressayStore.HistoryRetention.parseOrNull(retention)?.let { option ->
        PressayAccountDatabase.access(reactApplicationContext, store.accountDirectory(owner)) { it.applyRetention(option) }
      }
      promise.resolve(null)
    } catch (error: Exception) {
      promise.reject("state_write_failed", error)
    }
  }

  /** Rename the files owned by the host app to `<name>.corrupt-<timestamp>`; reject them if the names are not allowed in the list. */
  @ReactMethod
  fun quarantineFile(name: String, ownerId: String?, promise: Promise) {
    val file = store.mainAppOwnedFile(name, ownerId?.ifBlank { null })
    if (file == null) {
      promise.reject("quarantine_not_allowed", "not a main-app-owned file: $name")
      return
    }
    promise.resolve(store.quarantine(file))
  }

  @ReactMethod
  fun deleteAccountData(ownerId: String, promise: Promise) {
    try {
      store.deleteConfirmedAccountData(ownerId)
      promise.resolve(null)
    } catch (_: Exception) {
      promise.reject("account_delete_failed", "account_delete_failed")
    }
  }

  /** After logging out and receiving confirmation from the server, remove the "Pending Deletion" marker from the directory. Upon startup, complete the deletion process accordingly (orphan directories should not be retained permanently). */
  @ReactMethod
  fun markAccountPendingDeletion(ownerId: String, promise: Promise) {
    if (store.writeAtomic(store.pendingDeletionFile(ownerId), "{}")) {
      promise.resolve(null)
    } else {
      promise.reject("state_write_failed", "state_write_failed")
    }
  }

  @ReactMethod
  fun listPendingAccountDeletions(promise: Promise) {
    try {
      val result: WritableArray = Arguments.createArray()
      for (ownerId in store.pendingDeletionOwnerIds()) result.pushString(ownerId)
      promise.resolve(result)
    } catch (_: Exception) {
      promise.reject("account_delete_failed", "account_delete_failed")
    }
  }

  /** Android does not have runs/; here only the IME is cleared → The quota acknowledgment command for the host app is not yet completed. */
  @ReactMethod
  fun clearTransient(promise: Promise) {
    PressayQuotaNoticeAckBroker.clearAll(context)
    promise.resolve(null)
  }

  /** Only check whether the current Play identity holds the subscription. The initiation, confirmation, and equity verification of the transaction are still handled by the original link. */
  @ReactMethod
  fun hasPlaySubscription(productId: String, promise: Promise) {
    main.post {
      val client = BillingClient.newBuilder(context)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .setListener { _, _ -> }
        .build()
      val finished = AtomicBoolean(false)
      fun finish(owned: Boolean?) {
        if (!finished.compareAndSet(false, true)) return
        client.endConnection()
        if (owned == null) {
          promise.reject("play_query_unavailable", "play_query_unavailable")
        } else {
          promise.resolve(owned)
        }
      }
      val deadline = Runnable { finish(null) }
      main.postDelayed(deadline, 12_000)
      client.startConnection(object : BillingClientStateListener {
        override fun onBillingServiceDisconnected() = finish(null)
        override fun onBillingSetupFinished(result: BillingResult) {
          if (finished.get()) return
          if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            finish(null)
            return
          }
          val params = QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
          client.queryPurchasesAsync(params) { response, purchases ->
            main.removeCallbacks(deadline)
            finish(
              if (response.responseCode == BillingClient.BillingResponseCode.OK) {
                purchases.any { productId in it.products }
              } else {
                null
              }
            )
          }
        }
      })
    }
  }

  @ReactMethod
  fun getPlatformInfo(promise: Promise) {
    val manager = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
    val componentPrefix = context.packageName
    // The system checks whether the keyboard is enabled in the system, and does not save it to disk (files keyboard.json).
    val keyboardEnabled = manager.enabledInputMethodList.any { it.packageName == componentPrefix }
    val selected = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
      ?.startsWith(componentPrefix) == true
    val microphone = if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) "granted" else "denied"
    val notifications = PressayCapturePrerequisites.notificationState(context)
    val notification = if (notifications.visible) "granted" else "denied"
    // Full access to keyboard.json written by IME at the last occurrence (these two fields are native read-only; the rest are handled by JS).
    val keyboard = store.keyboard()
    val fullAccess = if (keyboard.isNull("fullAccessGranted")) keyboardEnabled else keyboard.optBoolean("fullAccessGranted", keyboardEnabled)
    val lastSeenAt = PressayStore.parseIsoMillis(keyboard.optString("lastSeenAt")) ?: 0L
    promise.resolve(
      Arguments.createMap().apply {
        putBoolean("keyboardEnabled", keyboardEnabled)
        putBoolean("keyboardSelected", selected)
        putBoolean("keyboardFullAccess", fullAccess)
        putDouble("keyboardLastSeenAt", lastSeenAt.toDouble())
        putString("microphone", microphone)
        putString("notification", notification)
        putString("notificationPermission", if (notifications.permissionGranted) "granted" else "denied")
        putString("notificationApp", if (notifications.appEnabled) "granted" else "denied")
        putString("notificationChannel", if (notifications.channelEnabled) "granted" else "denied")
        // iOS-only recovery field remains explicit so the typed JS bridge never
        // receives undefined values on Android.
        putDouble("voiceStandbyRecoveryRequestedAt", 0.0)
      }
    )
  }

  @ReactMethod
  fun openKeyboardSettings(promise: Promise) {
    context.startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    promise.resolve(null)
  }

  @ReactMethod
  fun showKeyboardPicker(promise: Promise) {
    context.currentActivity?.runOnUiThread {
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).showInputMethodPicker()
    }
    promise.resolve(null)
  }

  /** Practice page checks the current input method: Is the default input method of the system the same as the input method in this package? */
  @ReactMethod
  fun currentKeyboard(promise: Promise) {
    val current = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
    promise.resolve(
      when {
        current.isNullOrEmpty() -> "unknown"
        current.startsWith("${context.packageName}/") -> "pressay"
        else -> "other"
      }
    )
  }

  /** Guided Teaching Marker: The empty string is removed, and the practice page is refreshed once per second. */
  @ReactMethod
  fun setOnboardingCoach(mode: String, promise: Promise) {
    PressayOnboardingCoach.set(mode.ifEmpty { null })
    promise.resolve(null)
  }

  @ReactMethod
  fun requestMicrophonePermission(promise: Promise) {
    requestPermission(Manifest.permission.RECORD_AUDIO, MICROPHONE_PERMISSION_REQUEST, promise)
  }

  private fun requestPermission(permission: String, requestCode: Int, promise: Promise) {
    if (context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
      promise.resolve(true)
      return
    }
    val activity = context.currentActivity as? PermissionAwareActivity
    if (activity == null) {
      promise.reject("activity_unavailable", nativeStrings.get(R.string.error_activity_unavailable))
      return
    }
    context.runOnUiQueueThread {
      activity.requestPermissions(arrayOf(permission), requestCode) { returnedCode, _, grantResults ->
        if (returnedCode == requestCode) {
          promise.resolve(grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
        }
        true
      }
    }
  }

  @ReactMethod
  fun startAudioCapture(promise: Promise) {
    if (capturing.get()) {
      promise.resolve(null)
      return
    }
    val blocker = PressayCapturePrerequisites.inspect(context).blocker()
    if (blocker != null) {
      promise.reject("permission_required", nativeStrings.get(R.string.error_permission_required))
      return
    }
    try {
      main.removeCallbacks(captureHardStop)
      if (!requestAudioFocus()) {
        abandonAudioFocus()
        promise.reject("microphone_busy", nativeStrings.get(R.string.error_microphone_busy))
        return
      }
      PressayAudioForegroundService.start(context)
      val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      val recorder = AudioRecord(
        MediaRecorder.AudioSource.MIC,
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        maxOf(FRAME_BYTES * 2, minimum * 2)
      )
      if (recorder.state != AudioRecord.STATE_INITIALIZED) throw IllegalStateException(nativeStrings.get(R.string.error_microphone_init))
      audioRecord = recorder
      registerSilenceCallback(recorder)
      audioStoppedAtNanos = 0L
      emittedCaptureBytes.set(0L)
      synchronized(recordingCandidateLock) {
        captureConfirmed = false
        recordingCandidate.reset()
      }
      interruptionReported.set(false)
      capturing.set(true)
      recorder.startRecording()
      PressayCaptureStopController.register(this) { stopAudioFromNotification() }
      audioThread = thread(name = "pressay-main-audio", isDaemon = true) {
        val frame = ByteArray(FRAME_BYTES)
        while (capturing.get()) {
          val count = recorder.read(frame, 0, frame.size)
          if (PressayAudioInterruptionPolicy.isFatalReadResult(count)) {
            interruptCapture(PressayNativeCaptureTerminal.MICROPHONE_BUSY)
          } else if (count > 0) {
            val keptCount = authorizedByteCount(count, SystemClock.elapsedRealtimeNanos(), audioStoppedAtNanos)
            if (keptCount > 0) emitAudio(frame, keptCount)
          }
        }
      }
      promise.resolve(null)
    } catch (error: Throwable) {
      capturing.set(false)
      audioRecord?.release()
      audioRecord = null
      abandonAudioFocus()
      PressayAudioForegroundService.stop(context)
      promise.reject("audio_start_failed", nativeStrings.get(R.string.error_microphone_start), error)
    }
  }

  private fun emitAudio(bytes: ByteArray, count: Int) {
    try {
      synchronized(recordingCandidateLock) {
        if (captureConfirmed) {
          PressayRecordingStore.forContext(context).appendActive(bytes, count)
        } else if (recordingCandidate.size() + count <= 320000) {
          recordingCandidate.write(bytes, 0, count)
        }
      }
    } catch (_: Throwable) {
      stopAudio()
      context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("PressayAudioCaptureTerminal", Arguments.createMap().apply { putString("reason", "recording_failed") })
      return
    }
    val base64 = Base64.encodeToString(bytes, 0, count, Base64.NO_WRAP)
    val event = Arguments.createMap().apply { putString("base64", base64) }
    emittedCaptureBytes.addAndGet(count.toLong())
    context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("PressayAudioChunk", event)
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
        interruptCapture(PressayNativeCaptureTerminal.MICROPHONE_BUSY)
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
        if (PressayAudioInterruptionPolicy.isFatalSilencing(silenced)) {
          interruptCapture(PressayNativeCaptureTerminal.MICROPHONE_BUSY)
        }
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

  private fun stopAudioFromNotification() {
    if (!capturing.get()) return
    stopAudio()
    emitCaptureTerminal(PressayNativeCaptureTerminal.USER_STOPPED)
  }

  private fun interruptCapture(reason: PressayNativeCaptureTerminal) {
    if (!capturing.get() || !interruptionReported.compareAndSet(false, true)) return
    stopAudio()
    emitCaptureTerminal(reason)
  }

  private fun emitCaptureTerminal(reason: PressayNativeCaptureTerminal) {
    val event = Arguments.createMap().apply { putString("reason", reason.wireValue) }
    context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("PressayAudioCaptureTerminal", event)
  }

  @ReactMethod
  fun stopAudioCapture(promise: Promise) {
    // The reading thread has been emptied within stopAudio; the number of samples already handed over to JS has been reported, and JS will reconcile the pending events based on this.
    stopAudio()
    promise.resolve((emittedCaptureBytes.get() / 2).toDouble())
  }

  private fun stopAudio(): String? {
    main.removeCallbacks(captureHardStop)
    audioStoppedAtNanos = SystemClock.elapsedRealtimeNanos()
    capturing.set(false)
    val runningThread = audioThread
    if (runningThread != null && runningThread !== Thread.currentThread()) {
      try {
        runningThread.join(AUDIO_READ_DRAIN_TIMEOUT_MS)
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
    try {
      audioRecord?.stop()
    } catch (_: Throwable) {}
    audioRecord?.release()
    audioRecord = null
    audioThread = null
    abandonAudioFocus()
    PressayAudioForegroundService.stop(context)
    PressayCaptureStopController.unregister(this)
    return null
  }

  /** Derive the last sample interval from 16kHz/16-bit, and trim the samples after the stop moment. */
  private fun authorizedByteCount(count: Int, readEndedAtNanos: Long, stopAtNanos: Long): Int {
    if (stopAtNanos <= 0L || stopAtNanos >= readEndedAtNanos) return count - (count % 2)
    val blockNanos = count.toDouble() / PCM_BYTES_PER_SECOND.toDouble() * 1_000_000_000.0
    val startedAtNanos = readEndedAtNanos - blockNanos.toLong()
    if (stopAtNanos <= startedAtNanos) return 0
    val authorizedRatio = (stopAtNanos - startedAtNanos).toDouble() / blockNanos
    return (count * authorizedRatio).toInt().coerceIn(0, count).let { it - (it % 2) }
  }

  @ReactMethod
  fun finishAudioCapture(promise: Promise) {
    stopAudio()
    promise.resolve(null)
  }

  /** JS timer is only used for experience improvement; the native AudioRecord/FGS ensure that recording stops when the maximum duration is reached. */
  @ReactMethod
  fun confirmAudioCapture(confirmedAtTicks: String?, promise: Promise) {
    try {
      synchronized(recordingCandidateLock) {
        captureConfirmed = true
        val candidate = recordingCandidate.toByteArray()
        if (candidate.isNotEmpty()) PressayRecordingStore.forContext(context).appendActive(candidate, candidate.size)
        recordingCandidate.reset()
      }
    } catch (_: Throwable) {
      stopAudio()
      promise.reject("recording_failed", "Recording unavailable")
      return
    }
    val nowNanos = SystemClock.elapsedRealtimeNanos()
    val confirmedNanos = confirmedAtTicks?.toLongOrNull()?.takeIf { it in 1..nowNanos } ?: nowNanos
    val elapsedMs = (nowNanos - confirmedNanos) / 1_000_000L
    main.removeCallbacks(captureHardStop)
    main.postDelayed(captureHardStop, PressayNativeHardStopPolicy.remainingMs(elapsedMs))
    promise.resolve(null)
  }

  @ReactMethod
  fun setKeyboardServiceActive(seconds: Double, promise: Promise) {
    promise.resolve(true)
  }

  /** The Android IME uses its own voice channel, not through the host app; the retained methods are the same as those in iOS, using a JS bridge interface. */
  @ReactMethod
  fun completeKeyboardVoiceRequest(requestId: String, text: String, error: String?, metadataJson: String?, promise: Promise) {
    promise.resolve(null)
  }

  @ReactMethod
  fun completeKeyboardQuotaNoticeAck(commandId: String, promise: Promise) {
    PressayQuotaNoticeAckBroker.complete(context, commandId)
    promise.resolve(null)
  }

  /** Android IME obtains post-delivery `/me` and displays it; the RN entry is only a bridge interface. */
  @ReactMethod
  fun presentKeyboardQuotaNotice(commandJson: String, promise: Promise) {
    promise.resolve(null)
  }

  // MARK: Website login
  //
  // The native component only handles two things in system interactions: retrieving the PKCE secret, opening the system authorization page, and returning it to its original state.
  // Backtracking comparison, ticket exchange, and session logging are all handled in JS (services/browser-login.ts).

  @ReactMethod
  fun createOAuthSecrets(promise: Promise) {
    try {
      val proof = PressayOAuthSecrets.make()
      promise.resolve(
        Arguments.createMap().apply {
          putString("verifier", proof.verifier)
          putString("challenge", proof.challenge)
          putString("flowId", proof.flowId)
        }
      )
    } catch (error: Exception) {
      promise.reject("oauth_secrets_unavailable", "secure random unavailable", error)
    }
  }

  /** When the user closes the authorization page, resolve(null); if the system refuses to open, reject. */
  @ReactMethod
  fun openBrowserSignIn(url: String, callbackScheme: String, promise: Promise) {
    browserSignIn.open(url, callbackScheme, promise)
  }

  @ReactMethod
  fun countWords(text: String, promise: Promise) {
    promise.resolve(PressayWordCount.count(text))
  }

  @ReactMethod
  fun saveCommunityCode(png: String, promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      promise.reject("legacy_storage", "Use a screenshot on older Android versions")
      return
    }
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.Images.Media.DISPLAY_NAME, "Pressay-WeChat.png")
      put(MediaStore.Images.Media.MIME_TYPE, "image/png")
      put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    try {
      val uri = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
      try {
        checkNotNull(resolver.openOutputStream(uri)).use { it.write(Base64.decode(png, Base64.DEFAULT)) }
        values.clear()
        values.put(MediaStore.Images.Media.IS_PENDING, 0)
        check(resolver.update(uri, values, null, null) == 1)
        promise.resolve(null)
      } catch (error: Exception) {
        resolver.delete(uri, null, null)
        throw error
      }
    } catch (error: Exception) {
      promise.reject("save_failed", error)
    }
  }

  @ReactMethod
  fun copyText(text: String, promise: Promise) {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    clipboard.setPrimaryClip(ClipData.newPlainText("Pressay", text))
    promise.resolve(null)
  }

  @ReactMethod
  fun shareText(title: String, text: String, promise: Promise) {
    val intent = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_SUBJECT, title)
      putExtra(Intent.EXTRA_TEXT, text)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(Intent.createChooser(intent, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    promise.resolve(null)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    when (eventName) {
      "PressayKeyboardQuotaNoticeAck" -> {
        if (quotaNoticeEmitter != null) return
        val next: (org.json.JSONObject) -> Boolean = { command ->
          try {
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
              .emit(eventName, jsonObjectToMap(command))
            true
          } catch (_: Throwable) {
            false
          }
        }
        quotaNoticeEmitter = next
        PressayQuotaNoticeAckBroker.attach(context, next)
      }

      // IME has just added a new line of history: the host app rereads the text on the fly when it is in the foreground. No content is included.
      "PressayKeyboardHistoryChanged" -> PressayKeyboardRunBroker.attachHistory {
        runCatching {
          context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(eventName, null)
        }
      }

      // Condition for releasing the guided exercise: Only pattern transfer, without text.
      "PressayKeyboardRunInserted" -> PressayKeyboardRunBroker.attach { mode ->
        val event = Arguments.createMap().apply {
          // Product mode reports: Tap for dictation, scroll up for translation, "Help me write" button command.
          putString("mode", mode.productMode)
        }
        // RN context is being removed, arriving as soon as it is done: practice only recognizes this moment at the front end.
        runCatching {
          context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(eventName, event)
        }
      }
    }
  }

  @ReactMethod fun removeListeners(count: Double) = Unit

  override fun invalidate() {
    PressayVersionPolicy.remove(policyListener)
    stopAudio()
    PressayQuotaNoticeAckBroker.detach()
    PressayKeyboardRunBroker.detach()
    quotaNoticeEmitter = null
    super.invalidate()
  }

  private fun jsonObjectToMap(value: org.json.JSONObject): WritableMap = Arguments.createMap().apply {
    val keys = value.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      when (val item = value.opt(key)) {
        null, org.json.JSONObject.NULL -> putNull(key)
        is String -> putString(key, item)
        is Boolean -> putBoolean(key, item)
        is Int -> putInt(key, item)
        is Long -> putDouble(key, item.toDouble())
        is Number -> putDouble(key, item.toDouble())
        is org.json.JSONObject -> putMap(key, jsonObjectToMap(item))
        is org.json.JSONArray -> putArray(key, jsonArrayToArray(item))
        else -> putString(key, item.toString())
      }
    }
  }

  private fun jsonArrayToArray(value: org.json.JSONArray): WritableArray = Arguments.createArray().apply {
    for (index in 0 until value.length()) {
      when (val item = value.opt(index)) {
        null, org.json.JSONObject.NULL -> pushNull()
        is String -> pushString(item)
        is Boolean -> pushBoolean(item)
        is Int -> pushInt(item)
        is Long -> pushDouble(item.toDouble())
        is Number -> pushDouble(item.toDouble())
        is org.json.JSONObject -> pushMap(jsonObjectToMap(item))
        is org.json.JSONArray -> pushArray(jsonArrayToArray(item))
        else -> pushString(item.toString())
      }
    }
  }

  companion object {
    /** Stop the account's background work when its session changes or is invalidated: uploads and preserved recordings. */
    fun stopAccountTasks(context: Context) {
      PressayFileUpload(context).cancelAll()
      PressayRecordingStore.forContext(context).invalidate()
    }

    /**
     * Debug package connected to 10040 on the development machine where Metro is located; officially connected to production origin.
     * The development machine uses the React Native debugging service host, and the IME reads the same settings regardless of whether it is in the bundle: the simulator is set to 10.0.2.2.
     * The actual device is localhost (mapped to the development machine's loopback by adb reverse).
     */
    fun apiBaseUrl(context: Context): String {
      if (BuildConfig.BUILD_TYPE == "developmentPlay") return "http://127.0.0.1:10040"
      if (!BuildConfig.DEBUG) return "https://api.pressay.ai"
      val packagerHost = PackagerConnectionSettings(context.applicationContext).debugServerHost
      val host = runCatching { URI("http://$packagerHost").host }.getOrNull()
        ?: error("development_packager_host_unavailable")
      return "http://$host:10040"
    }
    const val SAMPLE_RATE = 16_000
    const val FRAME_BYTES = 3_200
    private const val PCM_BYTES_PER_SECOND = SAMPLE_RATE * 2L
    private const val AUDIO_READ_DRAIN_TIMEOUT_MS = 120L
    const val MICROPHONE_PERMISSION_REQUEST = 4_101
  }
}
