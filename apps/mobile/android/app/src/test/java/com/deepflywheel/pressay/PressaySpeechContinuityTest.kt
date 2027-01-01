package com.deepflywheel.pressay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PressaySpeechContinuityTest {
  @Test fun 慢提示跟随当前键盘交付直到指令写回结束() {
    fun waiting(id: String?, active: Boolean, phase: PressayRunPhase) =
      PressayKeyboardTerminal.waiting("first", id, active, phase)
    assertTrue(waiting("first", true, PressayRunPhase.REFINING))
    assertTrue(waiting("first", true, PressayRunPhase.SUCCEEDED))
    assertFalse(waiting("first", true, PressayRunPhase.FAILED))
    assertFalse(waiting(null, false, PressayRunPhase.SUCCEEDED))
    assertFalse(waiting("second", true, PressayRunPhase.SUCCEEDED))
  }

  @Test fun 已发起接续但后继票据不可回放时仅获准的整段录音可接管() {
    fun recover(status: Int, code: String, continuation: Boolean = true, file: Boolean = true): Boolean = PressaySpeechContinuityPolicy.recoverRejectedContinuation(
      continuation,
      status,
      code,
      PressayHttpFailurePolicy.action(status, """{"code":"$code"}"""),
      file
    )
    assertTrue(recover(403, "forbidden"))
    assertFalse(recover(403, "forbidden", continuation = false))
    assertFalse(recover(403, "forbidden", file = false))
    assertFalse(recover(401, "forbidden"))
    assertFalse(recover(401, "unauthorized"))
    assertFalse(recover(403, "client_unsupported"))
    assertFalse(recover(429, "quota_exhausted"))
    assertFalse(recover(403, "quota_exhausted"))
  }

  @Test fun 指令断流且有缺口时只允许整段录音恢复而口述仍可整理剩余文本() {
    fun route(command: Boolean, file: Boolean, gap: Boolean) = PressayFileRecoveryRoute.atStop(false, knownAudioGap = gap, canRecoverFile = file, command = command)
    assertEquals(PressayFileRecoveryRoute.AtStop.REJECT_INCOMPLETE_COMMAND, route(true, false, true))
    assertEquals(PressayFileRecoveryRoute.AtStop.RECOVER_FILE_NOW, route(true, true, true))
    assertEquals(PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME, route(true, false, false))
    assertEquals(PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME, route(false, false, true))
  }

  @Test fun 指令终态在取消后或下一轮开始后到达时不能写入() {
    var id: String? = "first"
    var recording = true
    val queued = { PressayKeyboardTerminal.accepts("first", id, recording) }
    assertTrue(queued())
    recording = false
    assertFalse(queued())
    id = null
    assertFalse(queued())
    id = "second"
    recording = true
    assertFalse(queued())
    assertTrue(PressayKeyboardTerminal.accepts("second", id, recording))
  }

  @Test fun 分段简历重播仅保留未接受的稳定文本() {
    val history = PressayRawHistory()
    history.add("前句。", "zh")
    history.add("第二句。", "zh")
    history.add("Last.", "en")
    val replay = history.replay(4)
    assertEquals(listOf("二句。", "Last."), replay.map { it.getString("text") })
    assertEquals(listOf("zh", "en"), replay.map { it.getString("language") })
    assertEquals(0, history.replay(history.text().length).size)
  }

  @Test fun 分段本地回退保留快照避免重复稳定尾部() {
    val snapshot = PressaySegmentedSnapshot("已整理。", 3, "稳定尾")
    assertEquals("已整理。稳定尾临时", snapshot.recover("前句。稳定", "临时"))
    assertEquals("已整理。稳定尾临时", snapshot.recover("前句。稳定尾", "临时"))
  }

  // Reconnect first, file as the safety net (contracts speech-continuity.ts).
  @Test fun 录音中断流总是先重连_停止后可文件恢复走文件否则截断() {
    assertEquals(PressaySpeechContinuityRoute.OnStreamLoss.RECONNECT, PressaySpeechContinuityRoute.onStreamLoss(stopped = false, canRecoverFile = true))
    assertEquals(PressaySpeechContinuityRoute.OnStreamLoss.RECONNECT, PressaySpeechContinuityRoute.onStreamLoss(stopped = false, canRecoverFile = false))
    assertEquals(PressaySpeechContinuityRoute.OnStreamLoss.RECOVER_FILE, PressaySpeechContinuityRoute.onStreamLoss(stopped = true, canRecoverFile = true))
    assertEquals(PressaySpeechContinuityRoute.OnStreamLoss.TRUNCATE, PressaySpeechContinuityRoute.onStreamLoss(stopped = true, canRecoverFile = false))
  }

  @Test fun 只有超出首部边界的音频才算已知缺口() {
    assertFalse(PressaySpeechContinuityRoute.lossLeavesGap(0L, 6_400))
    assertFalse(PressaySpeechContinuityRoute.lossLeavesGap(6_400L, 6_400))
    assertTrue(PressaySpeechContinuityRoute.lossLeavesGap(7_040L, 6_400))
  }

  @Test fun 停止时已知缺口在可文件恢复时走文件() {
    assertEquals(PressayFileRecoveryRoute.AtStop.RECOVER_FILE_NOW, PressayFileRecoveryRoute.atStop(false, knownAudioGap = true, canRecoverFile = true))
    assertEquals(PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME, PressayFileRecoveryRoute.atStop(false, knownAudioGap = true, canRecoverFile = false))
    assertEquals(PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME, PressayFileRecoveryRoute.atStop(false, knownAudioGap = false, canRecoverFile = true))
  }

  @Test fun 退避按生成序列执行并重复最后一档() {
    assertEquals(listOf(500L, 1_000L, 2_000L, 4_000L, 5_000L, 5_000L, 5_000L), (0..6).map(PressaySpeechContinuityPolicy::backoffMs))
  }

  @Test fun 录音期间没有等待预算且从点击停止起最多等待八秒() {
    assertEquals(Long.MAX_VALUE, PressaySpeechContinuityPolicy.budgetRemainingMs(false, 0, 99_999))
    assertEquals(8_000L, PressaySpeechContinuity.RECONNECT_AFTER_STOP_BUDGET_MS)
    assertEquals(8_000L, PressaySpeechContinuityPolicy.budgetRemainingMs(true, 10_000, 10_000))
    assertEquals(1L, PressaySpeechContinuityPolicy.budgetRemainingMs(true, 10_000, 17_999))
    assertEquals(0L, PressaySpeechContinuityPolicy.budgetRemainingMs(true, 10_000, 18_000))
  }

  @Test fun 仅传输失败和retry_later保持重连() {
    assertFalse(PressaySpeechContinuityPolicy.retryable(PressayClientAction.RETRY_LATER, "rate_limited"))
    assertTrue(PressaySpeechContinuityPolicy.retryable(null))
    assertTrue(PressaySpeechContinuityPolicy.retryable(PressayClientAction.RETRY_LATER))
    assertFalse(PressaySpeechContinuityPolicy.retryable(PressayClientAction.REAUTH))
    assertFalse(PressaySpeechContinuityPolicy.retryable(PressayClientAction.WAIT_QUOTA))
    assertFalse(PressaySpeechContinuityPolicy.retryable(PressayClientAction.UPDATE_CLIENT))
  }

  @Test fun 原始历史重放按顺序排列并合并用于本地原始传输() {
    val history = PressayRawHistory()
    assertFalse(history.hasStableText())
    history.add(" ", null)
    assertFalse(history.hasStableText())
    history.add("第一句。", "zh")
    history.add("Second.", null)
    assertTrue(history.hasStableText())
    assertEquals(
      listOf(
        listOf("transcript_final", " ", null),
        listOf("transcript_final", "第一句。", "zh"),
        listOf("transcript_final", "Second.", null)
      ),
      history.replay().map { listOf(it.getString("type"), it.getString("text"), it.opt("language")) }
    )
    assertEquals(" 第一句。Second.", history.text())
    assertEquals("zh", history.language())
    history.clear()
    assertNull(history.language())
    assertEquals("", history.text())
  }

  @Test fun 原始转录偏好获胜文件文本缺失任何() {
    val history = PressayRawHistory()
    assertNull(PressayRawTranscript.of(null, history))
    history.add(" ", null)
    assertNull(PressayRawTranscript.of("", history))
    history.add("第一句。", "zh")
    history.add("Second.", null)
    assertEquals(" 第一句。Second.", PressayRawTranscript.of(null, history))
    assertEquals(" 第一句。Second.", PressayRawTranscript.of("  ", history))
    // After the entire file is identified as winning, the remaining half of the final code left by the real-time branch is not the original text of this run.
    assertEquals("文件全文", PressayRawTranscript.of("文件全文", history))
  }

  @Test fun 历史线仅在有记录时才携带转录内容() {
    assertFalse(PressayRawTranscript.putInto(org.json.JSONObject().put("text", "正文"), null).has("transcript"))
    assertFalse(PressayRawTranscript.putInto(org.json.JSONObject().put("text", "正文"), "").has("transcript"))
    assertFalse(PressayRawTranscript.putInto(org.json.JSONObject().put("text", "正文"), "  ").has("transcript"))
    val line = PressayRawTranscript.putInto(org.json.JSONObject().put("text", "正文。"), "正文")
    assertEquals("正文", line.getString("transcript"))
    assertEquals("正文。", line.getString("text"))
  }
}
