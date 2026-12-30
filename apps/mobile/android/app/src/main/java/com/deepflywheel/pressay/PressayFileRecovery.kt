package com.deepflywheel.pressay

import android.content.Context
import android.os.SystemClock
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/** Native IME uses the same metadata/grant/complete protocol as the main App. */
class PressayFileRecovery(private val context: Context) {
  private val calls = ConcurrentHashMap<String, Call>()
  private val store = PressayStore.forContext(context)
  private val recordings = PressayRecordingStore.forContext(context)
  private val uploader = PressayFileUpload(context)
  private val http = OkHttpClient.Builder().addInterceptor(PressayVersionPolicy.interceptor(context)).callTimeout(PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS, TimeUnit.MILLISECONDS).followRedirects(false).cache(null)
    .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-DF-Client", PressayVersionPolicy.header).header("X-DF-Client-Capabilities", "quota-backup").build()) }.build()
  fun cancel(id: String) {
    calls.remove(id)?.cancel()
    uploader.cancel(id)
  }

  /**
   * [grantRetryUntilUptimeMs]: Automatic retry window for authorization recovery. Authorization requests cannot connect or
   * When no response is received after timeout, retry with the same requestId until this moment; no retry will be performed if the server has already made a decision. By default, only one request is made.
   * [onStep]: the diagnostic step this attempt has reached (prepare → grant → request → complete); a failure belongs to the last one.
   */
  fun recover(
    id: String,
    current: () -> Boolean,
    deferComplete: Boolean = false,
    grantRetryUntilUptimeMs: Long? = null,
    manual: Boolean = false,
    onStep: (PressayAsrDiagnostics.FileStep) -> Unit = {}
  ): JSONObject {
    fun step(next: PressayAsrDiagnostics.FileStep) = runCatching { onStep(next) }
    step(PressayAsrDiagnostics.FileStep.PREPARE)
    val auth = PressayAuthSnapshot.of(store.readObject(store.authFile))
    fun checkCurrent() {
      check(current() && auth.ownerId != null && auth == PressayAuthSnapshot.of(store.readObject(store.authFile)))
    }
    fun request(path: String, body: JSONObject, timeoutMs: Long? = null): JSONObject {
      checkCurrent()
      val request = Request.Builder().url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/$path")
        .header("Authorization", "Bearer ${auth.accessToken}").post(body.toString().toRequestBody("application/json".toMediaType())).build()
      val call = (if (timeoutMs == null) http else http.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build()).newCall(request)
      check(calls.putIfAbsent(id, call) == null)
      try {
        checkCurrent()
        return call.execute().use { response ->
          checkCurrent()
          if (!response.isSuccessful) throw Failure(PressayTicketFailureReader.read(response))
          JSONObject(response.body?.string() ?: error("File response unavailable"))
        }
      } finally {
        calls.remove(id, call)
      }
    }
    checkCurrent()
    var manifest = recordings.manifest(id)
    if (manifest.optString("state") !in setOf("sealed", "recovered") || manifest.optBoolean("cancelled")) {
      throw RecordingFailure(empty = false)
    }
    val requestId = if (manual) UUID.randomUUID().toString() else manifest.optString("attemptRequestId", id)
    if (!manifest.has("recoveredText") && !manifest.optBoolean("noSpeech")) {
      if (manifest.optLong("sampleCount") <= 0) throw RecordingFailure(empty = true)
      val digest = recordings.transcriptionBytes(id)?.let { PressayRecordingStore.digest(it) }
        ?: PressayRecordingStore.digest(recordings.audio(id))
      if (manifest.optString("sha256") != digest) throw RecordingFailure(empty = false)
      manifest = recordings.update(id, JSONObject().put("attemptRequestId", requestId))
      fun grant(): JSONObject {
        var attempt = 0
        while (true) {
          // The last request within the window will not be processed beyond the window boundary: it will fail upon expiration, and no further attempts will be made for a complete request that times out.
          try {
            return request(
              "speech/files/grant",
              PressayWirePayloads.grantSpeechFile(requestId),
              PressaySpeechFallbackPolicy.grantRequestTimeoutMs(SystemClock.uptimeMillis(), grantRetryUntilUptimeMs)
            )
          } catch (error: IOException) {
            // Only retries for cases where "request was not sent or no response was received"; HTTP failure is determined by the server (Failure), and cancellation and ownership changes are decided by the current instance.
            val waitMs = PressaySpeechFallbackPolicy.grantRetryWaitMs(attempt, SystemClock.uptimeMillis(), grantRetryUntilUptimeMs)
            attempt += 1
            if (waitMs == null || !current()) throw error
            Thread.sleep(waitMs)
          }
        }
      }
      step(PressayAsrDiagnostics.FileStep.GRANT)
      val response = grant()
      val task = response.getJSONObject("task")
      check(task.getString("requestId") == requestId && task.getString("status") == "running" && !response.isNull("grant"))
      checkCurrent()
      manifest = recordings.update(id, JSONObject().put("taskId", task.getString("id")))
      step(PressayAsrDiagnostics.FileStep.REQUEST)
      val hints = PressayWirePayloads.effectiveSpokenLanguages(store.preferences(auth.ownerId).optJSONArray("spokenLanguages") ?: JSONArray())
      val text = try {
        uploader.transcribe(id, response.getJSONObject("grant"), response.optJSONArray("terms") ?: JSONArray(), hints, auth.accessToken!!, current, manual)
      } catch (error: PressayFileUpload.FileUploadFailure) {
        if (error.outcome == "rejected") request("speech/files/complete", PressayWirePayloads.completeSpeechFile(requestId, "failed", manifest.getString("mode"), (manifest.getLong("sampleCount") + 15) / 16))
        throw error
      }
      checkCurrent()
      val patch = JSONObject().put("state", "recovered").put("noSpeech", text.isBlank()).put("cancelled", false)
      if (text.isNotBlank()) patch.put("recoveredText", text)
      manifest = recordings.update(id, patch)
    }
    if (deferComplete) return manifest
    step(PressayAsrDiagnostics.FileStep.COMPLETE)
    val completed = request("speech/files/complete", PressayWirePayloads.completeSpeechFile(requestId, "succeeded", manifest.getString("mode"), (manifest.getLong("sampleCount") + 15) / 16))
    check(completed.getString("status") == "succeeded")
    return manifest
  }
  fun abandon(id: String, auth: PressayAuthSnapshot) {
    fun current() = auth.ownerId != null && auth == PressayAuthSnapshot.of(store.readObject(store.authFile))
    if (!current()) return
    val manifest = runCatching { recordings.manifest(id) }.getOrNull() ?: return
    if (!manifest.has("attemptRequestId") || !current()) return
    recordings.update(id, JSONObject().put("abandonRequested", true))
    val body = PressayWirePayloads.completeSpeechFile(
      manifest.getString("attemptRequestId"),
      "abandoned",
      manifest.getString("mode"),
      (manifest.getLong("sampleCount") + 15) / 16
    )
    val request = Request.Builder().url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/speech/files/complete")
      .header("Authorization", "Bearer ${auth.accessToken}").post(body.toString().toRequestBody("application/json".toMediaType())).build()
    if (!current()) return
    http.newCall(request).execute().use { response ->
      if (current() && (response.isSuccessful || response.code == 404)) recordings.update(id, JSONObject().put("abandonRequested", false))
    }
  }
  fun textTicket(id: String, manifest: JSONObject, config: JSONObject, timeout: Long, current: () -> Boolean): JSONObject {
    check(current())
    val auth = PressayAuthSnapshot.of(store.readObject(store.authFile))
    val body = PressayWirePayloads.createFileSpeechRun("$id-text", manifest.getString("taskId"), manifest.getString("recoveredText"))
    if (config.optString("mode") == "dictation") body.put("fileConfig", config)
    val request = Request.Builder().url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/speech/runs")
      .header("Authorization", "Bearer ${auth.accessToken}").post(body.toString().toRequestBody("application/json".toMediaType())).build()
    val client = http.newBuilder().retryOnConnectionFailure(false).readTimeout(timeout, TimeUnit.MILLISECONDS).callTimeout(timeout, TimeUnit.MILLISECONDS).build()
    val call = client.newCall(request)
    calls[id] = call
    try {
      check(current())
      return call.execute().use { response ->
        check(current() && auth == PressayAuthSnapshot.of(store.readObject(store.authFile)))
        if (!response.isSuccessful) throw Failure(PressayTicketFailureReader.read(response))
        JSONObject(response.body?.string() ?: error("File ticket unavailable"))
      }
    } finally { calls.remove(id, call) }
  }
  class Failure(failure: PressayTicketFailureReader.Failure) : Exception("File recovery unavailable") {
    val action = failure.action
    val code = failure.code
  }

  /** The local recording cannot be recovered: [empty] has no samples; otherwise it is unsealed, cancelled or fails its checksum. */
  class RecordingFailure(val empty: Boolean) : IllegalStateException(if (empty) "Recording empty" else "Recording invalid")
}
