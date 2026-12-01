package com.deepflywheel.pressay

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.browser.customtabs.CustomTabsIntent
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Secret for website login handover PKCE.
 *
 * Hermes does not have Web Crypto: The verifier and flow ID use SecureRandom, and the challenge uses the platform's SHA-256.
 * The encoding is consistent with RFC 7636 S256. Secrets are only stored in the JS memory and not saved in the native environment.
 * `encode` Only for JVM unit testing injection: android.util.Base64 is a stub in the JVM.
 */
object PressayOAuthSecrets {
  data class Proof(val verifier: String, val challenge: String, val flowId: String)

  fun make(random: SecureRandom = SecureRandom(), encode: (ByteArray) -> String = ::base64url): Proof {
    val verifier = randomSecret(random, encode)
    return Proof(verifier, challenge(verifier, encode), randomSecret(random, encode))
  }

  /** BASE64URL(SHA256(ASCII(verifier))), without padding. */
  fun challenge(verifier: String, encode: (ByteArray) -> String = ::base64url): String = encode(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

  /** The 32-byte random number is encoded as a 43-bit base64url, consistent with the server `^[A-Za-z0-9_-]{43}$`. */
  private fun randomSecret(random: SecureRandom, encode: (ByteArray) -> String): String = encode(ByteArray(32).also(random::nextBytes))

  private fun base64url(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
}

/**
 * System Authorization Page: Custom Tabs opens the website login page, and the protocol is sent via singleTask's MainActivity through onNewIntent.
 *
 * Same set of outcomes as iOS – get back jump, user closes (null), system rejects opening (reject).
 * Custom Tabs does not have a close callback: If the user leaves the tab and returns to the foreground without making a callback within the grace period, it is considered that the user has closed the tab.
 * Parsing and comparison of backtracking fragments in JS; only one pending promise exists at the same time, and the new process closes the old one.
 */
class PressayBrowserSignIn(private val context: ReactApplicationContext) : LifecycleEventListener {
  private val main = Handler(Looper.getMainLooper())
  private var pending: Promise? = null
  private var callbackScheme: String? = null
  private var leftApp = false
  private val returnedWithoutCallback = Runnable { settle(null) }

  init {
    context.addLifecycleEventListener(this)
    context.addActivityEventListener(object : BaseActivityEventListener() {
      override fun onNewIntent(intent: Intent) {
        val data = intent.data ?: return
        if (pending == null || data.scheme != callbackScheme || data.host != "auth") return
        settle(intent.dataString)
      }
    })
  }

  fun open(url: String, scheme: String, promise: Promise) {
    main.post {
      settle(null)
      val activity = context.currentActivity
      if (activity == null) {
        promise.reject("browser_sign_in_failed", "no foreground activity")
        return@post
      }
      pending = promise
      callbackScheme = scheme
      leftApp = false
      try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, Uri.parse(url))
      } catch (error: ActivityNotFoundException) {
        pending = null
        promise.reject("browser_sign_in_failed", "no browser available", error)
      }
    }
  }

  override fun onHostPause() {
    if (pending != null) leftApp = true
  }

  override fun onHostResume() {
    // onNewIntent occurs before onResume; the grace period is only for a very small number of devices that resume first and then deliver the intent.
    if (pending != null && leftApp) main.postDelayed(returnedWithoutCallback, RETURN_GRACE_MS)
  }

  override fun onHostDestroy() {}

  private fun settle(callback: String?) {
    main.removeCallbacks(returnedWithoutCallback)
    val promise = pending ?: return
    pending = null
    callbackScheme = null
    leftApp = false
    promise.resolve(callback)
  }

  private companion object {
    const val RETURN_GRACE_MS = 800L
  }
}
