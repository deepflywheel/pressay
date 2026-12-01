package com.deepflywheel.pressay

import java.io.IOException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayRewriteCancellationTest {
  @Test
  fun 取消前绑定防止请求() {
    val pending = PressayRewriteClient.PendingRewrite()
    pending.cancel()
    val call = OkHttpClient().newCall(Request.Builder().url("http://localhost/").build())

    assertFalse(pending.bind(call))
    assertFalse(call.isExecuted())
    assertTrue(pending.cancelled)
  }

  @Test
  fun 取消阻断在途HTTP请求() {
    MockWebServer().use { server ->
      server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
      val pending = PressayRewriteClient.PendingRewrite()
      val call = OkHttpClient().newCall(Request.Builder().url(server.url("/api/v1/commands")).build())
      assertTrue(pending.bind(call))
      val result = FutureTask {
        try {
          call.execute().close()
          false
        } catch (_: IOException) {
          call.isCanceled()
        }
      }
      Thread(result).apply {
        isDaemon = true
        start()
      }
      try {
        assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
        pending.cancel()
        assertTrue(result.get(5, TimeUnit.SECONDS))
      } finally {
        pending.cancel()
      }
    }
  }
}
