package com.deepflywheel.pressay

import java.util.UUID

/**
 * Continuation of the token key: Fixed according to the source ticket.
 *
 * Retries after response loss (including switching to another location after the provider flow is disconnected) reuse the same requestId, and the server playback is triggered upon success.
 * Switching to the new source ticket marks another continuation, starting anew.
 */
internal class PressayContinuationRequestIds(private val newId: () -> String = { UUID.randomUUID().toString() }) {
  private var current: Pair<String, String>? = null

  @Synchronized
  fun idFor(continuationTicket: String): String {
    current?.takeIf { it.first == continuationTicket }?.let { return it.second }
    return newId().also { current = continuationTicket to it }
  }

  @Synchronized
  fun reset() {
    current = null
  }
}
