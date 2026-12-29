package com.deepflywheel.pressay

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * File-level discipline: Readers only move bytes, and damages are isolated and retained by the writer, with the original bytes preserved.
 * Full rewrite atom; log compression according to the contract compactHistoryLog semantics; directory names encoded using encodeURIComponent.
 * Pure JVM: `PressayStore` relies only on `java.io.File` and `org.json`, no Robolectric is required.
 */
class PressayStoreTest {
  @Test fun learningUndoFiltersPendingTermsAndPreservesExistingReadings() {
    val entries = PressayLearning.entries(null, null)
    assertNull(PressayLearning.prepare(entries, "Pressay", "ｐｒｅｓｓａｙ"))
    val first = PressayLearning.prepare(entries, "Pressay", "Press say")!!
    assertNull(PressayLearning.prepare(entries, "PRESSAY", "press SAY"))
    val second = PressayLearning.prepare(entries, "Pressay", "Press way")!!
    assertEquals("Press say", second.getJSONArray("previous").getString(0))
    assertFalse(PressayLearning.matches(entries, first))
    assertTrue(PressayLearning.matches(entries, second))
    val undo = JSONObject().put("op", "undo").put("targets", JSONArray().put(first.getString("id")))
    assertTrue(PressayLearning.entries(null, "$first\n$undo").isEmpty())
    assertEquals("DeepFly…rkspace", PressayLearning.short("DeepFlywheelWorkspace"))
  }

  @get:Rule
  val temporary = TemporaryFolder()

  private fun temporaryStore(): PressayStore = PressayStore(temporary.newFolder())

  @Test
  fun 按键和候选触觉默认开启并跟随主应用开关且键盘隐藏后不再振动() {
    val store = temporaryStore()
    assertTrue(shouldVibrateForKeyPress(store, keyboardVisible = true))
    assertTrue(store.writeAtomic(store.deviceFile, """{"keyboardHaptics":false}"""))
    assertFalse(shouldVibrateForKeyPress(store, keyboardVisible = true))
    assertTrue(store.writeAtomic(store.deviceFile, """{"keyboardHaptics":true}"""))
    assertTrue(shouldVibrateForKeyPress(store, keyboardVisible = true))
    assertFalse(shouldVibrateForKeyPress(store, keyboardVisible = false))
  }

  @Test
  fun 迁移只接受共享历史格式可读的条目和独立墓碑() {
    fun entry() = JSONObject().put("id", "same").put("status", "closed").put("text", "原文")
      .put("appName", JSONObject.NULL).put("detectedLanguage", JSONObject.NULL)
      .put("durationMs", 0).put("wordCount", 0).put("createdAt", "2024-02-29T23:59:59.123Z")
    assertTrue(PressayAccountDatabase.entry(entry()))
    for (key in entry().keys()) {
      assertFalse(key, PressayAccountDatabase.entry(entry().apply { remove(key) }))
    }
    for ((key, value) in listOf(
      "id" to "", "status" to "unknown", "text" to true, "appName" to false, "detectedLanguage" to 1,
      "durationMs" to -1, "wordCount" to 1.5, "wordCount" to "3", "wordCount" to 9007199254740992L,
      "createdAt" to "2026-02-29T00:00:00Z", "createdAt" to "2024-02-29T59:59:59Z"
    )) {
      assertFalse(key, PressayAccountDatabase.entry(entry().put(key, value)))
    }
    val date = "2026-01-01T12:00:00Z"
    assertTrue(PressayAccountDatabase.tombstone(JSONObject().put("id", "same").put("deletedAt", date)))
    assertFalse(PressayAccountDatabase.tombstone(entry().put("status", 123).put("deletedAt", date)))
  }

  @Test
  fun 取票预热及事件请求遇到401仅清除原凭据且不删除账户数据() {
    val store = temporaryStore()
    store.authFile.writeText("""{"userId":"u1","session":{"accessToken":"current"}}""")
    store.accountDirectory("u1").mkdirs()
    assertFalse(PressayVersionPolicy.rejectSession(store, 401, null))
    assertFalse(PressayVersionPolicy.rejectSession(store, 401, "Bearer stale"))
    assertFalse(PressayVersionPolicy.rejectSession(store, 503, "Bearer current"))
    assertEquals("current", store.accessToken())
    assertTrue(PressayVersionPolicy.rejectSession(store, 401, "Bearer current"))
    assertNull(store.accessToken())
    assertTrue(store.accountDirectory("u1").exists())
  }

  @Test
  fun 键盘先收到已删除回执时仅为匹配的会话登记待删目录() {
    val store = temporaryStore()
    store.authFile.writeText("""{"userId":"u1","session":{"accessToken":"current"}}""")
    assertFalse(PressayVersionPolicy.rejectSession(store, 401, "Bearer old", "1"))
    assertFalse(store.hasPendingDeletion("u1"))
    assertTrue(PressayVersionPolicy.rejectSession(store, 401, "Bearer current", "1"))
    assertTrue(store.hasPendingDeletion("u1"))
    assertFalse(store.authFile.exists())
  }

  @Test
  fun 指令401只使发出请求的会话失效() {
    val store = temporaryStore()
    store.authFile.parentFile?.mkdirs()
    store.authFile.writeText("""{"userId":"u1","session":{"accessToken":"old","expiresAt":"2099-01-01T00:00:00Z"}}""")
    store.accountDirectory("u1").mkdirs()

    // A late 401 for a token that is no longer current (re-signed in or another account) leaves the new session alone.
    assertFalse(store.invalidateSession("stale"))
    assertTrue(store.authFile.exists())

    assertTrue(store.invalidateSession("old"))
    assertFalse(store.authFile.exists())
    assertNull(store.authSnapshot().accessToken)
    // Account data stays for the same account to sign back in.
    assertTrue(store.accountDirectory("u1").exists())
    assertFalse(store.invalidateSession("old"))
  }

  @Test
  fun 按独立删除标记重试且保留其他账号数据() {
    val root = temporary.newFolder()
    val store = PressayStore(root)
    val old = store.accountDirectory("old")
    val current = store.accountDirectory("current")
    old.mkdirs()
    current.mkdirs()
    File(old, "history.jsonl").writeText("old history")
    File(current, "history.jsonl").writeText("current history")
    store.authFile.writeText("""{"userId":"current"}""")
    assertTrue(store.writeAtomic(store.pendingDeletionFile("old"), "{}"))

    val restarted = PressayStore(root)
    assertEquals(listOf("old"), restarted.pendingDeletionOwnerIds())
    restarted.deleteConfirmedAccountData("old")
    assertFalse(old.exists())
    assertTrue(restarted.pendingDeletionOwnerIds().isEmpty())
    assertEquals("current", restarted.ownerId())
    assertEquals("current history", File(current, "history.jsonl").readText())
  }

  @Test
  fun 确认删除隐藏了中断会话前主应用重启() {
    val store = temporaryStore()
    store.accountDirectory("old").mkdirs()
    store.authFile.writeText("""{"userId":"old"}""")
    assertTrue(store.writeAtomic(store.pendingDeletionFile("old"), "{}"))

    assertNull(store.ownerId())
    assertEquals("old", store.storedOwnerId())
    store.deleteConfirmedAccountData("old")
    assertFalse(store.authFile.exists())
    assertFalse(store.accountDirectory("old").exists())
    assertFalse(store.pendingDeletionFile("old").exists())
  }

  @Test
  fun 账号或登录写入失败时保留旧文件但键盘不能继续使用旧许可直到重试成功() {
    val store = temporaryStore()
    val auth = """{"userId":"u1","session":{"accessToken":"token"}}"""
    val account = store.accountFile("u1")
    assertTrue(store.writeState(store.authFile, auth))
    assertTrue(store.writeState(account, """{"preferences":{"historyRetention":"forever"}}"""))
    for (file in listOf(account, store.authFile)) {
      val previous = file.readText()
      val blocker = File(file.parentFile, PressayStore.temporaryFileName(file.name))
      blocker.mkdirs()
      File(blocker, "block").writeText("retain")
      assertFalse(store.writeState(file, "{}"))
      assertEquals(previous, file.readText())
      assertNull(store.authSnapshot().accessToken)
      blocker.deleteRecursively()
      assertTrue(store.writeState(file, previous))
      assertEquals("token", store.authSnapshot().accessToken)
    }
  }

  @Test
  fun 原子替换目标是空目录时不可删除目标并伪装成成功() {
    val store = temporaryStore()
    assertTrue(store.authFile.mkdir())
    assertFalse(store.writeAtomic(store.authFile, "new"))
    assertTrue(store.authFile.isDirectory)
  }

  @Test
  fun 追加历史时报告实际持久化结果且不可写时不报成功() {
    val store = temporaryStore()
    val history = File(temporary.newFolder(), "history.jsonl")
    assertTrue(store.appendLine(history, "{\"text\":\"完整正文\"}"))
    assertEquals("{\"text\":\"完整正文\"}\n", history.readText())
    val blockedParent = temporary.newFile()
    assertFalse(store.appendLine(File(blockedParent, "history.jsonl"), "正文"))
    assertFalse(File(blockedParent, "history.jsonl").exists())
  }

  @Test
  fun 已吸收的术语未再注入() {
    val store = temporaryStore()
    val owner = "user-1"
    store.accountDirectory(owner).mkdirs()
    val vocabulary = store.vocabularyFile(owner)
    vocabulary.writeText("{\"vocabulary\":[{\"word\":\"共和国\",\"heardAs\":[]}]}")
    vocabulary.setLastModified(1_790_000_000_000L)
    fun learn(word: String, heardAs: String, createdAt: String) = JSONObject()
      .put("op", "learn").put("id", word).put("word", word).put("heardAs", heardAs).put("createdAt", createdAt)
      .toString()
    store.keyboardDictionaryLogFile(owner).writeText(
      listOf(
        // Written earlier than the dictionary entry: The host app has been merged; it is not listed in the dictionary as the user has deleted it.
        learn("Pressey", "Pressy", PressayStore.nowIso(java.util.Date(1_789_999_000_000L))),
        // Late than expected: The host app has not been merged yet, so it will have to be brought along in the next run.
        learn("Twinread", "Twin read", PressayStore.nowIso(java.util.Date(1_790_000_500_000L)))
      ).joinToString("\n", postfix = "\n")
    )

    val words = store.vocabularyWithLearned(owner).let { terms ->
      (0 until terms.length()).map { terms.getJSONObject(it).getString("word") }
    }
    assertEquals(listOf("共和国", "Twinread"), words)
  }

  @Test
  fun 词表日志中混有使用行时学习词读取忽略使用行只取学习行() {
    val store = temporaryStore()
    val owner = "user-1"
    store.accountDirectory(owner).mkdirs()
    store.keyboardDictionaryLogFile(owner).writeText(
      listOf(
        PressayDictionaryUsage().line("run-1", "飞轮", listOf("飞轮"), PressayStore.nowIso())!!,
        JSONObject().put("op", "learn").put("id", "l-1").put("word", "Twinread").put("heardAs", "Twin read")
          .put("createdAt", PressayStore.nowIso()).toString()
      ).joinToString("\n", postfix = "\n")
    )
    assertEquals(listOf("Twinread" to "Twin read"), store.learnedTerms(owner))
  }

  @Test
  fun 学习术语不超出线缆词汇限制() {
    val store = temporaryStore()
    val owner = "user-1"
    store.accountDirectory(owner).mkdirs()
    val words = JSONArray((1..200).map { JSONObject().put("word", "专名$it").put("heardAs", JSONArray()) })
    store.vocabularyFile(owner).writeText(JSONObject().put("vocabulary", words).toString())
    store.keyboardDictionaryLogFile(owner).writeText(
      JSONObject().put("op", "learn").put("word", "新词").put("heardAs", "原词").toString()
    )
    val vocabulary = store.vocabularyWithLearned(owner)
    assertEquals(200, vocabulary.length())
    assertEquals("专名200", vocabulary.getJSONObject(199).getString("word"))
  }

  @Test
  fun 阅读永不重命名或删除损坏文件() {
    val store = temporaryStore()
    store.deviceFile.parentFile!!.mkdirs()
    store.deviceFile.writeText("{ this is not json")

    assertEquals("{ this is not json", store.readJsonText(store.deviceFile))
    assertNull(store.readObject(store.deviceFile))
    assertTrue(store.deviceFile.exists())
    assertNull(store.readJsonText(File(store.deviceFile.parentFile, "missing.json")))
  }

  @Test
  fun 隔离损坏文件后保留原始字节() {
    val store = temporaryStore()
    store.keyboardFile.parentFile!!.mkdirs()
    store.keyboardFile.writeText("[]")

    assertNull(store.readOwnObject(store.keyboardFile))
    assertFalse(store.keyboardFile.exists())
    val kept = store.keyboardFile.parentFile!!.listFiles()!!.filter { it.name.startsWith("keyboard.json.corrupt-") }
    assertEquals(1, kept.size)
    assertEquals("[]", kept.single().readText())
    assertFalse(kept.single().name.contains(':'))
  }

  @Test
  fun 完成原子写入后不残留临时文件() {
    val store = temporaryStore()
    assertTrue(store.writeAtomic(store.deviceFile, "{\"localeOverride\":\"zh-CN\"}"))
    assertEquals("zh-CN", store.device().optString("localeOverride"))
    assertFalse(File(store.deviceFile.parentFile, ".device.json.tmp").exists())
  }

  @Test
  fun 所有权与令牌来自认证文件() {
    val store = temporaryStore()
    assertNull(store.ownerId())
    store.writeAtomic(
      store.authFile,
      JSONObject()
        .put("session", JSONObject().put("accessToken", "token-1").put("expiresAt", "2099-01-01T00:00:00.000Z"))
        .put("userId", "9f1c2a6e-1111-4222-8333-444455556666")
        .toString()
    )
    assertEquals("9f1c2a6e-1111-4222-8333-444455556666", store.ownerId())
    assertEquals("token-1", store.accessToken())
  }

  @Test
  fun 账号目录使用URL组件编码语义() {
    val store = temporaryStore()
    val accounts = File(store.authFile.parentFile, "accounts")
    assertEquals(File(accounts, "user-1"), store.accountDirectory("user-1"))
    assertEquals("a%20b%2Fc%3A%E4%B8%AD", PressayStore.encodeUriComponent("a b/c:中"))
    assertEquals("-_.!~*'()", PressayStore.encodeUriComponent("-_.!~*'()"))
  }

  @Test
  fun 显示区域设置覆盖账号然后系统() {
    val store = temporaryStore()
    val owner = "user-1"
    store.writeAtomic(
      store.authFile,
      JSONObject()
        .put("session", JSONObject().put("accessToken", "t").put("expiresAt", "2099-01-01T00:00:00.000Z"))
        .put("userId", owner).toString()
    )
    store.writeAtomic(
      store.accountFile(owner),
      JSONObject()
        .put("user", JSONObject())
        .put("preferences", JSONObject().put("locale", "zh-TW")).toString()
    )
    assertEquals("zh-TW", store.displayLocale())
    store.writeAtomic(store.deviceFile, "{\"localeOverride\":\"en-US\"}")
    assertEquals("en-US", store.displayLocale())
    store.writeAtomic(store.deviceFile, "{\"localeOverride\":\"fr-FR\"}")
    assertEquals("zh-TW", store.displayLocale())
    assertEquals("zh-TW", PressayStore.normalizeDisplayLocale("zh-Hant-HK"))
    assertEquals("zh-CN", PressayStore.normalizeDisplayLocale("zh"))
    assertEquals("en-US", PressayStore.normalizeDisplayLocale("fr-FR"))
  }

  @Test
  fun 紧凑日志仅删除过期和tombstoned的条目() {
    val store = temporaryStore()
    val file = store.keyboardHistoryFile("user-1")
    val now = PressayStore.parseIsoMillis("2026-08-23T00:00:00.000Z")!!
    store.appendLine(file, entry("old", "2026-08-01T00:00:00.000Z"))
    store.appendLine(file, "{\"id\":\"gone\",\"deletedAt\":\"2026-08-02T00:00:00.000Z\"}")
    store.appendLine(file, entry("gone", "2026-08-22T00:00:00.000Z"))
    store.appendLine(file, entry("new", "2026-08-22T00:00:00.000Z"))
    store.appendLine(file, "{\"id\":\"half")

    assertTrue(store.compactLog(file, PressayStore.HistoryRetention.DAYS_7, now))
    val lines = file.readLines().filter { it.isNotBlank() }
    assertEquals(listOf("{\"id\":\"gone\",\"deletedAt\":\"2026-08-02T00:00:00.000Z\"}", entry("new", "2026-08-22T00:00:00.000Z"), "{\"id\":\"half"), lines)

    // No changes, no rewriting.
    val modifiedAt = file.lastModified()
    assertFalse(store.compactLog(file, PressayStore.HistoryRetention.DAYS_7, now))
    assertEquals(modifiedAt, file.lastModified())

    // Forever: Only discard according to the tombstone; there are no more items to discard here.
    assertFalse(store.compactLog(file, PressayStore.HistoryRetention.FOREVER, now))

    // Retention period: none - Deleting files instead of writing empty files.
    assertTrue(store.compactLog(file, PressayStore.HistoryRetention.NONE, now))
    assertFalse(file.exists())
    assertFalse(store.compactLog(file, PressayStore.HistoryRetention.NONE, now))
  }

  /**
   * The criteria for showing fallback and deletion are two different things.
   *
   * `parse` Unable to read, returning to `30d`—closing the string does not make this step secure; the days encoding remains under the same conditions
   * It will only be valid for 30 days, with the same invalidation pattern. Therefore, `parseOrNull` is compressed away: if it cannot be read, it is null.
   * The caller will not delete this round of `compactKeyboardHistory`; users selected as "permanent" will not be affected.
   * The account.json file has a history of corrupted and deleted records.
   */
  @Test
  fun 保留显示回退与删除保护的分离() {
    assertEquals(PressayStore.HistoryRetention.FOREVER, PressayStore.HistoryRetention.parse(null))
    assertEquals(PressayStore.HistoryRetention.FOREVER, PressayStore.HistoryRetention.parse(""))
    assertEquals(PressayStore.HistoryRetention.FOREVER, PressayStore.HistoryRetention.parse("-1"))
    assertEquals(PressayStore.HistoryRetention.FOREVER, PressayStore.HistoryRetention.parse("forever"))

    assertNull(PressayStore.HistoryRetention.parseOrNull(null))
    assertNull(PressayStore.HistoryRetention.parseOrNull(""))
    assertNull(PressayStore.HistoryRetention.parseOrNull("-1"))
    assertNull(PressayStore.HistoryRetention.parseOrNull("90d"))
    assertEquals(PressayStore.HistoryRetention.FOREVER, PressayStore.HistoryRetention.parseOrNull("forever"))

    assertNull(PressayStore.HistoryRetention.FOREVER.expiryDays)
    assertNull(PressayStore.HistoryRetention.NONE.expiryDays)
  }

  /**
   * The system language normalization and the contract share a fixture with Swift.
   *
   * The three implementations are written in TS, Swift, and Kotlin, respectively, and none of them can import each other; what can be shared is only the value itself.
   * On the same device, the host app and the keyboard each have their own implementations. The issue is that the app displays Traditional Chinese, while the keyboard displays Simplified Chinese.
   */
  @Test
  fun 显示本地化规范化匹配共享测试fixture() {
    val fixture = JSONObject(displayLocaleFixture().readText())
    val cases = fixture.getJSONArray("cases")
    assertTrue("fixture 为空即等于没有判据", cases.length() > 0)
    val failures = mutableListOf<String>()
    for (index in 0 until cases.length()) {
      val entry = cases.getJSONObject(index)
      val input = entry.getString("input")
      val expected = entry.getString("expected")
      val actual = PressayStore.normalizeDisplayLocale(input)
      if (actual != expected) failures += "\"$input\" → $actual，应为 $expected"
    }
    assertEquals(emptyList<String>(), failures)
  }

  /** Export status update in-place: "Write here" changes "closed" to "inserted", still on the same line. */
  @Test
  fun 更新日志条目仅修改匹配行() {
    val store = temporaryStore()
    val file = store.keyboardHistoryFile("owner-a")
    store.appendLine(file, entry("first", "2026-08-20T00:00:00.000Z"))
    store.appendLine(file, JSONObject(entry("landed", "2026-08-22T00:00:00.000Z")).put("status", "closed").toString())
    store.appendLine(file, "{\"id\":\"half")

    assertTrue(store.updateLogEntryStatus(file, "landed", "inserted"))
    val lines = file.readText().split('\n').filter { it.isNotBlank() }
    assertEquals(3, lines.size)
    assertEquals(entry("first", "2026-08-20T00:00:00.000Z"), lines[0])
    assertEquals("inserted", JSONObject(lines[1]).getString("status"))
    assertEquals("landed", JSONObject(lines[1]).getString("id"))
    assertEquals("{\"id\":\"half", lines[2])
    // Already in this state, id does not exist, value is not within the valid set: none of these conditions will result in file rewriting.
    assertFalse(store.updateLogEntryStatus(file, "landed", "inserted"))
    assertFalse(store.updateLogEntryStatus(file, "missing", "inserted"))
    assertFalse(store.updateLogEntryStatus(file, "first", "cleared"))
  }

  /** The fixture path is declared as input by Gradle and explicitly injected, avoiding dependencies on the working directory. */
  private fun displayLocaleFixture(): File {
    val path = System.getProperty("pressay.displayLocaleFixture")
      ?: throw AssertionError("缺少 pressay.displayLocaleFixture 系统属性")
    return File(path)
  }

  // Essential fields consistent with iOS classifyHistoryLine: The absence of durationMs/wordCount means the field is considered "unreadable".
  private fun entry(id: String, createdAt: String): String = JSONObject()
    .put("id", id)
    .put("status", "inserted")
    .put("text", id)
    .put("durationMs", 1200L)
    .put("wordCount", 3)
    .put("createdAt", createdAt)
    .toString()
}
