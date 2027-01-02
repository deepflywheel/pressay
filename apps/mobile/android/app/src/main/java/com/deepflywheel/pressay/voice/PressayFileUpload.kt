package com.deepflywheel.pressay

import android.content.Context
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/** Fixed provider endpoint, ephemeral token and no response-body diagnostics. */
class PressayFileUpload(private val context: Context) {
  companion object {
    private val calls = ConcurrentHashMap<String, Call>()
  }
  private val http = OkHttpClient.Builder().callTimeout(PressaySpeechFallback.FILE_REQUEST_TIMEOUT_MS, TimeUnit.MILLISECONDS).followRedirects(false).followSslRedirects(false).cache(null).build()
  fun transcribe(id: String, grant: JSONObject, terms: JSONArray, hints: JSONArray, expectedToken: String, current: () -> Boolean = { true }, manual: Boolean = false): String {
    require(grant.getString("provider") == "elevenlabs" && grant.getString("model") == "scribe_v2" && grant.getString("region") == "us")
    val store = PressayStore.forContext(context)
    val auth = PressayAuthSnapshot.of(store.readObject(store.authFile))
    check(auth.ownerId != null && auth.accessToken == expectedToken)
    val recordings = PressayRecordingStore.forContext(context)
    val type = "audio/ogg".toMediaType()
    val audio = recordings.transcriptionBytes(id)?.toRequestBody(type) ?: recordings.audio(id).asRequestBody(type)
    val form = MultipartBody.Builder().setType(MultipartBody.FORM)
      .addFormDataPart("model_id", "scribe_v2")
      .addFormDataPart("file", "recording.ogg", audio)
      .addFormDataPart("webhook", "false").addFormDataPart("diarize", "false")
      .addFormDataPart("tag_audio_events", "false").addFormDataPart("timestamps_granularity", "none")
    val languages = (0 until hints.length()).map { hints.getString(it).lowercase().substringBefore('-') }.distinct()
    if (languages.size == 1 && languages[0].matches(Regex("[a-z]{2,3}"))) form.addFormDataPart("language_code", languages[0])
    (0 until terms.length()).map { terms.getString(it).trim() }.filter { it.isNotBlank() && it.length < 50 && !it.contains(Regex("[<>{}\\[\\]\\\\]")) }.distinct().take(100).forEach { form.addFormDataPart("keyterms", it) }
    val url = okhttp3.HttpUrl.Builder().scheme("https").host("api.elevenlabs.io").addPathSegments("v1/speech-to-text").addQueryParameter("token", grant.getString("credentialSecret")).build()
    check(PressayAuthSnapshot.of(store.readObject(store.authFile)) == auth)
    val client = if (manual) http.newBuilder().callTimeout(0, TimeUnit.MILLISECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build() else http
    val call = client.newCall(Request.Builder().url(url).post(form.build()).build())
    check(calls.putIfAbsent(id, call) == null)
    try {
      check(current())
      return call.execute().use { response ->
        check(PressayAuthSnapshot.of(store.readObject(store.authFile)) == auth)
        if (!response.isSuccessful) throw FileUploadFailure(if (response.code in listOf(400, 401, 403, 413, 415, 422, 429)) "rejected" else "unknown",
          status = response.code, category = when(response.code) {
            429 -> "rate_limited"
            401, 403 -> "authentication"
            413, 415, 422 -> "invalid_audio"
            in 500..599 -> "provider_unavailable"
            else -> "rejected"
          })
        val result = JSONObject(response.body?.string() ?: error("File result unavailable"))
        check(result.has("text") && result.get("text") is String)
        result.getString("text")
      }
    } catch (error: Throwable) {
      if (error is FileUploadFailure) throw error
      // The call budget ran out (OkHttp callTimeout / socket timeout): kept apart for the run's file ASR diagnostics.
      // The outcome stays "unknown" for the host app's contract; only the run's file ASR diagnostics read the flag.
      throw FileUploadFailure("unknown", timedOut = error is java.io.InterruptedIOException && !call.isCanceled(),
        category = when {
          call.isCanceled() -> "cancelled"
          error is java.net.UnknownHostException -> "dns"
          error is java.net.ConnectException -> "connect"
          error is javax.net.ssl.SSLException -> "tls"
          error is java.io.InterruptedIOException -> "timeout"
          error is java.io.IOException -> "offline"
          error is org.json.JSONException || error is IllegalStateException -> "invalid_response"
          else -> "unknown"
        })
    } finally {
      calls.remove(id, call)
    }
  }

  /**
   * Feedback with attached recording: The audio.ogg file is PUT to a one-time address issued by the server.
   * Only accepts HTTPS; Content-Type should be fixed as audio/ogg, and Content-Length should be the file size, which must be equal to the declared byte count.
   * No Authorization, no redirection, log not included for URLs and response bodies.
   */
  fun putFeedbackAudio(id: String, url: String, bytes: Long, expectedToken: String) {
    val target = url.toHttpUrl()
    require(target.isHttps)
    val store = PressayStore.forContext(context)
    val auth = PressayAuthSnapshot.of(store.readObject(store.authFile))
    check(auth.ownerId != null && auth.accessToken == expectedToken)
    val data = PressayRecordingStore.forContext(context).feedbackAudio(id)
    check(data.size.toLong() == bytes && PressayAuthSnapshot.of(store.readObject(store.authFile)) == auth)
    val call = http.newCall(Request.Builder().url(target).put(data.toRequestBody("audio/ogg".toMediaType())).build())
    val key = feedbackKey(id)
    check(calls.putIfAbsent(key, call) == null)
    try {
      call.execute().use { response ->
        check(PressayAuthSnapshot.of(store.readObject(store.authFile)) == auth)
        check(response.isSuccessful)
      }
    } finally {
      calls.remove(key, call)
    }
  }

  /** Feedback includes one recording and one file identification, each occupying one upload slot in transit; when the account changes, cancelAll will be canceled as well. */
  fun feedbackKey(id: String) = "feedback:$id"
  fun cancel(id: String) {
    calls.remove(id)?.cancel()
  }
  fun cancelAll() {
    calls.values.forEach { it.cancel() }
    calls.clear()
  }
  /** [timedOut]: the provider request ran out of its call budget without an answer. */
  class FileUploadFailure(val outcome: String, val timedOut: Boolean = false, val status: Int? = null, val category: String = "unknown") : Exception("File transcription unavailable")
}
