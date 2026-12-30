package com.deepflywheel.pressay

import java.io.File
import java.lang.reflect.Modifier
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Android IME account isolation behavior access control.
 *
 * Three Criteria for Judgment:
 * Network Disconnection Gate: Before proceeding to the main text/word list, the owner captured at the time of initiation must be equal to the owner in the same auth.json snapshot.
 * Captured when the ticket owner initiates the process: HTTP round-trip for account switching. The ticket becomes invalid at both the drop-off and pickup points.
 * - rebind Clear integrity: Each account-level memory field of PressayKeyboardService must be cleared at the account merge point.
 *   Test failed when new fields are tested without classification (structural assertion, see the list below).
 */
class PressayAccountIsolationTest {

  @Test fun 数据发送同意仅对当前账号生效且能读取历史记录() {
    val device = JSONObject("""{"consentOwnerIds":["owner-a"],"consentOwnerId":"legacy-owner"}""")
    assertTrue(hasDataSendingConsent(device, "owner-a"))
    assertTrue(hasDataSendingConsent(device, "legacy-owner"))
    assertFalse(hasDataSendingConsent(device, "owner-b"))
    assertFalse(hasDataSendingConsent(device, null))
    assertFalse(hasDataSendingConsent(JSONObject(), "owner-a"))
    val invalid = JSONObject("""{"consentOwnerIds":["owner-a",17],"consentOwnerId":17}""")
    assertFalse(hasDataSendingConsent(invalid, "owner-a"))
    assertFalse(hasDataSendingConsent(invalid, "17"))
  }

  // MARK: Out-of-network gate (A-01)

  @Test fun 发起与发送请求之间更换账号时阻止请求正文发送() {
    assertTrue(PressayOutboundOwnerGate.allows("owner-a", "owner-a"))
    assertFalse(PressayOutboundOwnerGate.allows("owner-a", "owner-b"))
    // Uncaptured owner (text temporarily stored when not logged in) not published online; snapshot does not reveal the owner, also not published online.
    assertFalse(PressayOutboundOwnerGate.allows(null, null))
    assertFalse(PressayOutboundOwnerGate.allows(null, "owner-a"))
    assertFalse(PressayOutboundOwnerGate.allows("owner-a", null))
  }

  @Test fun 一次读取认证快照同时取得账号归属和令牌() {
    val auth = JSONObject()
      .put("userId", "owner-a")
      .put("session", JSONObject().put("accessToken", "token-a"))
    val snapshot = PressayAuthSnapshot.of(auth)
    assertEquals("owner-a", snapshot.ownerId)
    assertEquals("token-a", snapshot.accessToken)

    // Neither empty (no login, container damaged), rather both are empty, not half old and half new.
    val empty = PressayAuthSnapshot.of(null)
    assertNull(empty.ownerId)
    assertNull(empty.accessToken)
    val blank = PressayAuthSnapshot.of(JSONObject().put("userId", "").put("session", JSONObject()))
    assertNull(blank.ownerId)
    assertNull(blank.accessToken)
  }

  @Test fun 改写客户端从同一快照取得账号归属和令牌后检查能否发送正文() {
    val source = sourceOf("PressayRewriteClient.kt")
    // Same-origin snapshot: The network thread reads auth.json only once; reads ownerId()/accessToken() separately, then returns.
    assertTrue("改写出网必须走 store.authSnapshot()", source.contains("store.authSnapshot()"))
    assertTrue("改写出网必须过 PressayOutboundOwnerGate", source.contains("PressayOutboundOwnerGate.allows("))
    assertFalse("改写路径不得再现读 store.ownerId()（词表/偏好都用快照 owner）", source.contains("store.ownerId()"))
    assertFalse("改写路径不得再单独现读 store.accessToken()", source.contains("store.accessToken()"))
  }

  // MARK: Captured by the ticket owner at initiation (A-02)

  @Test fun 票据请求往返期间切换账号会使旧账号签发的票据失效() {
    // Take a snapshot before initiation; the host app switches accounts during HTTP round-trip; the ticket owner's drop to the slot/collection of the captured value is inevitably unequal.
    val issued = PressayAuthSnapshot.of(
      JSONObject().put("userId", "owner-a").put("session", JSONObject().put("accessToken", "token-a"))
    )
    assertTrue(PressayWarmTicketPolicy.usable(issued, issued, remainingMs = 300_000, minRemainingMs = 20_000))
    assertFalse(PressayWarmTicketPolicy.usable(issued, issued.copy(ownerId = "owner-b"), remainingMs = 300_000, minRemainingMs = 20_000))
    assertFalse(PressayWarmTicketPolicy.usable(issued, PressayAuthSnapshot(null, null), remainingMs = 300_000, minRemainingMs = 20_000))
  }

  @Test fun 同账号重新登录后不复用旧会话的预热票() {
    val issued = PressayAuthSnapshot("owner-a", "old")
    val current = issued.copy(accessToken = "new")
    assertFalse(PressayWarmTicketPolicy.usable(issued, current, remainingMs = 300_000, minRemainingMs = 20_000))
    val missing = current.copy(accessToken = null)
    assertFalse(PressayWarmTicketPolicy.usable(missing, missing, remainingMs = 300_000, minRemainingMs = 20_000))
  }

  @Test fun 发出请求前同时记录语音票据的账号归属和令牌() {
    val source = sourceOf("PressayVoiceClient.kt")
    assertTrue("票据请求必须走 store.authSnapshot()", source.contains("store.authSnapshot()"))
    val createTicket = functionBody(source, "private fun createTicket(")
    assertFalse("createTicket 不得在响应解析后现读 store.ownerId()", createTicket.contains("store.ownerId()"))
    assertTrue("Ticket 必须落发起前捕获的 issuedOwnerId", createTicket.contains("issuedOwnerId"))
    // Comparison before falling into the slot (returning to the memory edge): The warm slot only receives tickets that are isWarmUsable; the comparison is retained before retrieval.
    val ensureWarm = functionBody(source, "private fun ensureWarmTicket(")
    assertTrue("暖槽落槽前必须过 isWarmUsable", ensureWarm.contains("isWarmUsable(ticket)"))
    val claimWarm = functionBody(source, "private fun claimWarmTicket(")
    assertTrue("暖槽领取前必须过 isWarmUsable", claimWarm.contains("isWarmUsable("))
  }

  // MARK: rebind Clear integrity (A-03 Structural Assertion)

  /**
   * Account-level memory field → The function responsible for clearing it at the account convergence point.
   *
   * Convergence Chain (verified by the following example): onStartInputView calls each drop*, followed by rebindRunOwner.
   * Therefore, each function within the system is accessible when the account changes.
   */
  private val accountScopedResets = mapOf(
    "voiceClient" to "rebindRunOwner",
    "recording" to "rebindRunOwner",
    "activationPending" to "rebindRunOwner",
    "pendingCapture" to "rebindRunOwner",
    "voiceConfirmed" to "rebindRunOwner",
    "voiceLocked" to "rebindRunOwner",
    "endingLockedTap" to "rebindRunOwner",
    "voiceTargetPackage" to "rebindRunOwner",
    "purchaseRun" to "rebindRunOwner",
    "voiceDetachedFromUi" to "rebindRunOwner",
    // Actions and frozen selections are frozen with the run, and cleared with the account convergence point: The run of a new account cannot inherit the selections of an old account.
    "voiceRunMode" to "rebindRunOwner",
    "frozenSelection" to "rebindRunOwner",
    "rewriteAnchor" to "rebindRunOwner",
    "frozenScope" to "rebindRunOwner",
    "commandHost" to "rebindRunOwner",
    "commandCursor" to "rebindRunOwner",
    "writingContext" to "rebindRunOwner",
    // The translation target is taken from the common translation targets for accounts, frozen with run; the selection of the translation target is part of the old account candidate.
    "translationLanguage" to "rebindRunOwner",
    "translateChoosing" to "rebindRunOwner",
    // Choosing a rewrite range belongs to the old account's held candidate, like choosing a translation target.
    "rewriteChoosing" to "rebindRunOwner",
    "holdHintShowing" to "rebindRunOwner",
    "voicePhase" to "rebindRunOwner",
    "editApplying" to "rebindRunOwner",
    "stopRequested" to "rebindRunOwner",
    "activeRewrite" to "rebindRunOwner",
    "voiceWarning" to "rebindRunOwner",
    "liveText" to "rebindRunOwner",
    "partialText" to "rebindRunOwner",
    "runId" to "rebindRunOwner",
    "runPressedAt" to "rebindRunOwner",
    "runOwnerId" to "rebindRunOwner",
    "runHistoryAuth" to "rebindRunOwner",
    "runMetadata" to "rebindRunOwner",
    // The host context read during the initiation oral statement belongs to the account at the time of initiation and must not be written into the historical records of the new account.
    "runContext" to "rebindRunOwner",
    // The historical landing point text for the pending acknowledgment belongs to an old account, and "Write here" should not be provided on the new account page.
    "pendingLanding" to "rebindRunOwner",
    // The last dictation kept for undo/redo is the account's own text and must not be undone or redone under the new account.
    "dictationUndo" to "rebindRunOwner",
    // The run IDs already counted for dictionary usage belong to the account's runs.
    "dictionaryUsage" to "rebindRunOwner",
    // The host text in the observation window and the words to be acknowledged belong to the account during observation.
    "observation" to "rebindRunOwner",
    "observationOwnerId" to "rebindRunOwner",
    "observationRunId" to "rebindRunOwner",
    "observationHostPackage" to "rebindRunOwner",
    // Reading hint: Carry limit and historical drop point (the text "Write here" is within the action): Removed with the host session, not retained across accounts.
    "noticeScheduler" to "clearNotices",
    "noticeOwner" to "clearNotices",
    "coveredLearning" to "clearNotices",
    "noticeDismiss" to "clearNotices"
  )

  /**
   * Fields explicitly determined to be non-account-level: View skeleton, Typing panel status, Host session level, Device-level configuration cache.
   * Stateless client/handler/runnable constant. Being listed here is an explicit classification decision;
   * No new fields on either side, indicating a test failure, to prevent "new fields being missed".
   */
  private val deviceOrUiScoped = setOf(
    // Switching guidance is completed once per installation, independently of account changes.
    "tutorialPreferences",
    // RN Keyboard Surface Hosting: Both the interface and character group buffering are located on the surface, following the host session rather than the account.
    "surface",
    // The version strategy is shared by installation instances, and listeners only read the current device's ruling.
    "versionPolicyListener",
    // The device-level cancellation listener holds no owner or request data.
    "sessionInvalidated",
    // Writing completed with progress filling the entire window: only interface status, no text content.
    "succeededShowing", "clearSucceeded",
    // Host/input session state.
    "secureInput", "keyboardVisible", "hostSessionGeneration", "pressStartedAt", "noticeSerial",
    // The host selection offsets the editor last reported: no text, only where the cursor is.
    "hostSelectionStart", "hostSelectionEnd",
    // Guided Teaching: Whether the host Pressay itself, the teaching markers drawn last time, are just interface states.
    "hostIsSelf", "renderedCoach",
    // Device-level configuration cache (device.json / keyboard.json): Enabled list, typing surface details, selected items, and safety fallback items.
    "typingKeyboards", "enabledKeyboardIds", "selectedKeyboardId", "lastTypingKeyboardId", "voiceKeyHintSeen",
    // Stateless collaborators, handlers, and runnable constants (do not carry account content; exiting the network is handled by their respective gatekeepers).
    "activationHandler", "showHoldHint",
    // Receiver and service persistence marker for idle preheating bills: does not carry account content.
    "screenOffReceiver", "screenOffRegistered", "destroyed",
    "rewriteClient", "clientEvents", "nativeStrings", "store", "secureDiscardGate",
    "lexemeClient", "observationPoll", "observationGeneration",
    // Record the last collaborator selected for going online: no state, passes the gate as the owner of the run before going online.
    "translationChoice"
  )

  @Test fun 每个键盘服务字段均分类因此新账号范围字段无法跳过重新绑定() {
    val serviceClass = Class.forName(
      "com.deepflywheel.pressay.PressayKeyboardService",
      false,
      javaClass.classLoader
    )
    val actual = serviceClass.declaredFields
      .filter { !it.isSynthetic && !Modifier.isStatic(it.modifiers) }
      .map { it.name.removeSuffix("\$delegate") }
      .toSet()
    val classified = accountScopedResets.keys + deviceOrUiScoped
    assertEquals(
      "字段分类有重叠：账户级与非账户级必须互斥",
      emptySet<String>(),
      accountScopedResets.keys.intersect(deviceOrUiScoped)
    )
    assertEquals(
      "未分类的新字段（请判定账户级并接入清空，或显式列入非账户级）",
      emptySet<String>(),
      actual - classified
    )
    assertEquals(
      "清单里存在已不存在的字段（改名/删除后请同步清单）",
      emptySet<String>(),
      classified - actual
    )
  }

  @Test fun 每项账号范围的字段均被其清空功能重置() {
    val source = sourceOf("PressayKeyboardService.kt")
    val bodies = accountScopedResets.values.toSet().associateWith { name ->
      functionBody(source, "fun $name(")
    }
    for ((field, clearer) in accountScopedResets) {
      val body = bodies.getValue(clearer)
      val reset = Regex("""(^|\W)${Regex.escape(field)}(\s*=(?!=)|\.clear\([^)]*\))""")
      assertTrue("$clearer 必须清空账户级字段 $field", reset.containsMatchIn(body))
    }
  }

  @Test fun 重新绑定必须调用所有清理函数之后才服务新账号() {
    val source = sourceOf("PressayKeyboardService.kt")
    val rebind = functionBody(source, "private fun rebindRunOwner()")
    // The voice client is invalidated along with the warm-up ticket, preventing new accounts from running on top of the old account's run.
    assertTrue(rebind.contains("voiceClient?.cancel()"))
    assertTrue(rebind.contains("activeRewrite?.cancel()"))
    // Whenever (onStartInputView) occurs, first remove the receipt carrying the previous account's text/limit, then switch the owner.
    val appear = functionBody(source, "override fun onStartInputView(")
    val rebindAt = appear.indexOf("rebindRunOwner()")
    assertTrue("onStartInputView 必须调用 rebindRunOwner", rebindAt >= 0)
    val clearAt = appear.indexOf("clearNotices()")
    assertTrue("onStartInputView 必须在 rebind 前清空全部通知", clearAt in 0 until rebindAt)
    assertTrue("账户汇合点自身必须清空全部通知", rebind.contains("clearNotices()"))
  }

  // MARK: Source file location and function body extraction

  private fun sourceOf(fileName: String): String {
    val relative = "src/main/java/com/deepflywheel/pressay/$fileName"
    var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
    while (dir != null) {
      for (candidate in listOf(File(dir, relative), File(dir, "app/$relative"))) {
        if (candidate.isFile) return candidate.readText()
      }
      dir = dir.parentFile
    }
    error("找不到 $fileName（user.dir=${System.getProperty("user.dir")}）")
  }

  /** The first balancing block starting from [marker], where `{` represents the identifier for this component. In this repository’s Kotlin sources, `{` literal values are not embedded anywhere. */
  private fun functionBody(source: String, marker: String): String {
    val start = source.indexOf(marker)
    require(start >= 0) { "源文件里找不到 $marker" }
    val braceStart = source.indexOf('{', start)
    require(braceStart >= 0) { "$marker 后没有函数体" }
    var depth = 0
    for (index in braceStart until source.length) {
      when (source[index]) {
        '{' -> depth += 1

        '}' -> {
          depth -= 1
          if (depth == 0) return source.substring(braceStart, index + 1)
        }
      }
    }
    error("$marker 的函数体括号不配平")
  }
}
