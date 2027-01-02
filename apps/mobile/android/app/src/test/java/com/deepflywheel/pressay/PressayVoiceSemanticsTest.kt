package com.deepflywheel.pressay

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PressayVoiceSemanticsTest {
  @Test fun deliveryOutcomesAndWaitDeadlineMatchTheOtherKeyboards() {
    assertEquals("copied", PressayHistoryFormat.fallbackStatus(true))
    assertEquals("failed", PressayHistoryFormat.fallbackStatus(false))
    assertEquals(2000L, PressaySpeechFallback.WAIT_NOTICE_MS)
    assertEquals(20000L, PressaySpeechFallback.TERMINAL_TIMEOUT_MS)
  }

  @Test fun runFailuresKeepStructuredCausesAcrossVoiceAndRewrite() {
    for (command in listOf(false, true)) {
      fun reason(action: PressayClientAction, status: Int) =
        PressayVoiceOutcome.FailureKind.forAction(action, status, command).reason.wireValue
      assertEquals("authentication_failed", reason(PressayClientAction.REAUTH, 401))
      assertEquals("quota_exhausted", reason(PressayClientAction.WAIT_QUOTA, 429))
      assertEquals("timeout", reason(PressayClientAction.RETRY_LATER, 504))
      assertEquals("service_unavailable", reason(PressayClientAction.RETRY_LATER, 503))
      assertEquals("command_failed", reason(PressayClientAction.FIX_INPUT, 400))
    }
  }

  @Test fun rewriteRequiresTheOriginalSelectionAndCompleteEdges() {
    val all = PressayRewriteScope.ALL
    val paragraph = PressayRewriteScope.PARAGRAPH
    val policy = PressayRewriteRangePolicy
    val selected = policy.snapshot(all, 0, 2, "", "原文", "")
    assertTrue(selected.canReplace("原文"))
    assertFalse(selected.canReplace(""))
    assertFalse(policy.snapshot(all, 0, 0, "", "", "原文").canReplace("原文"))
    assertFalse(policy.snapshot(all, 0, 1, "", "原", "文").canReplace("原"))
    assertTrue(runCatching { policy.snapshot(all, 3, 3, "字", "", "") }.isFailure)
    assertTrue(runCatching { policy.snapshot(all, 0, 2, "", "", "") }.isFailure)
    assertTrue(runCatching { policy.snapshot(all, 0, 0, "", "", "字".repeat(10001)) }.isFailure)
    assertEquals("本段", policy.snapshot(paragraph, 50100, 50100, "上\u2028本", "", "段\n下").range?.text)
    assertFalse(policy.snapshot(paragraph, 0, 0, "", "", "同\n同") ==
      policy.snapshot(paragraph, 2, 2, "同\n", "", "同"))
  }

  @Test fun `断流和停止交错时按共享样本判定重连、音频缺口和最终识别路径`() {
    val cases = JSONObject(File(requireNotNull(System.getProperty("pressay.runDecisions"))).readText()).getJSONArray("loss")
    for (index in 0 until cases.length()) {
      val sample = cases.getJSONObject(index)
      val canRecover = sample.getBoolean("canRecoverFile")
      val action = PressaySpeechContinuityRoute.onStreamLoss(sample.getBoolean("stopped"), canRecover)
      val gap = PressaySpeechContinuityRoute.lossLeavesGap(sample.getLong("submittedBytes"), sample.getInt("leadingBoundaryBytes"))
      assertEquals(sample.getString("action"), action.name.lowercase())
      assertEquals(sample.getBoolean("gap"), gap)
      val route = PressayFileRecoveryRoute.atStop(action == PressaySpeechContinuityRoute.OnStreamLoss.RECOVER_FILE, gap, canRecover)
      val expected = if (sample.getString("stopRoute") == "recover_file") PressayFileRecoveryRoute.AtStop.RECOVER_FILE_NOW else PressayFileRecoveryRoute.AtStop.WAIT_FOR_REALTIME
      assertEquals(expected, route)
    }
  }

  @Test fun `按共享样本确认和取消交错时只允许一个识别分支赢得交付`() {
    val cases = JSONObject(File(requireNotNull(System.getProperty("pressay.runDecisions"))).readText()).getJSONArray("delivery")
    for (index in 0 until cases.length()) {
      val sample = cases.getJSONObject(index)
      val race = PressayAsrRace()
      val events = sample.getJSONArray("events")
      var confirmed = false
      for (step in 0 until events.length()) {
        when (val event = events.getString(step)) {
          "confirm" -> confirmed = !race.cancelled
          "cancel" -> race.cancel()
          else -> if (confirmed) race.claim(PressayAsrRace.Winner.valueOf(event.uppercase()))
        }
      }
      assertEquals(if (sample.isNull("winner")) null else sample.getString("winner"), race.winner?.name?.lowercase())
    }
  }

  @Test fun `改写范围：所有文本取光标两侧全部，这一段取光标所在行，换行留在原处`() {
    val before = "第一行\n第二行前"
    val after = "后\r\n第三行"
    assertEquals(
      PressayRewriteRange("第一行\n第二行前后\r\n第三行", before.length, after.length),
      PressayRewriteRangePolicy.range(PressayRewriteScope.ALL, before, "", after)
    )
    assertEquals(
      PressayRewriteRange("第二行前后", "第二行前".length, "后".length),
      PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, before, "", after)
    )
    // A selection inside the line is part of the range; the counts are around it.
    assertEquals(
      PressayRewriteRange("第二行前选中后", "第二行前".length, "后".length),
      PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, before, "选中", after)
    )
    assertEquals(PressayRewriteRange("段", 0, 1), PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "上\u2029", "", "段\n下"))
    // A blank line walks back to the last line with text; the blank lines in between are the gap, written back as is.
    assertEquals(
      PressayRewriteRange("上一行", "上一行\n".length, 0, "\n"),
      PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "上一行\n", "", "\n下一行")
    )
    assertEquals(
      PressayRewriteRange("第二行", "第二行  \n\n \n  ".length, 0, "  \n\n \n  "),
      PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "第一行\n第二行  \n\n \n  ", "", "  ")
    )
    // Whitespace around the material stays in the host: blank lines after the text are the gap, whitespace further
    // out than the cursor is not touched, and whitespace between the cursor and the text is the lead.
    assertEquals(
      PressayRewriteRange("正文", "正文\n\n\n".length, 0, "\n\n\n", ""),
      PressayRewriteRangePolicy.range(PressayRewriteScope.ALL, "\n正文\n\n\n", "", "\n ")
    )
    assertEquals(
      PressayRewriteRange("正文", 0, " \n正文".length, "", " \n"),
      PressayRewriteRangePolicy.range(PressayRewriteScope.ALL, "  ", "", " \n正文 ")
    )
    // A selection is material as a whole, spaces included.
    assertEquals(
      PressayRewriteRange("前 选中 ", "前".length, 0, "", ""),
      PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "\n前", " 选中 ", " \n后")
    )
    // Blank: nothing to rewrite (nothing above, a blank selection, or all text blank).
    assertNull(PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "\n \n", "", "\n下一行"))
    assertNull(PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "上一行\n", " ", "\n"))
    assertNull(PressayRewriteRangePolicy.range(PressayRewriteScope.ALL, " \n", "", " "))
    assertEquals(PressayRewriteScope.PARAGRAPH, PressayRewriteScope.of("paragraph"))
    assertNull(PressayRewriteScope.of("selection"))
  }

  @Test fun `编辑布局预览只带素材开头，不拆代理对`() {
    assertEquals("短", PressayRewriteRangePolicy.preview("短"))
    val long = "a".repeat(PressayRewriteRangePolicy.PREVIEW_LIMIT - 1) + "😀" + "tail"
    val head = PressayRewriteRangePolicy.preview(long)
    assertEquals(PressayRewriteRangePolicy.PREVIEW_LIMIT - 1, head.length)
    assertFalse(head.last().isHighSurrogate())
  }

  @Test fun `改写范围写回：重算的范围与冻结素材逐字相同才替换`() {
    val frozen = PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "a\nbc", "", "d\ne")!!.text
    val same = PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "a\nb", "", "cd\ne")!!.text
    val edited = PressayRewriteRangePolicy.range(PressayRewriteScope.PARAGRAPH, "a\nbc", "", "dx\ne")!!.text
    assertTrue(PressayCommandModePolicy.canWriteBack(PressayCommandDelivery.REPLACE, frozen, same))
    assertFalse(PressayCommandModePolicy.canWriteBack(PressayCommandDelivery.REPLACE, frozen, edited))
    assertFalse(PressayCommandModePolicy.canWriteBack(PressayCommandDelivery.REPLACE, frozen, null))
  }

  @Test fun `恢复入口按契约行动提供，网络等待不得跳转主 App`() {
    for (action in PressayClientAction.entries) {
      val recovery = when (action) {
        PressayClientAction.WAIT_QUOTA -> PressayVoiceOutcome.Recovery.UPGRADE_PRO
        PressayClientAction.REAUTH, PressayClientAction.RESTART_FLOW, PressayClientAction.UPDATE_CLIENT -> PressayVoiceOutcome.Recovery.MAIN_APP
        else -> PressayVoiceOutcome.Recovery.NONE
      }
      assertEquals(recovery, PressayNotificationRecovery.forAction(action))
    }
  }

  @Test fun `历史行原样带上发起口述时的上下文，各项皆空不写`() {
    val context = PressayWirePayloads.dictationContext("com.example.notes", "前文", "", null)
    assertTrue(PressayWirePayloads.hasContextText(context))
    assertEquals("前文", context.getJSONObject("input").getString("before"))
    assertFalse(PressayWirePayloads.hasContextText(PressayWirePayloads.dictationContext(null, null, null, null)))
    assertFalse(PressayWirePayloads.hasContextText(PressayWirePayloads.dictationContext("", "", "", null)))
  }

  @Test fun 上下文保持光标侧千单位不拆分代理对() {
    val data = PressayWirePayloads.dictationContext("host", "😀".repeat(600), "后".repeat(1200), null)
    assertEquals(1000, data.getJSONObject("input").getString("before").length)
    assertEquals(1000, data.getJSONObject("input").getString("after").length)
    assertFalse(data.getJSONObject("input").has("selected"))
    assertFalse(PressayWirePayloads.dictationContext(null, null, null, null).has("appId"))
    val splitByHost = PressayWirePayloads.dictationContext(null, "\uDE00前", "后\uD83D", null)
      .getJSONObject("input")
    assertEquals("前", splitByHost.getString("before"))
    assertEquals("后", splitByHost.getString("after"))
  }

  @Test fun 润色终态拒绝纯空白结果而无语音仍是独立终态() {
    assertFalse(PressayRefinedTextPolicy.accepts("  \n"))
    assertTrue(PressayRefinedTextPolicy.accepts("  Pressay  "))
  }

  @Test fun 原生主应用独立实施生成的持续时间限制() {
    assertEquals(PressaySpeechTiming.MAX_RUN_MS, PressayNativeHardStopPolicy.remainingMs(0))
    assertEquals(1L, PressayNativeHardStopPolicy.remainingMs(PressaySpeechTiming.MAX_RUN_MS - 1))
    assertEquals(0L, PressayNativeHardStopPolicy.remainingMs(PressaySpeechTiming.MAX_RUN_MS + 1))
  }

  @Test fun 入口决定模式仅当非空时才成为命令材料() {
    // The pattern is determined by the entry; the selection is just material for the "help me write" key: nothing can be read, empty strings are treated as no material.
    assertNull(PressayCommandModePolicy.frozenSelection(null))
    assertNull(PressayCommandModePolicy.frozenSelection(""))
    assertEquals("  \n", PressayCommandModePolicy.frozenSelection("  \n"))
    assertEquals("改这段", PressayCommandModePolicy.frozenSelection("改这段"))
    // The voice input is still a dictation mode, and it's only in the product mode that it can be translated (events corresponds to `productMode` and `mode`).
    assertEquals(
      listOf("dictation" to "dictation", "dictation" to "translation", "command" to "command"),
      PressayRunMode.entries.map { it.wireMode to it.productMode }
    )
  }

  @Test fun 写作需要有效的交付意图() {
    assertNull(PressayCommandModePolicy.delivery("replace", null))
    assertEquals(PressayCommandDelivery.REPLACE, PressayCommandModePolicy.delivery("replace", "素材"))
    assertEquals(PressayCommandDelivery.INSERT, PressayCommandModePolicy.delivery("insert", "素材"))
    assertNull(PressayCommandModePolicy.delivery(null, "素材"))
    assertNull(PressayCommandModePolicy.delivery(null, null))
    assertNull(PressayCommandModePolicy.delivery("unknown", null))
  }

  @Test fun 命令写回从未覆盖原始内容或另一选择() {
    val replace = PressayCommandDelivery.REPLACE
    val insert = PressayCommandDelivery.INSERT
    // replace: Only replace if the frozen selection is not empty and exactly matches the current selection.
    assertTrue(PressayCommandModePolicy.canWriteBack(replace, "hello world", "hello world"))
    assertFalse(PressayCommandModePolicy.canWriteBack(replace, "hello world", "hello world "))
    assertFalse(PressayCommandModePolicy.canWriteBack(replace, "hello world", ""))
    assertFalse(PressayCommandModePolicy.canWriteBack(replace, "hello world", null))
    assertFalse(PressayCommandModePolicy.canWriteBack(replace, null, null))
    assertFalse(PressayCommandModePolicy.canWriteBack(replace, "", ""))
    // insert: Inserts the cursor when no selection exists at the press time, and still when no selection exists during writing; new text without materials does not overwrite the existing materials.
    assertTrue(PressayCommandModePolicy.canWriteBack(insert, null, null))
    assertTrue(PressayCommandModePolicy.canWriteBack(insert, null, ""))
    assertFalse(PressayCommandModePolicy.canWriteBack(insert, null, "后来选中的字"))
    assertFalse(PressayCommandModePolicy.canWriteBack(insert, null, " "))
    assertFalse(PressayCommandModePolicy.canWriteBack(insert, "素材", "素材"))
    assertFalse(PressayCommandModePolicy.canWriteBack(insert, "素材", null))
  }

  @Test fun 测试用例前提来自账号列表保持原顺序() {
    // At most 3 items, with a fixed order for accounts; only the bad item will be removed.
    assertEquals(listOf("en-US", "ja", "zh-CN"), PressayTranslationTargets.parse(listOf("en-US", "ja", null, 3, "", "en-US", "zh-CN", "de")))
    assertEquals(emptyList<String>(), PressayTranslationTargets.parse(null))
    assertTrue(PressayTranslationTargets.accepts("ja", listOf("en-US", "ja")))
    assertFalse(PressayTranslationTargets.accepts("de", listOf("en-US", "ja")))
    assertFalse(PressayTranslationTargets.accepts("", listOf("")))
    assertFalse(PressayTranslationTargets.accepts("ja", emptyList()))
  }

  @Test fun 翻译交付如字典般但未进行原始恢复观察窗口未开启() {
    // The translation result for raw_recovery does not include the host; the spoken original text is written directly as is; translation does not open the dictionary observation window.
    assertFalse(PressayTranslationTargets.writesHost(PressayRunMode.TRANSLATION, "raw_recovery"))
    assertTrue(PressayTranslationTargets.writesHost(PressayRunMode.TRANSLATION, "formatted"))
    assertTrue(PressayTranslationTargets.writesHost(PressayRunMode.DICTATION, "raw_recovery"))
    assertTrue(PressayTranslationTargets.opensObservation(PressayRunMode.DICTATION))
    assertFalse(PressayTranslationTargets.opensObservation(PressayRunMode.TRANSLATION))
    assertFalse(PressayTranslationTargets.opensObservation(PressayRunMode.COMMAND))
  }

  @Test fun 编辑指令来自稳定转录从未从空运行中获取() {
    // Instructions take stable transcription without final editing; transcription is empty and sent to editing; both are empty, indicating no instructions.
    assertEquals("翻译成英文", PressayCommandModePolicy.instruction(" 翻译成英文 ", "Translate it to English."))
    assertEquals("Translate it to English.", PressayCommandModePolicy.instruction("  ", "Translate it to English."))
    assertNull(PressayCommandModePolicy.instruction("", " "))
    assertEquals(
      600,
      PressayCommandModePolicy.instruction("x".repeat(600), "")!!.length
    )
  }

  @Test fun 只有模式和指令详情均已知时历史记录才携带它们() {
    // New record mandatory writing mode; if one instruction details is missing, details are not lost, and the result is not affected (storage historical lines).
    assertEquals(mapOf("mode" to "dictation"), PressayCommandModePolicy.historyFields(PressayRunMode.DICTATION, "选区", "指令"))
    assertEquals(
      mapOf("mode" to "command", "command" to mapOf("original" to "明天开会", "instruction" to "翻译成英文")),
      PressayCommandModePolicy.historyFields(PressayRunMode.COMMAND, "明天开会", "翻译成英文")
    )
    assertEquals(mapOf("mode" to "command"), PressayCommandModePolicy.historyFields(PressayRunMode.COMMAND, null, "翻译成英文"))
    assertEquals(mapOf("mode" to "command"), PressayCommandModePolicy.historyFields(PressayRunMode.COMMAND, "明天开会", ""))
    // Write the entry mode for "run" separately from the oral field; the selection and instructions have nothing to do with it.
    assertEquals(
      mapOf("mode" to "dictation", "inputMode" to "translation"),
      PressayCommandModePolicy.historyFields(PressayRunMode.TRANSLATION, "选区", "指令")
    )
  }

  @Test fun 暖运行票绑定于发行者不跨账号() {
    val owner = PressayAuthSnapshot("owner-a", "token")
    val other = owner.copy(ownerId = "owner-b")
    val missing = owner.copy(ownerId = null)
    // TTL is sufficient, but the account has been changed: the ticket is invalid; the owner is missing (not logged in, auth.json cannot be read). It cannot be claimed either.
    assertTrue(PressayWarmTicketPolicy.usable(owner, owner, remainingMs = 30_000, minRemainingMs = 20_000))
    assertFalse(PressayWarmTicketPolicy.usable(owner, other, remainingMs = 30_000, minRemainingMs = 20_000))
    assertFalse(PressayWarmTicketPolicy.usable(missing, missing, remainingMs = 30_000, minRemainingMs = 20_000))
    assertFalse(PressayWarmTicketPolicy.usable(owner, missing, remainingMs = 30_000, minRemainingMs = 20_000))
    assertFalse(PressayWarmTicketPolicy.usable(missing, owner, remainingMs = 30_000, minRemainingMs = 20_000))
    // The same account still requires a TTL that has not arrived.
    assertFalse(PressayWarmTicketPolicy.usable(owner, owner, remainingMs = 19_999, minRemainingMs = 20_000))
  }

  @Test fun 遗留语音面板ID合并为单个语音面无重复() {
    val typing = setOf("ime:en-US:qwerty", "ime:zh-CN:pinyin-qwerty")
    // In-situ convergence: The position where the straight writing surface becomes the only voice surface, the editing area surface appears for the second time and is deduplicated; the order is switched according to the segmentation order of the switch bar.
    assertEquals(
      listOf("ime:en-US:qwerty", "voice"),
      PressayKeyboardRoster.normalizeEnabledIds(listOf("ime:en-US:qwerty", "voice-direct", "voice-composer"), typing)
    )
    assertEquals(
      listOf("voice", "ime:en-US:qwerty"),
      PressayKeyboardRoster.normalizeEnabledIds(listOf("voice-composer", "voice", "ime:en-US:qwerty"), typing)
    )
    // Unknown id only leaves that line, does not clear the entire table, and does not return to the default table.
    assertEquals(
      listOf("voice"),
      PressayKeyboardRoster.normalizeEnabledIds(listOf("voice", "voice-legacy-x", "ime:xx-XX:unknown"), typing)
    )
    // The default list is always set to one item: Voice interface.
    val english = "ime:en-US:qwerty"
    val enabled = listOf(english, "voice")
    assertEquals("voice", PressayKeyboardRoster.initialPane(enabled, english, null))
    assertEquals(english, PressayKeyboardRoster.initialPane(enabled, english, english))
    assertEquals(english, PressayKeyboardRoster.initialPane(listOf(english), "voice", null))
    assertEquals(listOf("voice"), PressayKeyboardRoster.defaultEnabledIds())
  }

  @Test fun 选中键盘迁移将遗留语音面板移到单个语音面() {
    assertEquals("voice", PressayKeyboardRoster.migrateSelectedId("voice-direct"))
    assertEquals("voice", PressayKeyboardRoster.migrateSelectedId("voice-composer"))
    assertEquals("voice", PressayKeyboardRoster.migrateSelectedId("voice"))
    assertEquals("ime:en-US:qwerty", PressayKeyboardRoster.migrateSelectedId("ime:en-US:qwerty"))
    assertNull(PressayKeyboardRoster.migrateSelectedId(null))
    assertTrue(PressayKeyboardRoster.isVoicePane("voice"))
    assertFalse(PressayKeyboardRoster.isVoicePane("voice-direct"))
    assertFalse(PressayKeyboardRoster.isVoicePane("ime:en-US:qwerty"))
  }

  @Test fun 直接提交需要可见的键盘和实时连接() {
    assertTrue(
      PressayDetachedDeliveryPolicy.canCommitDirect(
        keyboardVisible = true,
        detachedFromUi = false,
        connectionAvailable = true
      )
    )
    // The hidden final state can be retained, but the old InputConnection must never be used as a deliverable target again.
    assertFalse(
      PressayDetachedDeliveryPolicy.canCommitDirect(
        keyboardVisible = false,
        detachedFromUi = false,
        connectionAvailable = true
      )
    )
    assertFalse(
      PressayDetachedDeliveryPolicy.canCommitDirect(
        keyboardVisible = true,
        detachedFromUi = true,
        connectionAvailable = true
      )
    )
    assertFalse(
      PressayDetachedDeliveryPolicy.canCommitDirect(
        keyboardVisible = true,
        detachedFromUi = false,
        connectionAvailable = false
      )
    )
  }

  @Test fun 捕获披露仅需麦克风权限() {
    // Recording only requires microphone permission: Notifications and switch functions are no longer required for recording.
    assertNull(PressayCaptureDisclosure(microphoneGranted = true).blocker())
    assertEquals(
      PressayCaptureBlocker.MICROPHONE_PERMISSION,
      PressayCaptureDisclosure(microphoneGranted = false).blocker()
    )
  }

  @Test fun 生成阶段保持结果与六个可见状态正交() {
    assertEquals(6, PressayRunPhase.entries.size)
    assertTrue(PressayRunPhase.IDLE.canTransitionTo(PressayRunPhase.PREPARING))
    assertTrue(PressayRunPhase.REFINING.canTransitionTo(PressayRunPhase.IDLE))
    // Sustained → idle is immediate settlement: Active termination is completed at the moment of stopping; normal stop requires entering a state of preparation and waiting for complete ASR.
    assertTrue(PressayRunPhase.SUSTAINED.canTransitionTo(PressayRunPhase.IDLE))
    // Preparation required for recording: The standby state cannot directly enter the recording mode. Permissions and connections are determined in that section of the ruling.
    assertFalse(PressayRunPhase.IDLE.canTransitionTo(PressayRunPhase.SUSTAINED))
    assertNull(PressayRunPhase.fromWireValue("listening"))
    assertNull(PressayRunPhase.fromWireValue("connecting"))
    assertNull(PressayRunPhase.fromWireValue("completed"))
    assertNull(PressayRunPhase.fromWireValue("error"))
    assertNull(PressayRunPhase.fromWireValue("cancelled"))
  }

  @Test fun 无言是唯一的静默通道终态() {
    assertTrue(PressayChannelOutcomePolicy.isSilentEmpty("no_speech_detected"))
    assertFalse(PressayChannelOutcomePolicy.isSilentEmpty("upstream_unavailable"))
    assertFalse(PressayChannelOutcomePolicy.isSilentEmpty("internal_error"))
  }

  @Test fun 连接失败使用已验证的网络边界保留原始原因() {
    assertEquals(
      PressayConnectionFailureKind.NETWORK,
      PressayConnectionFailurePolicy.classify(validatedNetworkAvailable = false)
    )
    assertEquals(
      PressayConnectionFailureKind.SERVICE,
      PressayConnectionFailurePolicy.classify(validatedNetworkAvailable = true)
    )
  }

  @Test fun 语音连接失败原因来自结构化状态首次离线() {
    val reason = PressaySpeechConnectFailurePolicy::reason
    // Device offline priority: Even if the provider returns a rejection, only "network_unavailable" will be reported (server-side issues are not counted as alarms).
    assertEquals(
      PressaySpeechConnectFailureReason.NETWORK_UNAVAILABLE,
      reason(false, PressayProviderConnectFailure.HttpStatus(401))
    )
    assertEquals(PressaySpeechConnectFailureReason.TIMEOUT, reason(true, PressayProviderConnectFailure.Timeout))
    for (code in listOf(401, 402, 403)) {
      assertEquals(
        PressaySpeechConnectFailureReason.AUTHENTICATION_FAILED,
        reason(true, PressayProviderConnectFailure.HttpStatus(code))
      )
    }
    for (code in listOf(429, 500, 503, 101)) {
      assertEquals(
        PressaySpeechConnectFailureReason.SERVICE_UNAVAILABLE,
        reason(true, PressayProviderConnectFailure.HttpStatus(code))
      )
    }
    // In the protocol, failed frames follow the non-retry determination of the adapter, without reading the provider's documentation.
    assertEquals(
      PressaySpeechConnectFailureReason.AUTHENTICATION_FAILED,
      reason(true, PressayProviderConnectFailure.Rejected(credentialRejected = true))
    )
    assertEquals(
      PressaySpeechConnectFailureReason.SERVICE_UNAVAILABLE,
      reason(true, PressayProviderConnectFailure.Rejected(credentialRejected = false))
    )
    assertEquals(PressaySpeechConnectFailureReason.SERVICE_UNAVAILABLE, reason(true, PressayProviderConnectFailure.Closed))
    assertEquals(PressaySpeechConnectFailureReason.UNKNOWN, reason(true, PressayProviderConnectFailure.Unknown))
  }

  @Test fun 连接失败以供应商的首个结果为边界而非首帧音频() {
    // cached audio is sent upon connection establishment: the gate only checks if the provider has sent any recognition or progress messages, not the audio itself.
    val beforeResult = PressaySpeechConnectAttempts()
    beforeResult.open(1, "soniox")
    beforeResult.settle(1, ProviderDecodeEvent.Ready)
    beforeResult.settle(1, ProviderDecodeEvent.Failure(retryable = false))
    assertEquals("soniox", beforeResult.claimFailure(1))
    // Only one claim per attempt: subsequent close callbacks for the same socket will not be reported.
    assertNull(beforeResult.claimFailure(1))

    for (result in listOf(
      ProviderDecodeEvent.AudioProgress(120.0),
      ProviderDecodeEvent.Transcript("hi", null, isFinal = false),
      ProviderDecodeEvent.Finalized
    )) {
      val afterResult = PressaySpeechConnectAttempts()
      afterResult.open(2, "bailian")
      afterResult.settle(2, result)
      assertNull(result.toString(), afterResult.claimFailure(2))
    }

    // The delayed old socket cannot be closed or reclaimed; establish a connection deadline (without serial number) to reclaim the current attempt.
    val replaced = PressaySpeechConnectAttempts()
    replaced.open(3, "soniox")
    replaced.open(4, "bailian")
    replaced.settle(3, ProviderDecodeEvent.AudioProgress(10.0))
    assertNull(replaced.claimFailure(3))
    assertEquals("bailian", replaced.claimFailure(null))
    // After switching or clearing the gate, no further reports will be sent.
    replaced.open(5, "soniox")
    replaced.clear()
    assertNull(replaced.claimFailure(null))
  }

  @Test fun 提供者Socket失败使用握手状态或异常类型never消息文本() {
    assertEquals(
      PressayProviderConnectFailure.HttpStatus(403),
      PressayProviderConnectFailure.ofSocketFailure(403, java.io.IOException("timeout"))
    )
    assertEquals(
      PressayProviderConnectFailure.Timeout,
      PressayProviderConnectFailure.ofSocketFailure(null, java.net.SocketTimeoutException())
    )
    // The text states that a timeout is not considered a timeout: the reason lies solely in the structured type mapping.
    assertEquals(
      PressayProviderConnectFailure.Unknown,
      PressayProviderConnectFailure.ofSocketFailure(null, java.io.IOException("timeout"))
    )
  }

  @Test fun 语音连接失败仅携带合同字段() {
    val body = PressayWirePayloads.speechConnectFailed(
      "00112233-4455-4677-8899-aabbccddeeff",
      "1.0",
      "bailian",
      PressaySpeechConnectFailureReason.AUTHENTICATION_FAILED
    )
    assertEquals(
      setOf("eventId", "name", "platform", "clientVersion", "speechProvider", "reason"),
      body.keys().asSequence().toSet()
    )
    assertEquals("speech_connect_failed", body.getString("name"))
    assertEquals("authentication_failed", body.getString("reason"))
  }

  /**
   * Native consumption of session expiration signals.
   *
   * The IME cannot read the contract package; it can only rely on the shared sample provided in packages/contracts/fixtures/reauth-signal.json.
   * IME not renewed: This determination has been broken. Users will only see the rewritten version and voice function failing silently, without knowing they can return to the host app to log in again.
   */
  @Test fun 冻结重认证信号已被IME消耗() {
    val path = System.getProperty("pressay.reauthSignalFixture")
      ?: error("缺少 pressay.reauthSignalFixture 系统属性")
    val fixture = JSONObject(File(path).readText())
    val status = fixture.getInt("status")
    val code = fixture.getJSONObject("frozen").getString("code")
    val expected = PressayClientAction.valueOf(fixture.getString("action").uppercase())

    // Production decision path: IME short-circuits based on status, and the code in the body must also lead to the same action.
    assertEquals(expected, PressayHttpFailurePolicy.action(status, null))
    assertEquals(expected, PressayClientAction.forCode(code))
    assertEquals(expected, PressayHttpFailurePolicy.action(status, "{\"code\":\"$code\"}"))
    // Diagnostic fields are not used in the decision-making: the value of message is equal to making the text compatible with the commitments.
    assertEquals(expected, PressayHttpFailurePolicy.action(status, "{\"code\":\"$code\",\"message\":\"anything\"}"))
  }

  @Test fun HTTP失败保持合同动作而非成为套接字失败() {
    assertEquals(PressayClientAction.REAUTH, PressayHttpFailurePolicy.action(401, null))
    assertEquals(
      PressayClientAction.WAIT_QUOTA,
      PressayHttpFailurePolicy.action(429, "{\"code\":\"quota_exhausted\"}")
    )
    assertEquals(
      PressayClientAction.RETRY_LATER,
      PressayHttpFailurePolicy.action(503, "{\"code\":\"upstream_unavailable\"}")
    )
  }

  @Test fun 配额使用仅服务器级别需真实升级() {
    val period = "2026-08-31T00:00:00.000Z"
    assertEquals(
      PressayQuotaNotice("exhausted", period),
      PressayQuotaNoticePolicy.afterDelivery(
        PressayQuotaSnapshot("low", period),
        PressayQuotaSnapshot("exhausted", period),
        "owner-1",
        null,
        null,
        null
      )
    )
    assertNull(
      PressayQuotaNoticePolicy.afterDelivery(
        PressayQuotaSnapshot("exhausted", period),
        PressayQuotaSnapshot("exhausted", period),
        "owner-1",
        null,
        null,
        null
      )
    )
    assertNull(
      PressayQuotaNoticePolicy.afterDelivery(
        PressayQuotaSnapshot("low", period),
        PressayQuotaSnapshot("exhausted", period),
        "owner-1",
        "owner-1",
        period,
        "exhausted"
      )
    )
    assertNull(
      PressayQuotaNoticePolicy.afterDelivery(
        PressayQuotaSnapshot("none", "2026-08-24T00:00:00.000Z"),
        PressayQuotaSnapshot("low", period),
        "owner-1",
        null,
        null,
        null
      )
    )
    // device.json: Retained across logouts; A's current cycle has read the upgrade notification and cannot override B's notification.
    assertEquals(
      PressayQuotaNotice("exhausted", period),
      PressayQuotaNoticePolicy.afterDelivery(
        PressayQuotaSnapshot("low", period),
        PressayQuotaSnapshot("exhausted", period),
        "owner-b",
        "owner-a",
        period,
        "exhausted"
      )
    )
  }

  @Test fun 实时配额接收需剩余字数不报告耗尽() {
    val period = "2026-11-30T00:00:00.000Z"
    val before = PressayQuotaSnapshot("none", period, realtime = true, remaining = 1001)
    val low = PressayQuotaSnapshot("low", period, realtime = true, remaining = 800)
    val exhausted = PressayQuotaSnapshot("exhausted", period, realtime = true, remaining = -200)
    assertEquals(
      PressayQuotaNotice("low", period, remaining = 800),
      PressayQuotaNoticePolicy.afterDelivery(before, low, "owner", null, null, null)
    )
    assertNull(PressayQuotaNoticePolicy.afterDelivery(before, exhausted, "owner", null, null, null))
    assertNull(PressayQuotaNoticePolicy.afterDelivery(low, low, "owner", null, null, null))
  }

  @Test fun 配额确认需相同可见宿主会话() {
    assertTrue(PressayQuotaNoticeVisibility.canAcknowledge(4, 4, keyboardVisible = true))
    assertFalse(PressayQuotaNoticeVisibility.canAcknowledge(4, 5, keyboardVisible = true))
    assertFalse(PressayQuotaNoticeVisibility.canAcknowledge(4, 4, keyboardVisible = false))
  }

  @Test fun 进入安全输入时取消准备而已确认的任务只丢弃一次() {
    assertEquals(
      PressaySecureTransitionOutcome.NONE,
      PressaySecureTransitionPolicy.outcome(recording = false, confirmed = false, detachedFromUi = false)
    )
    assertEquals(
      PressaySecureTransitionOutcome.CANCELLED,
      PressaySecureTransitionPolicy.outcome(recording = true, confirmed = false, detachedFromUi = false)
    )
    assertEquals(
      PressaySecureTransitionOutcome.DISCARDED,
      PressaySecureTransitionPolicy.outcome(recording = true, confirmed = true, detachedFromUi = false)
    )
    assertEquals(
      PressaySecureTransitionOutcome.DISCARDED,
      PressaySecureTransitionPolicy.outcome(recording = false, confirmed = false, detachedFromUi = true)
    )

    val gate = PressaySecureDiscardGate()
    assertTrue(gate.claim(7, keyboardVisible = true, secureInput = true, hadConfirmedRun = true))
    // stop/cancel/terminal can race, but the same secure host session gets one visible receipt.
    assertFalse(gate.claim(7, keyboardVisible = true, secureInput = true, hadConfirmedRun = true))
    assertFalse(gate.claim(8, keyboardVisible = false, secureInput = true, hadConfirmedRun = true))
    assertFalse(gate.claim(8, keyboardVisible = true, secureInput = false, hadConfirmedRun = true))
    assertFalse(gate.claim(8, keyboardVisible = true, secureInput = true, hadConfirmedRun = false))
    assertTrue(gate.claim(8, keyboardVisible = true, secureInput = true, hadConfirmedRun = true))
  }

  @Test fun 捕获中断是终态而非静音音频循环() {
    assertEquals("microphone_busy", PressayNativeCaptureTerminal.MICROPHONE_BUSY.wireValue)
    assertEquals("user_stopped", PressayNativeCaptureTerminal.USER_STOPPED.wireValue)
    assertFalse(PressayAudioInterruptionPolicy.isFatalReadResult(0))
    assertTrue(PressayAudioInterruptionPolicy.isFatalReadResult(-1))
    assertTrue(PressayAudioInterruptionPolicy.isFatalSilencing(true))
    assertFalse(PressayAudioInterruptionPolicy.isFatalSilencing(false))
    assertTrue(PressayAudioInterruptionPolicy.isFatalFocusChange(-1, -1, -2, -3))
    assertTrue(PressayAudioInterruptionPolicy.isFatalFocusChange(-2, -1, -2, -3))
    assertTrue(PressayAudioInterruptionPolicy.isFatalFocusChange(-3, -1, -2, -3))
    assertFalse(PressayAudioInterruptionPolicy.isFatalFocusChange(1, -1, -2, -3))
  }

  @Test fun 持续时间提示锁定19分钟1950和20分钟() {
    for (phase in listOf(PressayRunPhase.SUSTAINED)) {
      assertEquals(
        PressayDurationCue.NONE,
        PressayDurationPolicy.cueAt(phase, PressaySpeechTiming.WARNING_AT_MS - 1)
      )
      assertEquals(
        PressayDurationCue.GENTLE,
        PressayDurationPolicy.cueAt(phase, PressaySpeechTiming.WARNING_AT_MS)
      )
      assertEquals(
        PressayDurationCue.GENTLE,
        PressayDurationPolicy.cueAt(
          phase,
          PressaySpeechTiming.MAX_RUN_MS - PressaySpeechTiming.URGENT_COUNTDOWN_MS - 1
        )
      )
      assertEquals(
        PressayDurationCue.URGENT,
        PressayDurationPolicy.cueAt(
          phase,
          PressaySpeechTiming.MAX_RUN_MS - PressaySpeechTiming.URGENT_COUNTDOWN_MS
        )
      )
      assertEquals(
        PressayDurationCue.STOP,
        PressayDurationPolicy.cueAt(phase, PressaySpeechTiming.MAX_RUN_MS)
      )
    }
    assertEquals(
      PressayDurationCue.NONE,
      PressayDurationPolicy.cueAt(PressayRunPhase.REFINING, PressaySpeechTiming.MAX_RUN_MS)
    )
  }

  @Test fun 打字触觉仅在开启时每次按键触发一次() {
    var pulses = 0
    PressayTypingFeedback.pulse(false) { pulses++ }
    assertEquals(0, pulses)
    PressayTypingFeedback.pulse(true) { pulses++ }
    assertEquals(1, pulses)
    PressayTypingFeedback.pulse(false) { pulses++ }
    assertEquals(1, pulses)
  }

  @Test fun 震动权限被拒或设备不支持时静默跳过且允许后续按键() {
    PressayTypingFeedback.pulse(true) { throw SecurityException() }
    PressayTypingFeedback.pulse(true) { throw UnsupportedOperationException() }
    var pulses = 0
    PressayTypingFeedback.pulse(true) { pulses++ }
    assertEquals(1, pulses)
  }

  @Test fun 通知仅限当前捕获所有者停止控制器() {
    val first = Any()
    val second = Any()
    var firstStops = 0
    var secondStops = 0
    PressayCaptureStopController.register(first) { firstStops += 1 }
    PressayCaptureStopController.register(second) { secondStops += 1 }

    PressayCaptureStopController.unregister(first)
    PressayCaptureStopController.stop()
    assertEquals(0, firstStops)
    assertEquals(1, secondStops)

    PressayCaptureStopController.unregister(second)
    PressayCaptureStopController.stop()
    assertEquals(1, secondStops)
  }
}
