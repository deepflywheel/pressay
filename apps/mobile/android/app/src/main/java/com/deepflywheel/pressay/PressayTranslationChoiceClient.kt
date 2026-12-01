package com.deepflywheel.pressay

import android.content.Context
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * After confirmation of translation, the selected language will be recorded as the last choice of the account:
 * IME sends `PATCH /api/v1/me/preferences` directly, with only `lastTranslationLanguage` (or me API).
 * One request at a time, no retries. For 401, 409, or network connection issues, the request will be silently abandoned, without affecting the execution of the script. Responses are not saved to disk.
 * The account file is only written by the host app, and will be retrieved by the host app next time it pulls the account.
 */
class PressayTranslationChoiceClient(private val context: Context) {
  private val store = PressayStore.forContext(context)
  private val http = OkHttpClient.Builder().addInterceptor(PressayVersionPolicy.interceptor(context))
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    .build()

  /**
   * `expectedOwnerId` is the owner captured by this run (ownership network exit gate): before exiting the network, from the same instance
   * `auth.json` Comparing the snapshot owner with the token, if the account has changed, it will be abandoned, and the selection will not be recorded to another account.
   */
  fun remember(expectedOwnerId: String?, language: String) {
    thread(name = "pressay-translation-choice", isDaemon = true) {
      try {
        val auth = store.authSnapshot()
        val accessToken = auth.accessToken ?: return@thread
        if (!PressayOutboundOwnerGate.allows(expectedOwnerId, auth.ownerId)) return@thread
        val request = Request.Builder()
          .url("${PressayMobileRuntimeModule.apiBaseUrl(context)}/api/v1/me/preferences")
          .header("Authorization", "Bearer $accessToken")
          .header("Accept", "application/json")
          // The version self-prefix is consistent with that of the host app.
          .header("X-DF-Client", PressayVersionPolicy.header)
          .patch(PressayWirePayloads.lastTranslationLanguage(language).toString().toRequestBody(JSON))
          .build()
        http.newCall(request).execute().use { response ->
          if (!response.isSuccessful) PressayDevLog.w(TAG) { "last translation language not saved: ${response.code}" }
        }
      } catch (error: Throwable) {
        PressayDevLog.w(TAG) { "last translation language not saved: ${error.javaClass.simpleName}" }
      }
    }
  }

  private companion object {
    const val TAG = "PressayTranslationChoice"
    val JSON = "application/json; charset=utf-8".toMediaType()
  }
}
