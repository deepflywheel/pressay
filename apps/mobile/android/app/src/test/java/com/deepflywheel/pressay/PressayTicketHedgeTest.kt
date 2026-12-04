package com.deepflywheel.pressay

import java.io.IOException
import java.io.InterruptedIOException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Test

class PressayTicketHedgeTest {
  private class Rejected : IllegalStateException("rejected")

  @Test fun 共享生成的票据预算() {
    assertEquals(10_000L, PressaySpeechTicket.TIMEOUT_MS)
    assertEquals(2_500L, PressaySpeechTicket.HEDGE_DELAY_MS)
    assertEquals(3L, PressaySpeechTicket.MAX_ATTEMPTS)
  }

  @Test fun 无应答时按延迟对冲首个应答胜出并取消其余() {
    val stuck = CountDownLatch(1)
    val cancelled = AtomicInteger()
    val started = Collections.synchronizedList(mutableListOf<Int>())
    val result = PressayTicketHedge.run(
      send = { attempt ->
        started += attempt.index
        attempt.onCancel { cancelled.incrementAndGet(); stuck.countDown() }
        if (attempt.index == 0) {
          stuck.await(5, TimeUnit.SECONDS)
          throw IOException("Canceled")
        }
        "ticket-${attempt.index}"
      },
      timeoutMs = 5_000,
      hedgeDelayMs = 300
    )
    assertEquals("ticket-1", result)
    assertEquals(listOf(0, 1), started.toList().sorted())
    assertTrue("the stuck attempt is cancelled once the hedge wins", stuck.await(1, TimeUnit.SECONDS))
    assertTrue(cancelled.get() >= 1)
  }

  @Test fun 传输失败立即发起下一次全部失败返回最后一次() {
    val attempts = AtomicInteger()
    val startedAt = System.nanoTime()
    val error = assertThrows(IOException::class.java) {
      PressayTicketHedge.run<String>(
        send = { attempt -> attempts.incrementAndGet(); throw IOException("refused-${attempt.index}") },
        timeoutMs = 5_000,
        hedgeDelayMs = 2_000
      )
    }
    assertEquals(3, attempts.get())
    assertEquals("refused-2", error.message)
    // Fail fast: no attempt waited out the hedge delay, so a definitive "no ticket" is known right away.
    assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt) < 1_000)
  }

  @Test fun 服务器判定立即落定不再重试() {
    val attempts = AtomicInteger()
    assertThrows(Rejected::class.java) {
      PressayTicketHedge.run<String>(
        send = { attempts.incrementAndGet(); throw Rejected() },
        timeoutMs = 5_000,
        hedgeDelayMs = 10
      )
    }
    Thread.sleep(50)
    assertEquals(1, attempts.get())
  }

  @Test fun 所有尝试共享一份预算() {
    var clock = 0L
    val timeouts = mutableListOf<Long>()
    val error = assertThrows(InterruptedIOException::class.java) {
      PressayTicketHedge.run<String>(
        send = { attempt ->
          timeouts += attempt.timeoutMs
          clock += 4_000
          throw InterruptedIOException("timeout")
        },
        timeoutMs = 10_000,
        hedgeDelayMs = 2_500,
        now = { clock },
        launch = { it.run() }
      )
    }
    assertEquals("timeout", error.message)
    // 10 s from the first send: 10 s, then 6 s, then 2 s left.
    assertEquals(listOf(10_000L, 6_000L, 2_000L), timeouts)
  }

  @Test fun 对冲成功后报告尝试次数与等待时长() {
    var clock = 0L
    val stats = mutableListOf<PressayTicketHedge.Stats>()
    val result = PressayTicketHedge.run(
      send = { attempt ->
        clock += 1_200
        if (attempt.index == 0) throw IOException("reset")
        "ticket-${attempt.index}"
      },
      timeoutMs = 10_000,
      hedgeDelayMs = 2_500,
      now = { clock },
      launch = { it.run() },
      onSettled = { stats += it }
    )
    assertEquals("ticket-1", result)
    assertEquals(listOf(PressayTicketHedge.Stats(attempts = 2, elapsedMs = 2_400)), stats)
  }

  @Test fun 全部传输失败仍报告尝试次数与等待时长() {
    var clock = 0L
    val stats = mutableListOf<PressayTicketHedge.Stats>()
    assertThrows(InterruptedIOException::class.java) {
      PressayTicketHedge.run<String>(
        send = { clock += 3_000; throw InterruptedIOException("timeout") },
        timeoutMs = 10_000,
        now = { clock },
        launch = { it.run() },
        onSettled = { stats += it }
      )
    }
    assertEquals(listOf(PressayTicketHedge.Stats(attempts = 3, elapsedMs = 9_000)), stats)
  }

  @Test fun 服务器判定落定时报告单次尝试() {
    val stats = mutableListOf<PressayTicketHedge.Stats>()
    assertThrows(Rejected::class.java) {
      PressayTicketHedge.run<String>(
        send = { throw Rejected() },
        now = { 0L },
        launch = { it.run() },
        onSettled = { stats += it }
      )
    }
    assertEquals(listOf(PressayTicketHedge.Stats(attempts = 1, elapsedMs = 0)), stats)
  }

  @Test fun 预算用尽后不再发起() {
    var clock = 0L
    val attempts = AtomicInteger()
    assertThrows(IOException::class.java) {
      PressayTicketHedge.run<String>(
        send = { attempts.incrementAndGet(); clock += 10_000; throw IOException("reset") },
        timeoutMs = 10_000,
        now = { clock },
        launch = { it.run() }
      )
    }
    assertEquals(1, attempts.get())
  }

  @Test fun 调用方放弃时取消在途尝试且不再对冲() {
    val gate = CountDownLatch(1)
    val attempts = AtomicInteger()
    val abandoned = java.util.concurrent.atomic.AtomicBoolean(false)
    val error = assertThrows(IOException::class.java) {
      PressayTicketHedge.run<String>(
        send = { attempt ->
          attempts.incrementAndGet()
          attempt.onCancel { gate.countDown() }
          abandoned.set(true)
          gate.await(5, TimeUnit.SECONDS)
          throw IOException("Canceled")
        },
        abandoned = { abandoned.get() },
        timeoutMs = 5_000,
        hedgeDelayMs = 1_000
      )
    }
    assertEquals("Canceled", error.message)
    assertEquals(1, attempts.get())
  }

  @Test fun 对冲尝试使用独立连接池() {
    val base = OkHttpClient()
    assertSame(base.connectionPool, PressayTicketHedge.clientFor(base, 0, 10_000).connectionPool)
    val hedged = PressayTicketHedge.clientFor(base, 1, 7_500)
    assertNotSame(base.connectionPool, hedged.connectionPool)
    assertEquals(7_500L, hedged.callTimeoutMillis.toLong())
    assertEquals(7_500L, hedged.readTimeoutMillis.toLong())
    assertNotSame(hedged.connectionPool, PressayTicketHedge.clientFor(base, 2, 5_000).connectionPool)
  }

  @Test fun 卡住的连接由新连接上的同一请求补上() {
    MockWebServer().use { server ->
      server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
      server.enqueue(MockResponse().setBody("{\"ticket\":\"t\"}"))
      server.start()
      val body = "{\"requestId\":\"same-id\"}"
      val request = Request.Builder().url(server.url("/api/v1/speech/runs"))
        .post(body.toRequestBody("application/json".toMediaType())).build()
      var stats: PressayTicketHedge.Stats? = null
      val result = PressayTicketHedge.execute(
        OkHttpClient(), request, timeoutMs = 5_000, hedgeDelayMs = 200, onSettled = { stats = it }
      ) { response ->
        assertTrue(response.isSuccessful)
        response.body!!.string()
      }
      assertEquals("{\"ticket\":\"t\"}", result)
      assertEquals(2L, server.requestCount.toLong())
      assertEquals(2, stats!!.attempts)
      assertTrue("waited at least the hedge delay", stats!!.elapsedMs >= 200)
      val first = server.takeRequest(1, TimeUnit.SECONDS)!!
      val second = server.takeRequest(1, TimeUnit.SECONDS)!!
      assertEquals(body, first.body.readUtf8())
      assertEquals(body, second.body.readUtf8())
      // The hedge did not queue behind the stuck exchange: it is the first request on its own connection.
      assertEquals(0L, second.sequenceNumber.toLong())
    }
  }

  @Test fun HTTP拒绝在任一尝试上都落定() {
    MockWebServer().use { server ->
      server.enqueue(MockResponse().setResponseCode(429).setBody("{\"code\":\"rate_limited\"}"))
      server.start()
      val request = Request.Builder().url(server.url("/api/v1/speech/runs")).build()
      assertThrows(Rejected::class.java) {
        PressayTicketHedge.execute(OkHttpClient(), request, timeoutMs = 5_000, hedgeDelayMs = 2_000) { response ->
          if (!response.isSuccessful) throw Rejected()
          "unexpected"
        }
      }
      assertEquals(1L, server.requestCount.toLong())
    }
  }
}
