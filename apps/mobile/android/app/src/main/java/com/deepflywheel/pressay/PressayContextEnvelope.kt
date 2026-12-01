package com.deepflywheel.pressay

import androidx.annotation.Keep
import org.json.JSONObject

@Keep
internal object PressayContextEnvelope {
  private val loaded = runCatching { System.loadLibrary("pressaycontext") }.isSuccess
  private external fun seal(publicKey: String, json: ByteArray): String?

  fun encrypt(captured: JSONObject, publicKey: String?): JSONObject? {
    if (!loaded || publicKey.isNullOrBlank()) return null
    return runCatching { seal(publicKey, captured.toString().toByteArray(Charsets.UTF_8))?.let(::JSONObject) }.getOrNull()
  }
}
