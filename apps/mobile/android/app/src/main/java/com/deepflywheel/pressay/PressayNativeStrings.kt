package com.deepflywheel.pressay

import android.content.Context
import android.content.res.Configuration
import androidx.annotation.StringRes
import java.util.Locale
import org.json.JSONObject

/** The native keyboard follows Pressay's interface language, rather than guessing the host app or system language. */
class PressayNativeStrings(private val context: Context) {
  private fun localeTag(): String = PressayStore.forContext(context).displayLocale()

  fun get(@StringRes id: Int, vararg args: Any): String {
    val locale = Locale.forLanguageTag(localeTag())
    val configuration = Configuration(context.resources.configuration).apply { setLocale(locale) }
    return context.createConfigurationContext(configuration).resources.getString(id, *args)
  }

  /** User-visible errors only select local resources based on stable error codes, never transmitting server-side natural language directly. */
  fun serverOrFallback(@Suppress("UNUSED_PARAMETER") message: String, fallback: String): String = fallback

  /**
   * Act according to the contract: The client acts based on the action branch, not the code branch.
   * The keyboard cannot log in or manage the subscription on its own; even after delivery, it only reads /v1/me to determine if the subscription has been exceeded.
   * The recovery actions for REAUTH and WAIT_QUOTA still must point to the host app.
   */
  fun forAction(action: PressayClientAction, code: String? = null): String = when (action) {
    PressayClientAction.REAUTH -> get(R.string.error_session_expired_open_app)

    PressayClientAction.WAIT_QUOTA -> get(R.string.error_quota_exhausted_open_app)

    PressayClientAction.RETRY_LATER -> when (code) {
      "rate_limited" -> get(R.string.error_rate_limited)
      "upstream_unavailable", "internal_error" -> get(R.string.error_voice_service_retry)
      else -> get(R.string.error_retry_later)
    }

    PressayClientAction.REREAD_THEN_RETRY -> get(R.string.error_reread_then_retry)

    PressayClientAction.FIX_INPUT -> get(R.string.error_fix_input)

    PressayClientAction.RESTART_FLOW -> get(R.string.error_restart_flow)

    PressayClientAction.REPORT_DEFECT -> get(R.string.error_report_defect)

    PressayClientAction.GIVE_UP -> get(R.string.error_give_up)

    PressayClientAction.UPDATE_CLIENT -> get(R.string.error_update_client)
  }

  /** API error body (`API_ERROR_RESPONSE`) → code → action → copywriting; if it is not in JSON format or has no code, it will be treated as an unknown code. */
  fun forErrorBody(body: String?): String = forAction(PressayClientAction.forCode(errorCodeOf(body)))

  companion object {
    /** Read-only `code`; `message` is a server-side diagnostic, never displayed on the screen. */
    fun errorCodeOf(body: String?): String? = try {
      JSONObject(body ?: "{}").optString("code").ifBlank { null }
    } catch (_: Throwable) {
      null
    }
  }
}
