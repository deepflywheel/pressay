package com.deepflywheel.pressay

import org.json.JSONArray
import org.json.JSONObject

/**
 * Unique outbound JSON constructor for Android native processes.
 *
 * The production call uses the same set of functions as the JVM golden replay call; testing no longer relies on handwritten JSON to guess the production serializer.
 */
internal object PressayWirePayloads {
  /** Native mirror of product language strategy; shares spoken-languages behavior fixtures with contracts. */
  fun effectiveSpokenLanguages(saved: JSONArray): JSONArray = if (saved.length() == 0) JSONArray(listOf("zh", "en")) else JSONArray(saved.toString())

  fun runTerminal(
    eventId: String,
    name: String,
    clientVersion: String,
    mode: String,
    reason: String? = null,
    serverRunId: String? = null,
    dictationObservation: String? = null,
    productMode: String? = null,
    asrDiagnostics: PressayAsrDiagnostics.Snapshot? = null,
    startKeyPressedAt: String? = null
  ): JSONObject = JSONObject()
    .put("eventId", eventId)
    .put("serverRunId", serverRunId ?: JSONObject.NULL)
    .put("name", name)
    .put("mode", mode)
    .put("platform", "android")
    .put("clientVersion", clientVersion)
    .apply {
      startKeyPressedAt?.let { put("startKeyPressedAt", it) }
      // Product Mode: The translation of "mode" remains in dictation, and only it can state that this is a translation.
      if (productMode != null) put("productMode", productMode)
      if (name == "run_failed" || name == "run_editable_failed" || name == "run_non_editable_failed") {
        put("reason", PressayRunFailure.entries.firstOrNull { it.wireValue == reason }?.wireValue ?: PressayRunFailure.UNKNOWN.wireValue)
      }
      if (dictationObservation != null) put("dictationObservation", dictationObservation)
      // Realtime/file ASR diagnostics of this run (all seven contract fields, null when unknown).
      asrDiagnostics?.putInto(this)
    }

  /** Real-time connection failed: Not a run final state, without mode and run identity; the reason takes only five fixed values. */
  fun speechConnectFailed(
    eventId: String,
    clientVersion: String,
    speechProvider: String,
    reason: PressaySpeechConnectFailureReason
  ): JSONObject = JSONObject()
    .put("eventId", eventId)
    .put("name", "speech_connect_failed")
    .put("platform", "android")
    .put("clientVersion", clientVersion)
    .put("speechProvider", speechProvider)
    .put("reason", reason.wireValue)

  fun createSpeechRun(
    requestId: String,
    avoidProviderId: String?,
    supportedProviderIds: List<String>,
    prewarm: Boolean = false,
    continuationTicket: String? = null,
    initialFallback: Boolean = false,
    preferredProviderId: String? = null
  ): JSONObject = JSONObject()
    .put("requestId", requestId)
    .apply {
      if (preferredProviderId != null) put("preferredProviderId", preferredProviderId)
      if (prewarm) put("warmHolder", "ime")
      if (continuationTicket != null) put("continuationTicket", continuationTicket)
      if (avoidProviderId != null && avoidProviderId in supportedProviderIds) {
        put(if (initialFallback) "fallbackFromProviderId" else "avoidProviderId", avoidProviderId)
      }
    }
    .put("supportedProviderIds", JSONArray(supportedProviderIds))

  fun start(
    config: JSONObject,
    segmented: Boolean = false,
    resume: PressaySegmentedSnapshot? = null
  ): JSONObject = JSONObject().put("type", "start").put(
    "config",
    if (segmented) {
      JSONObject(config.toString()).put("flow", "segmented").apply {
        if (resume != null) {
          put(
            "resume",
            JSONObject()
              .put("acceptedRawChars", resume.acceptedRawChars)
              .put("formattedText", resume.formattedText)
          )
        }
      }
    } else {
      config
    }
  )

  /** Input method only retains the segment near the cursor; null indicates that the host does not provide it. */
  fun dictationContext(host: String?, before: String?, after: String?, selected: String?): JSONObject {
    fun bounded(text: String, limit: Int, suffix: Boolean = false): String {
      var start = if (suffix) (text.length - limit).coerceAtLeast(0) else 0
      var end = if (suffix) text.length else minOf(text.length, limit)
      if (start < end && text[start].isLowSurrogate()) start++
      if (end > 0 && text[end - 1].isHighSurrogate()) end--
      return text.substring(start, end)
    }
    val input = JSONObject()
    if (before != null) input.put("before", bounded(before, 1000, true))
    if (after != null) input.put("after", bounded(after, 1000))
    if (selected != null) input.put("selected", bounded(selected, 30000))
    return JSONObject().apply {
      if (!host.isNullOrEmpty()) put("appId", bounded(host, 512))
      if (input.length() > 0) put("input", input)
    }
  }

  fun hasContextText(context: JSONObject): Boolean {
    val input = context.optJSONObject("input")
    return context.optString("appId").isNotEmpty() ||
      listOf("before", "selected", "after").any { input?.optString(it).orEmpty().isNotEmpty() }
  }

  fun startConfig(
    outputLanguage: String,
    spokenLanguages: JSONArray,
    vocabulary: JSONArray,
    mode: String,
    context: JSONObject? = null,
    displayLocale: String? = null
  ): JSONObject = JSONObject()
    .put("mode", mode)
    .put("outputLanguage", outputLanguage)
    .apply { if (displayLocale != null) put("displayLocale", displayLocale) }
    .put("spokenLanguages", effectiveSpokenLanguages(spokenLanguages))
    .put("vocabulary", vocabulary)
    .apply { if (mode == "dictation" && context != null) put("context", context) }

  fun transcript(type: String, text: String, language: String?, startMs: Double? = null, endMs: Double? = null): JSONObject = JSONObject()
    .put("type", type)
    .put("text", text)
    .apply {
      if (type == "transcript_final" && !language.isNullOrBlank()) put("language", language)
      if (startMs != null) put("startMs", startMs)
      if (endMs != null) put("endMs", endMs)
    }

  fun recordingStopped(): JSONObject = control("recording_stopped")

  fun stop(segmented: Boolean = false, deadlineTail: String? = null): JSONObject = control("stop").apply {
    if (segmented) {
      put("completion", if (deadlineTail == null) "finalized" else "deadline")
      if (deadlineTail != null) put("pendingText", deadlineTail.take(20_000).trimEnd { it.isHighSurrogate() })
    }
  }
  fun cancel(): JSONObject = control("cancel")
  fun asrStarted(): JSONObject = control("asr_started")

  /** Writing instructions: `text` is the frozen selection; an empty string means no selection. The reply includes delivery intentions. */
  fun command(
    requestId: String,
    text: String,
    instruction: String,
    vocabulary: JSONArray,
    displayLocale: String,
    context: Map<String, String> = emptyMap()
  ): JSONObject = JSONObject()
    .put("requestId", requestId)
    .put("semantics", "writing")
    .apply { if (context.isNotEmpty()) put("context", JSONObject(context)) }
    .put("displayLocale", displayLocale)
    .put("text", text)
    .put("instruction", instruction)
    .put("vocabulary", vocabulary)

  /** Confirmation Postscript for Last Account Selection: Only this field is included. */
  fun lastTranslationLanguage(language: String): JSONObject = JSONObject().put("lastTranslationLanguage", language)

  /**
   * Software Development Comment: Write text, create a window snapshot, end the full text and the current application;
   * Without the application identity, `application` is not required.
   */
  fun dictionaryCandidates(
    requestId: String,
    insertedText: String,
    fullFieldBefore: String,
    fullFieldAfter: String,
    applicationName: String?,
    applicationIdentifier: String?
  ): JSONObject {
    val body = JSONObject()
      .put("requestId", requestId)
      .put("insertedText", insertedText)
      .put(
        "before",
        JSONObject().put("fullFieldContent", fullFieldBefore)
      )
      .put("after", JSONObject().put("fullFieldContent", fullFieldAfter))
    if (applicationIdentifier != null || applicationName != null) {
      body.put(
        "application",
        JSONObject().put("name", applicationName ?: "").put("identifier", applicationIdentifier ?: "")
      )
    }
    return body
  }

  private fun control(type: String): JSONObject = JSONObject().put("type", type)

  fun grantSpeechFile(requestId: String): JSONObject = JSONObject()
    .put("requestId", requestId)

  fun completeSpeechFile(requestId: String, status: String, mode: String, durationMs: Long): JSONObject = JSONObject()
    .put("requestId", requestId).put("status", status).put("mode", mode).put("durationMs", durationMs)

  fun createFileSpeechRun(requestId: String, taskId: String, text: String): JSONObject = JSONObject()
    .put("requestId", requestId).put("fileTaskId", taskId).put("fileTranscript", text)
}
