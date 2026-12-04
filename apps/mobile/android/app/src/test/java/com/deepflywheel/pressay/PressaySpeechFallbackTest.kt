package com.deepflywheel.pressay

import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.Assert.*
import org.junit.Test

class PressaySpeechFallbackTest {
  // pressay-rf-2026-10-30-1: The actual duration difference is not amplified due to rounding at the boundaries of virtual blocks.
  @Test fun 测量无块裁剪的音频() {
    assertEquals(2L, PressaySpeechFallback.MAX_PENDING_CHUNKS)
    assertEquals(3000L, PressaySpeechFallback.CHUNK_MS)
    for (gap in listOf(0.0, 3000.0, 6000.0, 9000.0)) {
      assertEquals(gap, PressaySpeechFallbackPolicy.pendingAudioMs(144000, 9200.0 - gap, 3200, 16000), 0.0)
    }
    assertEquals(296.0, PressaySpeechFallbackPolicy.pendingAudioMs(65536, 4000.0, 3200, 16000), 0.0)
    assertEquals(420.0, PressaySpeechFallbackPolicy.pendingAudioMs(38080, 2160.0, 3200, 16000), 0.0)
    assertEquals(260.0, PressaySpeechFallbackPolicy.pendingAudioMs(98880, 6120.0, 3200, 16000), 0.0)
    for (progress in listOf(0.0, 100.0, 200.0)) {
      assertEquals(200.0, PressaySpeechFallbackPolicy.pendingAudioMs(3200, progress, 3200, 16000), 0.0)
    }
    assertEquals(0.0, PressaySpeechFallbackPolicy.pendingAudioMs(3200, 1000.0, 3200, 16000), 0.0)
    assertEquals(0.0625, PressaySpeechFallbackPolicy.pendingAudioMs(32001, 2200.0, 3200, 16000), 0.0)
    assertEquals(0.0, PressaySpeechFallbackPolicy.pendingAudioMs(32001, 2200.0625, 3200, 16000), 0.0)
    assertEquals(0.0, PressaySpeechFallbackPolicy.pendingAudioMs(0, 0.0, 0, 16000), 0.0)
    for (rate in listOf(16000, 48000)) {
      assertEquals(2200.0, PressaySpeechFallbackPolicy.pendingAudioMs(rate * 6L, 4000.0, rate / 5L, rate), 0.0)
    }
  }

  @Test fun 持续时间阈值包括相等不四舍五入() {
    val threshold = PressaySpeechFallback.MAX_PENDING_CHUNKS * PressaySpeechFallback.CHUNK_MS
    for ((gap, fallback) in listOf(4000.0 to false, 5999.9375 to false, 6000.0 to true, 6000.0625 to true)) {
      val pending = PressaySpeechFallbackPolicy.pendingAudioMs(144000, 9200.0 - gap, 3200, 16000)
      assertEquals(gap, pending, 0.0)
      assertEquals(fallback, pending >= threshold)
    }
  }

  @Test fun 进度不可倒退或超出提交的音频() {
    for (next in listOf(Double.NaN, Double.POSITIVE_INFINITY, -1.0, 0.0, 20.0, 101.0)) {
      assertEquals(20.0, PressaySpeechFallbackPolicy.advanceProgressMs(20.0, next, 1600, 16000), 0.0)
    }
    assertEquals(100.0, PressaySpeechFallbackPolicy.advanceProgressMs(20.0, 100.0, 1600, 16000), 0.0)
  }

  @Test fun 截止日期覆盖授权与请求无续费() {
    assertEquals(6500L, PressaySpeechFallbackPolicy.delayMs(30000.0))
    assertEquals(7000L, PressaySpeechFallbackPolicy.delayMs(30000.0625))
    assertEquals(15000L, PressaySpeechFallbackPolicy.delayMs(PressaySpeechTiming.MAX_RUN_MS.toDouble()))
    assertEquals(65000L, PressaySpeechFallbackPolicy.realtimeWaitMs(PressaySpeechTiming.MAX_RUN_MS.toDouble()))
  }

  @Test fun 第一完成结果占所有线程() {
    val race = PressayAsrRace()
    assertTrue(race.startFile())
    assertFalse(race.startFile())
    val start = CountDownLatch(1)
    val winners = AtomicInteger()
    val contenders = PressayAsrRace.Winner.entries.map { candidate ->
      thread {
        start.await()
        if (race.claim(candidate)) winners.incrementAndGet()
      }
    }
    start.countDown()
    contenders.forEach { it.join() }
    assertEquals(1, winners.get())
    assertNotNull(race.winner)
    assertFalse(race.startFile())
  }

  @Test fun 取消拒绝后续结果并申报开始() {
    val race = PressayAsrRace()
    race.cancel()
    assertFalse(race.startFile())
    for (candidate in PressayAsrRace.Winner.entries) assertFalse(race.claim(candidate))
  }

  // DF-216: The file authorization cannot be connected, or after a timeout, the application retreats and retries in the window. No retries will be performed if the window has expired or there is no window at all.
  @Test fun 重试文件授权仅在窗口内() {
    // Backoff: 1, 2, 3, 3… seconds: Requests occur at 0, 1, 3, 6, and 9 seconds, and after another 3 seconds, the 10-second window is crossed.
    var now = 0L
    val waits = mutableListOf<Long>()
    var attempt = 0
    while (true) {
      val wait = PressaySpeechFallbackPolicy.grantRetryWaitMs(attempt++, now, 10_000) ?: break
      waits += wait
      now += wait
    }
    assertEquals(listOf(1_000L, 2_000L, 3_000L, 3_000L), waits)
    assertNull(PressaySpeechFallbackPolicy.grantRetryWaitMs(0, 0, null))
    assertNull(PressaySpeechFallbackPolicy.grantRetryWaitMs(0, 9_000, 10_000))
    assertEquals(1_000L, PressaySpeechFallbackPolicy.grantRetryWaitMs(0, 8_999, 10_000))
  }

  // DF-216: Single authorization requests do not exceed the retry window, nor do they exceed the standard 10-second request timeout.
  @Test fun 文件授权请求超时受可用时间窗口限制() {
    assertEquals(PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS, PressaySpeechFallbackPolicy.grantRequestTimeoutMs(0, null))
    assertEquals(PressaySpeechFallback.FILE_GRANT_TIMEOUT_MS, PressaySpeechFallbackPolicy.grantRequestTimeoutMs(0, 56_000))
    assertEquals(2_500L, PressaySpeechFallbackPolicy.grantRequestTimeoutMs(53_500, 56_000))
    assertEquals(1L, PressaySpeechFallbackPolicy.grantRequestTimeoutMs(60_000, 56_000))
  }

  // pressay-rf-2026-11-02: Stop before the ticket keeps the short utterance waiting for the connection; file eligibility and cost are only known with the ticket.
  @Test fun 票据尚未返回就按停保留短句等待建连() {
    assertEquals(PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME, PressayFileRecoveryRoute.atStop(fileRecoveryRequired = false))
  }

  // Once the hedged ticket request has definitively failed (all attempts done, or a retryable rejection), stop goes to the file at once.
  @Test fun 票据确定失败后按停立即恢复文件() {
    val withdrawn = PressayFileRecoveryRoute.realtimeWithdrawsForFile(
      allowFile = true,
      canRecoverFile = true,
      winnerDecided = false,
      microphoneBusy = false,
      terminated = false
    )
    assertTrue(withdrawn)
    assertEquals(PressayFileRecoveryRoute.AtStop.RECOVER_FILE_NOW, PressayFileRecoveryRoute.atStop(fileRecoveryRequired = withdrawn))
    // A non-retryable rejection (allowFile = false), no eligibility, a decided winner or a busy mic never hand over.
    for (blocked in listOf(
      PressayFileRecoveryRoute.realtimeWithdrawsForFile(false, true, false, false, false),
      PressayFileRecoveryRoute.realtimeWithdrawsForFile(true, false, false, false, false),
      PressayFileRecoveryRoute.realtimeWithdrawsForFile(true, true, true, false, false),
      PressayFileRecoveryRoute.realtimeWithdrawsForFile(true, true, false, true, false),
      PressayFileRecoveryRoute.realtimeWithdrawsForFile(true, true, false, false, true)
    )) {
      assertFalse(blocked)
    }
  }

  // The hedge settles a definitive "no ticket" as soon as its attempts are done, not after the fallback delay.
  @Test fun 对冲票据全部失败时立即知晓() {
    val startedAt = System.nanoTime()
    var attempts = 0
    try {
      PressayTicketHedge.run<Unit>(send = { attempts++; throw java.io.IOException("unreachable") }, launch = { it.run() })
      fail("expected the transport failure")
    } catch (_: java.io.IOException) {}
    assertEquals(PressaySpeechTicket.MAX_ATTEMPTS.toInt(), attempts)
    assertTrue(java.util.concurrent.TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt) < PressaySpeechFallback.BASE_DELAY_MS)
  }
}
