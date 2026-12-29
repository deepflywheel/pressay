package com.deepflywheel.pressay

import com.deepflywheel.pressay.PressayAsrDiagnostics.FileResult
import com.deepflywheel.pressay.PressayAsrDiagnostics.FileStep
import com.deepflywheel.pressay.PressayAsrDiagnostics.FinishResult
import com.deepflywheel.pressay.PressayAsrDiagnostics.RealtimeResult
import com.deepflywheel.pressay.PressayAsrDiagnostics.RealtimeStep
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PressayAsrDiagnosticsTest {
  private var clock = 0L
  private fun diagnostics() = PressayAsrDiagnostics { clock }

  @Test fun 多次重连超过上限时保留首次及最近十五次并标明截断() {
    val d = diagnostics()
    repeat(20) {
      clock = it.toLong()
      d.connecting("soniox")
      d.endConnection()
    }
    val attempts = d.freeze().connections
    assertEquals(16, attempts.size)
    assertTrue(attempts.first().truncated)
    assertEquals(listOf(0L) + (5L..19L), attempts.map { it.startMs })
  }

  @Test fun 首选超时后备用成功的两次握手独立计时且终态冻结() {
    val d = diagnostics()
    clock = 500
    d.connecting("soniox")
    clock += PressaySpeechTicket.SONIOX_PRIMARY_CONNECT_TIMEOUT_MS
    d.connectionAttemptEnded(PressayProviderConnectFailure.Timeout, retry = true)
    clock += 300
    d.connecting("bailian")
    clock += 260
    d.socketOpened()
    clock += 90
    d.endConnection()
    val trace = d.freeze().putInto(JSONObject()).getJSONArray("speechTrace")
    assertEquals(2, trace.length())
    assertEquals("timeout", trace.getJSONObject(0).getString("error"))
    assertEquals(500L, trace.getJSONObject(0).getLong("startMs"))
    assertEquals(PressaySpeechTicket.SONIOX_PRIMARY_CONNECT_TIMEOUT_MS, trace.getJSONObject(0).getLong("durationMs"))
    assertEquals("bailian", trace.getJSONObject(1).getString("provider"))
    assertEquals(260L, trace.getJSONObject(1).getLong("headersMs"))
    assertEquals(350L, trace.getJSONObject(1).getLong("readyMs"))
    assertFalse(trace.getJSONObject(1).has("error"))
  }

  @Test fun 首选建连超时后备用完整收尾只记录整段成功() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.CONNECT)
    d.connectionAttemptEnded(PressayProviderConnectFailure.Timeout, retry = true)
    d.reportRealtime(RealtimeStep.GRANT)
    d.reportRealtime(RealtimeStep.CONNECT)
    d.reportRealtime(RealtimeStep.STREAM)
    d.reportRealtime(RealtimeStep.FINISH, RealtimeResult.SUCCEEDED)
    assertEquals(RealtimeResult.SUCCEEDED, d.freeze().realtimeAsrResult)
    assertNull(d.freeze().realtimeAsrFailureStep)
  }

  @Test fun 备用也超时后保留建连失败且不被迟到的成功覆盖() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.CONNECT)
    d.connectionAttemptEnded(PressayProviderConnectFailure.Timeout, retry = true)
    d.connectionAttemptEnded(PressayProviderConnectFailure.Timeout, retry = false)
    d.reportRealtime(RealtimeStep.FINISH, RealtimeResult.SUCCEEDED)
    assertEquals(RealtimeResult.TIMEOUT, d.freeze().realtimeAsrResult)
    assertEquals(RealtimeStep.CONNECT, d.freeze().realtimeAsrFailureStep)
  }

  @Test fun 仅联网时供应商自身连接失败才触发冷却() {
    val policy = PressayConnectionFailurePolicy
    assertNull(policy.cooldownProvider(true, null, "soniox"))
    assertNull(policy.cooldownProvider(false, PressayProviderConnectFailure.Timeout, "soniox"))
    assertEquals("soniox", policy.cooldownProvider(true, PressayProviderConnectFailure.Timeout, "soniox"))
  }

  @Test fun 未确认的运行记为未尝试() {
    val snapshot = diagnostics().freeze()
    assertEquals(RealtimeResult.NOT_ATTEMPTED, snapshot.realtimeAsrResult)
    assertNull(snapshot.realtimeAsrFailureStep)
    assertNull(snapshot.asrFinishResult)
    assertNull(snapshot.fileAsrResult)
  }

  @Test fun 完整最终结果记为成功且无失败步骤() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.GRANT)
    d.reportRealtime(RealtimeStep.CONNECT)
    d.reportRealtime(RealtimeStep.STREAM)
    d.reportRealtime(RealtimeStep.FINISH)
    clock = 1_000
    d.beginFinish()
    clock = 1_450
    d.reportFinish(FinishResult.FINALIZED)
    d.reportRealtime(RealtimeStep.FINISH, RealtimeResult.SUCCEEDED)
    val snapshot = d.freeze()
    assertEquals(RealtimeResult.SUCCEEDED, snapshot.realtimeAsrResult)
    assertNull(snapshot.realtimeAsrFailureStep)
    assertEquals(450L, snapshot.asrFinishWaitMs)
    assertEquals(FinishResult.FINALIZED, snapshot.asrFinishResult)
  }

  @Test fun 首个实时结果胜出() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.CONNECT)
    d.failRealtime(RealtimeResult.TIMEOUT)
    d.reportRealtime(RealtimeStep.STREAM)
    d.reportRealtime(RealtimeStep.FINISH, RealtimeResult.SUCCEEDED)
    val snapshot = d.freeze()
    assertEquals(RealtimeResult.TIMEOUT, snapshot.realtimeAsrResult)
    assertEquals(RealtimeStep.CONNECT, snapshot.realtimeAsrFailureStep)
  }

  @Test fun 授权失败立即以真实原因记录() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.GRANT)
    d.reportRealtime(RealtimeStep.GRANT, PressayAsrDiagnostics.grantFailure(InterruptedIOException("timeout"), null, null))
    // The file path winning later does not overwrite it.
    d.supersedeRealtime()
    val snapshot = d.freeze()
    assertEquals(RealtimeResult.TIMEOUT, snapshot.realtimeAsrResult)
    assertEquals(RealtimeStep.GRANT, snapshot.realtimeAsrFailureStep)
  }

  @Test fun 文件在票据未返回时胜出记为授权超时而非被取代() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.GRANT)
    d.beginFile()
    d.reportFileStep(FileStep.GRANT)
    d.reportFileStep(FileStep.REQUEST)
    d.reportFile(FileResult.SUCCEEDED)
    d.supersedeRealtime()
    val snapshot = d.freeze()
    assertEquals(RealtimeResult.TIMEOUT, snapshot.realtimeAsrResult)
    assertEquals(RealtimeStep.GRANT, snapshot.realtimeAsrFailureStep)
    assertEquals(FileResult.SUCCEEDED, snapshot.fileAsrResult)
    assertNull(snapshot.fileAsrFailureStep)
  }

  @Test fun 实时已连接后文件胜出记为被取代() {
    for (step in listOf(RealtimeStep.CONNECT, RealtimeStep.STREAM, RealtimeStep.FINISH)) {
      val d = diagnostics()
      d.reportRealtime(RealtimeStep.GRANT)
      d.reportRealtime(step)
      d.supersedeRealtime()
      val snapshot = d.freeze()
      assertEquals(RealtimeResult.SUPERSEDED, snapshot.realtimeAsrResult)
      assertEquals(step, snapshot.realtimeAsrFailureStep)
    }
  }

  @Test fun 终态把未决步骤记为取消() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.FINISH)
    clock = 100
    d.beginFinish()
    d.beginFile()
    d.reportFileStep(FileStep.GRANT)
    clock = 900
    val snapshot = d.freeze()
    assertEquals(RealtimeResult.CANCELLED, snapshot.realtimeAsrResult)
    assertEquals(RealtimeStep.FINISH, snapshot.realtimeAsrFailureStep)
    assertEquals(FinishResult.CANCELLED, snapshot.asrFinishResult)
    assertEquals(800L, snapshot.asrFinishWaitMs)
    assertEquals(FileResult.CANCELLED, snapshot.fileAsrResult)
    assertEquals(FileStep.GRANT, snapshot.fileAsrFailureStep)
    assertEquals(800L, snapshot.fileAsrWaitMs)
  }

  @Test fun 冻结后不再变化() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.STREAM)
    val first = d.freeze()
    d.reportRealtime(RealtimeStep.FINISH, RealtimeResult.SUCCEEDED)
    d.beginFile()
    d.reportFile(FileResult.SUCCEEDED)
    assertEquals(first, d.freeze())
    assertNull(d.freeze().fileAsrResult)
  }

  @Test fun 文件失败落在当前步骤且只记录第一次() {
    val d = diagnostics()
    d.beginFile()
    d.reportFileStep(FileStep.GRANT)
    d.reportFile(FileResult.REJECTED)
    d.reportFile(FileResult.SUCCEEDED)
    d.cancelFile()
    val snapshot = d.freeze()
    assertEquals(FileResult.REJECTED, snapshot.fileAsrResult)
    assertEquals(FileStep.GRANT, snapshot.fileAsrFailureStep)
  }

  @Test fun manualRetryPreservesAutomaticAttemptAndHistoryDoesNotCancel() {
    val d = diagnostics()
    d.stopped()
    d.beginFile(racing = true)
    d.reportFileStep(FileStep.REQUEST)
    d.snapshot()
    d.reportFile(FileResult.TIMEOUT)
    d.beginFile(manual = true)
    d.reportFileStep(FileStep.REQUEST)
    d.reportFile(FileResult.SUCCEEDED)
    val snapshot = d.freeze()
    assertEquals(FileResult.TIMEOUT, snapshot.fileAsrResult)
    val report = snapshot.runDiagnostics!!
    assertEquals("race", report["trigger"])
    assertEquals("file", report["winner"])
    assertEquals(1, report["retrySuccessCount"])
    assertEquals(2, (report["attempts"] as List<*>).size)
  }

  @Test fun 实时胜出取消在途文件() {
    val d = diagnostics()
    d.beginFile()
    d.reportFileStep(FileStep.REQUEST)
    d.cancelFile()
    val snapshot = d.freeze()
    assertEquals(FileResult.CANCELLED, snapshot.fileAsrResult)
    assertEquals(FileStep.REQUEST, snapshot.fileAsrFailureStep)
  }

  @Test fun 授权失败分类与桌面一致() {
    val io = IOException("reset")
    for (action in listOf(PressayClientAction.REAUTH, PressayClientAction.WAIT_QUOTA, PressayClientAction.UPDATE_CLIENT)) {
      assertEquals(RealtimeResult.REJECTED, PressayAsrDiagnostics.grantFailure(IllegalStateException(), action, 400))
    }
    assertEquals(RealtimeResult.REJECTED, PressayAsrDiagnostics.grantFailure(IllegalStateException(), PressayClientAction.GIVE_UP, 403))
    assertEquals(RealtimeResult.REJECTED, PressayAsrDiagnostics.grantFailure(IllegalStateException(), PressayClientAction.RETRY_LATER, 429))
    assertEquals(RealtimeResult.ERROR, PressayAsrDiagnostics.grantFailure(IllegalStateException(), PressayClientAction.RETRY_LATER, 503))
    assertEquals(RealtimeResult.TIMEOUT, PressayAsrDiagnostics.grantFailure(InterruptedIOException("timeout"), null, null))
    assertEquals(RealtimeResult.TIMEOUT, PressayAsrDiagnostics.grantFailure(SocketTimeoutException(), null, null))
    assertEquals(RealtimeResult.CANCELLED, PressayAsrDiagnostics.grantFailure(IOException("Canceled"), null, null))
    assertEquals(RealtimeResult.ERROR, PressayAsrDiagnostics.grantFailure(io, null, null))
    assertEquals(RealtimeResult.ERROR, PressayAsrDiagnostics.grantFailure(IllegalArgumentException(), null, null))
  }

  @Test fun 连接失败分类() {
    assertEquals(RealtimeResult.TIMEOUT, PressayAsrDiagnostics.connectFailure(PressayProviderConnectFailure.Timeout))
    assertEquals(RealtimeResult.REJECTED, PressayAsrDiagnostics.connectFailure(PressayProviderConnectFailure.Rejected(true)))
    assertEquals(RealtimeResult.ERROR, PressayAsrDiagnostics.connectFailure(PressayProviderConnectFailure.Rejected(false)))
    assertEquals(RealtimeResult.REJECTED, PressayAsrDiagnostics.connectFailure(PressayProviderConnectFailure.HttpStatus(401)))
    assertEquals(RealtimeResult.ERROR, PressayAsrDiagnostics.connectFailure(PressayProviderConnectFailure.HttpStatus(502)))
    assertEquals(RealtimeResult.ERROR, PressayAsrDiagnostics.connectFailure(PressayProviderConnectFailure.Closed))
  }

  @Test fun 文件失败分类() {
    fun failure(action: PressayClientAction, code: String?) =
      PressayFileRecovery.Failure(PressayTicketFailureReader.Failure(action, code))
    assertEquals(FileResult.CANCELLED, PressayAsrDiagnostics.fileFailure(IOException("x"), cancelled = true))
    assertEquals(FileResult.RECORDING_EMPTY, PressayAsrDiagnostics.fileFailure(PressayFileRecovery.RecordingFailure(true), false))
    assertEquals(FileResult.RECORDING_INVALID, PressayAsrDiagnostics.fileFailure(PressayFileRecovery.RecordingFailure(false), false))
    assertEquals(FileResult.REJECTED, PressayAsrDiagnostics.fileFailure(failure(PressayClientAction.WAIT_QUOTA, "quota_exhausted"), false))
    assertEquals(FileResult.REJECTED, PressayAsrDiagnostics.fileFailure(failure(PressayClientAction.RETRY_LATER, "rate_limited"), false))
    assertEquals(FileResult.UNAVAILABLE, PressayAsrDiagnostics.fileFailure(failure(PressayClientAction.RETRY_LATER, "upstream_unavailable"), false))
    assertEquals(FileResult.REJECTED, PressayAsrDiagnostics.fileFailure(PressayFileUpload.FileUploadFailure("rejected"), false))
    assertEquals(FileResult.TIMEOUT, PressayAsrDiagnostics.fileFailure(PressayFileUpload.FileUploadFailure("unknown", timedOut = true), false))
    assertEquals(FileResult.ERROR, PressayAsrDiagnostics.fileFailure(PressayFileUpload.FileUploadFailure("unknown"), false))
    assertEquals(FileResult.TIMEOUT, PressayAsrDiagnostics.fileFailure(InterruptedIOException("timeout"), false))
    assertEquals(FileResult.UNAVAILABLE, PressayAsrDiagnostics.fileFailure(IOException("reset"), false))
    assertEquals(FileResult.ERROR, PressayAsrDiagnostics.fileFailure(IllegalStateException(), false))
  }

  @Test fun 终态事件携带全部七个契约字段() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.GRANT)
    d.beginFile()
    clock = 3_000_000_000_000
    d.reportFile(FileResult.SUCCEEDED)
    d.supersedeRealtime()
    val body = PressayWirePayloads.runTerminal("run", "run_editable_inserted", "1", "dictation", asrDiagnostics = d.freeze())
    assertEquals("timeout", body.getString("realtimeAsrResult"))
    assertEquals("grant", body.getString("realtimeAsrFailureStep"))
    assertTrue(body.isNull("asrFinishWaitMs"))
    assertTrue(body.isNull("asrFinishResult"))
    assertEquals(2_147_483_647L, body.getLong("fileAsrWaitMs"))
    assertTrue(body.isNull("fileAsrFailureStep"))
    assertEquals("succeeded", body.getString("fileAsrResult"))
    assertTrue(body.isNull("realtimeGrantWaitMs"))
    assertTrue(body.isNull("realtimeGrantAttempts"))
    val names = setOf(
      "realtimeAsrResult", "realtimeAsrFailureStep", "asrFinishWaitMs", "asrFinishResult",
      "fileAsrWaitMs", "fileAsrFailureStep", "fileAsrResult", "realtimeGrantWaitMs", "realtimeGrantAttempts"
    )
    assertTrue(names.all(body::has))
    val plain = PressayWirePayloads.runTerminal("run", "run_failed", "1", "dictation", reason = "unknown")
    assertTrue(names.none(plain::has))
  }

  @Test fun 首张票据的等待与尝试次数随终态事件发送且首个值胜出() {
    val d = diagnostics()
    d.reportRealtime(RealtimeStep.GRANT)
    d.reportGrantWait(PressayTicketHedge.Stats(attempts = 2, elapsedMs = 2_731))
    // A mid-stream reconnect ticket does not overwrite the run's first one.
    d.reportGrantWait(PressayTicketHedge.Stats(attempts = 1, elapsedMs = 90))
    d.reportGrantWait(null)
    val snapshot = d.freeze()
    assertEquals(2_731L, snapshot.realtimeGrantWaitMs)
    assertEquals(2, snapshot.realtimeGrantAttempts)
    val body = PressayWirePayloads.runTerminal("run", "run_editable_inserted", "1", "dictation", asrDiagnostics = snapshot)
    assertEquals(2_731L, body.getLong("realtimeGrantWaitMs"))
    assertEquals(2, body.getInt("realtimeGrantAttempts"))
  }

  @Test fun 使用已持有票据时等待与尝试次数为空且不被后续覆盖() {
    val d = diagnostics()
    d.reportGrantWait(null)
    d.reportGrantWait(PressayTicketHedge.Stats(attempts = 3, elapsedMs = 9_000))
    val body = d.freeze().putInto(JSONObject())
    assertTrue(body.isNull("realtimeGrantWaitMs"))
    assertTrue(body.isNull("realtimeGrantAttempts"))
  }

  @Test fun 授权等待冻结后不再变化且数值夹在契约范围() {
    val d = diagnostics()
    val first = d.freeze()
    d.reportGrantWait(PressayTicketHedge.Stats(attempts = 1, elapsedMs = 10))
    assertEquals(first, d.freeze())
    assertNull(d.freeze().realtimeGrantWaitMs)

    val clamped = diagnostics()
    clamped.reportGrantWait(PressayTicketHedge.Stats(attempts = 7, elapsedMs = Long.MAX_VALUE))
    val body = clamped.freeze().putInto(JSONObject())
    assertEquals(2_147_483_647L, body.getLong("realtimeGrantWaitMs"))
    assertEquals(3, body.getInt("realtimeGrantAttempts"))
    assertEquals(1, PressayAsrDiagnostics.clampAttempts(0))
    // Attempts never travel without a wait.
    val orphan = PressayAsrDiagnostics.Snapshot(null, null, null, null, null, null, null, null, 2).putInto(JSONObject())
    assertTrue(orphan.isNull("realtimeGrantAttempts"))
  }

  @Test fun 时长夹在契约整数范围内() {
    assertEquals(0L, PressayAsrDiagnostics.clampMs(-5))
    assertEquals(2_147_483_647L, PressayAsrDiagnostics.clampMs(Long.MAX_VALUE))
    assertEquals(JSONObject.NULL, PressayAsrDiagnostics.Snapshot(null, null, null, null, null, null, null).putInto(JSONObject()).get("realtimeAsrResult"))
  }
}
