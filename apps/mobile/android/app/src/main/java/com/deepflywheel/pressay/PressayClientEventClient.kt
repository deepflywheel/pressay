package com.deepflywheel.pressay

import android.content.Context
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * Product Event Reporting: POST /api/v1/events.
 * The final state and real-time connection failure are reported by default according to the trigger conditions; the request body only contains enumerations and values.
 * No text, audio, or host identity. Any failure is only logged, without blocking or disturbing the input.
 */
class PressayClientEventClient(private val context: Context) {
  private val store = PressayStore.forContext(context)
  private val http = OkHttpClient.Builder().addInterceptor(PressayVersionPolicy.interceptor(context))
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    .build()
  private val clientVersion: String = try {
    context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "unknown"
  } catch (_: Throwable) {
    "unknown"
  }

  /**
   * All final states are reused with run UUID; the server deduplicates by primary key, and the pattern is frozen at the entry point; the `mode` remains a dictation, and `productMode` is reported additionally.
   */
  fun reportRunTerminal(
    name: String,
    runId: String,
    mode: PressayRunMode,
    reason: String? = null,
    serverRunId: String? = null,
    dictationObservation: String? = null,
    expectedOwnerId: String? = store.ownerId(),
    asrDiagnostics: PressayAsrDiagnostics.Snapshot? = null,
    startKeyPressedAt: String? = null
  ) {
    val body = PressayWirePayloads.runTerminal(
      eventId = runId,
      name = name,
      clientVersion = clientVersion,
      mode = mode.wireMode,
      reason = reason,
      serverRunId = serverRunId,
      dictationObservation = dictationObservation,
      productMode = mode.productMode,
      asrDiagnostics = asrDiagnostics,
      startKeyPressedAt = startKeyPressedAt
    )
    send(body, expectedOwnerId)
  }

  /** Real-time connection failed: Each connection attempt generates a separate eventId; not a run final state. The old server will discard requests with status 400. */
  fun reportSpeechConnectFailed(speechProvider: String, reason: PressaySpeechConnectFailureReason, expectedOwnerId: String?) {
    send(PressayWirePayloads.speechConnectFailed(UUID.randomUUID().toString(), clientVersion, speechProvider, reason), expectedOwnerId)
  }

  private fun send(body: JSONObject, expectedOwnerId: String?) {
    thread(name = "pressay-product-event", isDaemon = true) {
      try {
        // The interceptor invalidates the matching session on 401. Do not retry the event.
        if (expectedOwnerId == null || store.ownerId() != expectedOwnerId) return@thread
        val accessToken = store.accessToken() ?: return@thread
        if (store.ownerId() != expectedOwnerId) return@thread
        post(accessToken, body)
      } catch (error: Throwable) {
        PressayDevLog.w(TAG) { "product event ${body.optString("name")} not delivered: ${error.javaClass.simpleName}" }
      }
    }
  }

  /** 401 returns false; all other states are considered processed. */
  private fun post(accessToken: String, body: JSONObject): Boolean {
    val baseUrl = PressayMobileRuntimeModule.apiBaseUrl(context)
    val request = Request.Builder()
      .url("$baseUrl/api/v1/events")
      .header("Authorization", "Bearer $accessToken")
      .header("Accept", "application/json")
      .post(body.toString().toRequestBody(JSON))
      .build()
    http.newCall(request).execute().use { response ->
      if (response.code == 401) return false
      if (!response.isSuccessful) PressayDevLog.w(TAG) { "product event ${body.optString("name")} rejected: ${response.code}" }
      return true
    }
  }

  companion object {
    private const val TAG = "PressayClientEvent"
    private val JSON = "application/json; charset=utf-8".toMediaType()
  }
}
