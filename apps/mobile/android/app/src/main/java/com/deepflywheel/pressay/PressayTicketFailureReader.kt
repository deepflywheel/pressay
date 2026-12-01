package com.deepflywheel.pressay

import okhttp3.Response

/** The HTTP response body is read only once and immediately projected as the contract action; the server's natural language is never displayed on the screen. */
object PressayTicketFailureReader {
  data class Failure(val action: PressayClientAction, val code: String?)

  fun read(response: Response): Failure {
    val body = try {
      response.body?.string()
    } catch (_: Throwable) {
      null
    }
    return Failure(PressayHttpFailurePolicy.action(response.code, body), PressayNativeStrings.errorCodeOf(body))
  }

  fun action(response: Response): PressayClientAction = read(response).action
}
