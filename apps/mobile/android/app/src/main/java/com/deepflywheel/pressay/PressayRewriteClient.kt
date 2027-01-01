package com.deepflywheel.pressay

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * Command Mode: The frozen selection when the "Help Me Write" key is pressed (optional) + stable transcription command → writing request at /api/v1/commands
 * (Full return in one request) → Main Text and Delivery Intent. Adjacent text is read-only; if it fails, it will result in an HTTP error body. The selection area remains unchanged, and the error message will be provided by the caller.
 */
class PressayRewriteClient(private val context: Context) {
  internal class PendingRewrite {
    @Volatile var cancelled = false
      private set
    private var call: Call? = null

    @Synchronized
    fun bind(call: Call): Boolean {
      if (cancelled) return false
      this.call = call
      return true
    }

    @Synchronized
    fun cancel() {
      cancelled = true
      call?.cancel()
      call = null
    }
  }

  /** A failure with its contract action and copy; other anomalies (unreadable or malformed answers) are categorized as "retained as original." */
  private class RewriteFailure(
    message: String,
    val action: PressayClientAction,
    val kind: PressayVoiceOutcome.FailureKind = PressayVoiceOutcome.FailureKind.forAction(action, command = true)
  ) : IllegalStateException(message)

  private val store = PressayStore.forContext(context)
  private val nativeStrings = PressayNativeStrings(context)
  private val networkState: PressayNetworkState = AndroidPressayNetworkState(context)
  private val http = OkHttpClient.Builder().addInterceptor(PressayVersionPolicy.interceptor(context))
    .connectTimeout(10, TimeUnit.SECONDS)
    // One wait limit for the whole call, shared by every client and above the server execution hard limit.
    .callTimeout(PressayCommandLimits.REQUEST_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    .build()
  private val main = Handler(Looper.getMainLooper())

  /**
   * The successful callback returns the `wordCount` and `delivery` of the response body: The number of characters in the history row comes only from the run result metadata.
   * The delivery intent is left to the caller to determine and write back (`PressayCommandModePolicy.delivery`); `selection` is an empty string when no selection is made.
   *
   * `expectedOwnerId` is the text owner captured by the caller when initiated (ownership network gate):
   * Before the worker thread exits the network, it compares the owner and token from the same `auth.json` snapshot. If the account has changed, the request is abandoned.
   * The selection, instructions, and dictionary all do not go out of the network; the caller gracefully concludes with the same capture value on the callback side.
   */
  internal fun rewriteSelection(
    expectedOwnerId: String?,
    selection: String,
    instruction: String,
    writingContext: Map<String, String> = emptyMap(),
    onSuccess: (String, Int, PressayCommandDelivery) -> Unit,
    onFailure: (String, PressayVoiceOutcome.Recovery, PressayRunFailure) -> Unit
  ): PendingRewrite {
    val pending = PendingRewrite()
    val requestId = java.util.UUID.randomUUID().toString()
    thread(name = "pressay-rewrite", isDaemon = true) {
      try {
        if (pending.cancelled) return@thread
        // Comparison and credential retrieval from the same origin before exiting the network: owner and token are from this snapshot, not read separately.
        val auth = store.authSnapshot()
        val accessToken = auth.accessToken
          ?: throw RewriteFailure(nativeStrings.get(R.string.error_session_expired_open_app), PressayClientAction.REAUTH)
        if (!PressayOutboundOwnerGate.allows(expectedOwnerId, auth.ownerId)) {
          throw IllegalStateException(nativeStrings.get(R.string.error_operation_kept_original))
        }
        if (!store.hasDataSendingConsent(auth.ownerId)) {
          throw RewriteFailure(nativeStrings.get(R.string.error_data_sending_consent_required), PressayClientAction.REAUTH)
        }
        // The selection limit is checked before leaving the network: the material is never sent or truncated.
        if (selection.length > PressayCommandLimits.TEXT_MAX_LENGTH) {
          throw IllegalStateException(nativeStrings.get(R.string.error_operation_kept_original))
        }
        val response = try {
          execute(pending, auth.ownerId, accessToken, requestId, selection, instruction, writingContext)
        } catch (io: IOException) {
          if (pending.cancelled) return@thread
          // No answer: without a validated network it is a network problem, otherwise (timeout, refused, reset)
          // a service failure (`PressayConnectionFailurePolicy`, the same rule as dictation).
          throw when (PressayConnectionFailurePolicy.classify(networkState.isValidatedOnline())) {
            PressayConnectionFailureKind.NETWORK ->
              RewriteFailure(nativeStrings.get(R.string.error_network_unavailable), PressayClientAction.RETRY_LATER, PressayVoiceOutcome.FailureKind.NETWORK)

            PressayConnectionFailureKind.SERVICE ->
              RewriteFailure(nativeStrings.forAction(PressayClientAction.RETRY_LATER), PressayClientAction.RETRY_LATER,
                if (io is java.net.SocketTimeoutException) PressayVoiceOutcome.FailureKind.TIMEOUT else PressayVoiceOutcome.FailureKind.SERVICE)
          }
        }
        if (response == null) {
          if (pending.cancelled) return@thread
          // The shared interceptor has already invalidated the matching session.
          throw RewriteFailure(nativeStrings.get(R.string.error_session_expired_open_app), PressayClientAction.REAUTH)
        }
        main.post { if (!pending.cancelled) onSuccess(response.text, response.wordCount, response.delivery) }
      } catch (error: Throwable) {
        if (pending.cancelled) return@thread
        val message = (error as? RewriteFailure)?.message ?: nativeStrings.get(R.string.error_operation_kept_original)
        val recovery = (error as? RewriteFailure)?.action?.let(PressayNotificationRecovery::forAction) ?: PressayVoiceOutcome.Recovery.NONE
        main.post { if (!pending.cancelled) onFailure(message, recovery, (error as? RewriteFailure)?.kind?.reason ?: PressayRunFailure.COMMAND_FAILED) }
      }
    }
    return pending
  }

  internal data class RewriteResult(val text: String, val wordCount: Int, val delivery: PressayCommandDelivery)

  /** 401 returns null; other failures throw an error directly. The dictionary and preferences only use the `owner` from the online snapshot, not the current reading. */
  private fun execute(
    pending: PendingRewrite,
    ownerId: String?,
    accessToken: String,
    requestId: String,
    selection: String,
    instruction: String,
    writingContext: Map<String, String>
  ): RewriteResult? {
    val baseUrl = PressayMobileRuntimeModule.apiBaseUrl(context)
    // Extended read-only derivative: Injection vocabulary written by the host app; each item is in the form of `{word, heardAs}`.
    // `COMMAND_BODY`: `text` is the selection area that freezes when pressed (empty string if there is no selection).
    // `instruction` is a stable transcription; no cursor is displayed at the anchor point—the selection does not have an explicit cursor.
    val body = PressayWirePayloads.command(
      requestId = requestId,
      text = selection,
      context = writingContext,
      instruction = instruction,
      displayLocale = store.displayLocale(),
      vocabulary = ownerId?.let { store.vocabularyWithLearned(it) } ?: JSONArray()
    )
    val request = Request.Builder()
      .url("$baseUrl/api/v1/commands")
      .header("Authorization", "Bearer $accessToken")
      .header("Accept", "application/json")
      .post(body.toString().toRequestBody(JSON))
      .build()
    val call = http.newCall(request)
    if (!pending.bind(call)) return null
    call.execute().use { response ->
      if (response.code == 401) return null
      if (!response.isSuccessful) {
        // HTTP Rejection: Error Body Code → Contract Action → Copy; The message indicates that the server cannot diagnose the issue.
        val body = try {
          response.body?.string()
        } catch (_: Throwable) {
          null
        }
        val action = PressayClientAction.forCode(PressayNativeStrings.errorCodeOf(body))
        throw RewriteFailure(nativeStrings.forAction(action), action, PressayVoiceOutcome.FailureKind.forAction(action, response.code, command = true))
      }
      return parseResult(response.body?.string(), requestId, selection)
        ?: throw IllegalStateException(nativeStrings.get(R.string.error_operation_kept_original))
    }
  }

  companion object {
    private val JSON = "application/json; charset=utf-8".toMediaType()

    /**
     * Strict reading of a successful `COMMAND_RESULT`, the same rules as the shared schema on desktop and iOS:
     * the echoed `requestId`, a non-blank `text`, a non-negative integer `wordCount`, and a writing `delivery` that
     * fits the frozen selection (no selection only allows insert). Anything else is rejected and never reaches the host.
     */
    internal fun parseResult(body: String?, requestId: String, selection: String): RewriteResult? {
      val payload = try {
        JSONObject(body ?: return null)
      } catch (_: Throwable) {
        return null
      }
      if (payload.opt("requestId") != requestId) return null
      val text = payload.opt("text") as? String ?: return null
      if (text.isBlank()) return null
      val wordCount = when (val value = payload.opt("wordCount")) {
        is Int -> value
        is Long -> value.takeIf { it <= Int.MAX_VALUE }?.toInt()
        else -> null
      }?.takeIf { it >= 0 } ?: return null
      val delivery = PressayCommandModePolicy.delivery(payload.opt("delivery") as? String, selection) ?: return null
      return RewriteResult(text, wordCount, delivery)
    }
  }
}
