package com.deepflywheel.pressay

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Test

class PressayTicketFailureReaderTest {
  @Test fun 真实HTTP响应保持重auth配额和重试操作() {
    val server = MockWebServer()
    server.start()
    try {
      val cases = listOf(
        Triple(401, "{}", PressayClientAction.REAUTH),
        Triple(429, "{\"code\":\"quota_exhausted\"}", PressayClientAction.WAIT_QUOTA),
        Triple(503, "{\"code\":\"upstream_unavailable\"}", PressayClientAction.RETRY_LATER)
      )
      val client = OkHttpClient()
      for ((status, body, expected) in cases) {
        server.enqueue(MockResponse().setResponseCode(status).setBody(body))
        client.newCall(Request.Builder().url(server.url("/api/v1/speech/runs")).build()).execute().use { response ->
          assertEquals(expected, PressayTicketFailureReader.action(response))
        }
      }
    } finally {
      server.shutdown()
    }
  }
}
