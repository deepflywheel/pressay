package com.deepflywheel.pressay

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * After the direct observation window is completed, the written text, window snapshot, and the end of the full text and current application are handed over.
 * /api/v1/dictionary/candidates, one request, no retries.
 * Failure only teaches this one time: no prompts, no queueing.
 */
class PressayLexemeClient(private val context: Context) {
  data class Candidate(val word: String, val heardAs: String)

  private val store = PressayStore.forContext(context)
  private val http = OkHttpClient.Builder().addInterceptor(PressayVersionPolicy.interceptor(context))
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .build()
  private val main = Handler(Looper.getMainLooper())

  /**
   * `expectedOwnerId` is the text owner captured during windowing (ownership is the net outlet gate): Before leaving the net, from the same time
   * `auth.json` Comparing the snapshot owner with the token, if the account has changed, it will be abandoned, and the main content will not be published online.
   */
  fun judge(
    expectedOwnerId: String?,
    observation: PressayDictionaryObservation,
    applicationName: String?,
    applicationIdentifier: String?,
    onSuccess: (List<Candidate>) -> Unit,
    onFailure: () -> Unit
  ) {
    val requestId = java.util.UUID.randomUUID().toString()
    thread(name = "pressay-lexeme", isDaemon = true) {
      try {
        val auth = store.authSnapshot()
        val accessToken = auth.accessToken ?: throw IllegalStateException("signed_out")
        if (!PressayOutboundOwnerGate.allows(expectedOwnerId, auth.ownerId)) throw IllegalStateException("owner_changed")
        if (!store.hasDataSendingConsent(auth.ownerId)) return@thread
        val body = PressayWirePayloads.dictionaryCandidates(
          requestId = requestId,
          insertedText = observation.insertedText,
          fullFieldBefore = observation.fullFieldBefore,
          fullFieldAfter = observation.lastContent,
          applicationName = applicationName,
          applicationIdentifier = applicationIdentifier
        )
        val request = Request.Builder()
          .url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/dictionary/candidates")
          .header("Authorization", "Bearer $accessToken")
          .header("Accept", "application/json")
          .post(body.toString().toRequestBody(JSON))
          .build()
        val candidates = http.newCall(request).execute().use { response ->
          if (!response.isSuccessful) throw IllegalStateException("http_${response.code}")
          val payload = JSONObject(response.body?.string() ?: "{}")
          val raw = payload.optJSONArray("candidates") ?: throw IllegalStateException("malformed")
          (0 until raw.length()).mapNotNull { index ->
            val item = raw.optJSONObject(index) ?: return@mapNotNull null
            val word = item.optString("word").trim()
            val heardAs = item.optString("heardAs").trim()
            if (word.isEmpty() || heardAs.isEmpty()) null else Candidate(word, heardAs)
          }
        }
        main.post { onSuccess(candidates) }
      } catch (_: Throwable) {
        main.post { onFailure() }
      }
    }
  }

  private companion object {
    val JSON = "application/json; charset=utf-8".toMediaType()
  }
}
