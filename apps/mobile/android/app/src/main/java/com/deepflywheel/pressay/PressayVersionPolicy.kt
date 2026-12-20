package com.deepflywheel.pressay

import android.content.Context
import android.net.Uri
import java.io.IOException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject

/** The host app and IME use the same build channel, device-level shutdown time, and blocking status. */
object PressayVersionPolicy {
  val kind = if (BuildConfig.DISTRIBUTION_CHANNEL == "play") "pressay-android-play" else "pressay-android-direct"
  val version = BuildConfig.VERSION_NAME.removeSuffix("-dev").removeSuffix("-qa")
  val header = "$kind/$version"
  val download = if (BuildConfig.DISTRIBUTION_CHANNEL == "play") {
    "https://play.google.com/store/apps/details?id=com.deepflywheel.pressay"
  } else {
    "https://pressay.ai/en/download/"
  }
  private val http = OkHttpClient()
  private val number = Regex("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)")
  private var current: Call? = null
  private val pending = mutableListOf<(JSONObject?) -> Unit>()
  private val listeners = java.util.concurrent.CopyOnWriteArraySet<(String) -> Unit>()
  fun observe(listener: (String) -> Unit) {
    listeners.add(listener)
  }
  fun remove(listener: (String) -> Unit) {
    listeners.remove(listener)
  }
  private fun preferences(context: Context) = context.getSharedPreferences("client-policy", Context.MODE_PRIVATE)
  private val empty = """{"blocked":false,"policy":null,"dismissedAt":null}"""
  fun cached(context: Context): String {
    val persisted = preferences(context).getString("snapshot", null) ?: return empty
    val snapshot = runCatching { JSONObject(persisted) }.getOrNull() ?: return empty
    val previousUrl = snapshot.optJSONObject("policy")?.optString("downloadUrl")
    if (previousUrl == null || previousUrl == download) return persisted
    // When covering another channel with the same package name, rechecking is required. The known business interruption will continue until confirmed on the new channel.
    return JSONObject(empty).put("blocked", snapshot.optBoolean("blocked")).toString()
  }
  private fun state(context: Context) = JSONObject(cached(context))
  fun blocked(context: Context) = state(context).optBoolean("blocked")
  private fun save(context: Context, next: JSONObject) {
    val json = next.toString()
    preferences(context).edit().putString("snapshot", json).apply()
    listeners.forEach { it(json) }
  }

  @Synchronized fun dismiss(context: Context) {
    val snapshot = state(context)
    if (!snapshot.optBoolean("blocked") && snapshot.optJSONObject("policy")?.optString("status") == "deprecated") {
      save(context, snapshot.put("dismissedAt", System.currentTimeMillis()))
    }
  }

  /** The host app and IME in the same process share the ruling. 403: Old requests are invalidated, and existing waiters receive the results of new requests. */
  @Synchronized fun check(context: Context, reason: String = "auto", observed: (JSONObject?) -> Unit = {}) {
    val snapshot = state(context)
    if (reason == "rejected") {
      save(context, snapshot.put("blocked", true).put("dismissedAt", JSONObject.NULL))
      current?.cancel()
    } else if (reason == "auto" && !snapshot.optBoolean("blocked") && !snapshot.isNull("dismissedAt") &&
      System.currentTimeMillis() - snapshot.getLong("dismissedAt") < 86_400_000L
    ) {
      observed(null)
      return
    }
    pending.add(observed)
    if (reason != "rejected" && current != null) return
    val request = Request.Builder().url(PressayMobileRuntimeModule.apiBaseUrl(context) + "/api/client-policy")
      .header("X-DF-Client", header).build()
    val call = http.newCall(request)
    current = call
    call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) = finish(context, call, null)
      override fun onResponse(call: Call, response: Response) {
        val policy = response.use {
          if (!it.isSuccessful) null else runCatching { JSONObject(it.body?.string().orEmpty()) }.getOrNull()
        }
        finish(context, call, policy)
      }
    })
  }

  internal fun validLines(policy: JSONObject): Boolean {
    val minimum = policy.optString("minimumVersion")
    val recommended = policy.optString("recommendedVersion")
    if (!number.matches(minimum) || !number.matches(recommended)) return false
    val upper = recommended.split('.')
    for ((index, lower) in minimum.split('.').withIndex()) {
      if (lower.length != upper[index].length) return lower.length < upper[index].length
      if (lower != upper[index]) return lower < upper[index]
    }
    return true
  }

  @Synchronized private fun finish(context: Context, call: Call, candidate: JSONObject?) {
    if (current !== call) return
    current = null
    val policy = candidate?.takeIf {
      it.optString("downloadUrl") == download && validLines(it) && it.optString("status") in setOf("supported", "deprecated", "unsupported")
    }
    if (policy != null) {
      val blocked = policy.getString("status") == "unsupported"
      val next = state(context).put("policy", policy).put("blocked", blocked)
      if (blocked || System.currentTimeMillis() - next.optLong("dismissedAt") >= 86_400_000L) next.put("dismissedAt", JSONObject.NULL)
      save(context, next)
    }
    val completed = pending.toList()
    pending.clear()
    completed.forEach { it(policy) }
  }

  private val invalidations = java.util.concurrent.CopyOnWriteArraySet<() -> Unit>()
  fun notifySessionChanged() {
    invalidations.forEach { it() }
  }
  fun observeInvalidations(listener: () -> Unit) {
    invalidations.add(listener)
  }
  fun removeInvalidations(listener: () -> Unit) {
    invalidations.remove(listener)
  }

  internal fun rejectSession(store: PressayStore, status: Int, authorization: String?, deletionReceipt: String? = null): Boolean {
    if (status != 401 || authorization == null || !authorization.startsWith("Bearer ")) return false
    val token = authorization.removePrefix("Bearer ")
    return token.isNotBlank() && store.invalidateSession(token, deleted = deletionReceipt == "1")
  }

  /** The upstream voice provider and object storage requests do not carry the client identity of Pressay. */
  fun interceptor(context: Context) = Interceptor { chain ->
    val request = chain.request()
    val base = Uri.parse(PressayMobileRuntimeModule.apiBaseUrl(context))
    val url = request.url
    if (url.scheme != base.scheme || url.host != base.host || url.port != (
        if (base.port >= 0) {
          base.port
        } else if (base.scheme == "https") {
          443
        } else {
          80
        }
        ) ||
      !(url.encodedPath.startsWith("/api/") || url.encodedPath.startsWith("/ws/speech/runs/"))
    ) {
      return@Interceptor chain.proceed(request)
    }
    if (blocked(context)) {
      return@Interceptor Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1)
        .code(403).message("Update required").body("""{"code":"client_unsupported","message":"Update required"}""".toResponseBody("application/json".toMediaType())).build()
    }
    val response = chain.proceed(request.newBuilder().header("X-DF-Client", header).build())
    if (response.code == 401 && response.request.url == request.url) {
      synchronized(PressayStore.AUTH_LOCK) {
        if (rejectSession(
            PressayStore.forContext(context),
            response.code,
            request.header("Authorization"),
            response.header("X-Pressay-Account-Deleted")
          )
        ) {
          PressayMobileRuntimeModule.stopAccountTasks(context)
          notifySessionChanged()
        }
      }
    }
    if (response.code == 403 && runCatching { JSONObject(response.peekBody(8192).string()).optString("code") }.getOrNull() == "client_unsupported") {
      check(context, "rejected")
    }
    response
  }
}
