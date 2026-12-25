package com.deepflywheel.pressay

import android.test.InstrumentationTestCase
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import com.deepflywheel.pressay.audio.LiveOpusEncoder
import com.deepflywheel.pressay.audio.RecordingCodec
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

@Suppress("DEPRECATION")
class PressayRecordingStoreTest : InstrumentationTestCase() {
  fun test_迁移账本保留迁移ID及执行时间() {
    val context = instrumentation.targetContext
    val root = java.io.File(context.cacheDir, "ledger-${UUID.randomUUID()}").apply { mkdirs() }
    val schema = context.assets.open("account.sql").bufferedReader().use { it.readText() }.replace("\r\n", "\n")
    val v1 = schema.split("-- migration ")[1].substringAfter('\n').trim()
    val checksum = MessageDigest.getInstance("SHA-256").digest(v1.toByteArray()).joinToString("") { "%02x".format(it) }
    try {
      for (legacy in listOf(false, true)) {
        val dir = java.io.File(root, if (legacy) "legacy" else "fresh").apply { mkdirs() }
        fun sql(statements: List<String> = emptyList()): List<List<String?>> {
          val db = BundledSQLiteDriver().open(java.io.File(dir, "account.sqlite").absolutePath)
          try {
            statements.forEach { command -> db.prepare(command).use { it.step() } }
            return db.prepare("SELECT id,applied_at FROM schema_migrations ORDER BY id").use { statement ->
              buildList { while (statement.step()) add((0..1).map { if (statement.isNull(it)) null else statement.getText(it) }) }
            }
          } finally {
            db.close()
          }
        }
        if (legacy) {
          val db = BundledSQLiteDriver().open(java.io.File(dir, "account.sqlite").absolutePath)
          try {
            val seed = listOf("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,checksum TEXT NOT NULL)") +
              v1.split("\n-- statement\n") + listOf(
                "INSERT INTO schema_migrations VALUES(1,'$checksum')",
                """INSERT INTO write_history(entry,policy) VALUES('{"id":"old","status":"closed","text":"保留历史","createdAt":"2026-01-01T00:00:00.000Z"}','append')"""
              )
            seed.forEach { command -> db.prepare(command).use { it.step() } }
          } finally {
            db.close()
          }
        }
        val before = System.currentTimeMillis()
        PressayAccountDatabase.access(context, dir) { if (legacy) assertTrue(it.history().contains("保留历史")) }
        val rows = sql()
        assertEquals(listOf("0001_initial_schema", "0002_migration_ledger"), rows.map { it[0] })
        rows.forEachIndexed { index, row ->
          if (legacy && index == 0) {
            assertNull(row[1])
          } else {
            val text = checkNotNull(row[1])
            assertTrue(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z").matches(text))
            // Use the platform parser so the test APK does not shadow the app's
            // java.time implementation with a separately shrunk desugared copy.
            val parser = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", java.util.Locale.US)
            parser.isLenient = false
            val time = checkNotNull(parser.parse(text)).time
            assertTrue(time in before..System.currentTimeMillis())
          }
        }
        val saved = sql(listOf("UPDATE schema_migrations SET applied_at='2026-01-01T00:00:00.000Z' WHERE id='0002_migration_ledger'"))
        PressayAccountDatabase.access(context, dir) { }
        assertEquals(saved, sql())
      }
    } finally {
      root.deleteRecursively()
    }
  }

  private fun JSONObject.withHistoryMetadata() = put("appName", JSONObject.NULL)
    .put("detectedLanguage", JSONObject.NULL).put("durationMs", 1000).put("wordCount", 1)

  fun test_无效新行不能覆盖同编号历史或被当作墓碑清理() {
    val context = instrumentation.targetContext
    val dir = java.io.File(context.cacheDir, "migration-${UUID.randomUUID()}").apply { mkdirs() }
    try {
      val source = java.io.File(dir, "history.app.jsonl")
      val valid = JSONObject().withHistoryMetadata().put("id", "same").put("status", "closed")
        .put("text", "原文").put("createdAt", "2026-01-01T12:34:56Z")
      val newer = JSONObject(valid.toString()).put("text", "无效").put("createdAt", "2026-02-01T00:00:00Z")
      val bad = listOf(
        JSONObject(newer.toString()).put("status", "unknown"),
        JSONObject(newer.toString()).put("wordCount", -1),
        JSONObject(newer.toString()).apply { remove("durationMs") },
        JSONObject(newer.toString()).put("appName", false),
        JSONObject(newer.toString()).put("status", false).put("deletedAt", "2026-02-01T00:00:00Z"),
        JSONObject(newer.toString()).put("createdAt", "2026-02-29T00:00:00Z"),
        "{"
      ).joinToString("\n")
      source.writeText("$valid\n$bad")
      repeat(2) {
        val history = PressayAccountDatabase.access(context, dir) { it.history() }
        assertEquals("原文", JSONObject(history).getString("text"))
        assertEquals(bad, source.readText())
      }
    } finally {
      dir.deleteRecursively()
    }
  }

  fun test_旧迁移中断后只修复损坏的胜出行并保留原始坏行() = replayInterruptedHistory(false, false)

  fun test_旧迁移同编号两条合法行之后出现坏行时恢复较新的合法行() = replayInterruptedHistory(true, false)

  fun test_键盘日志的坏行被旧版强制转型时仍保留主应用的合法行() = replayInterruptedHistory(false, true)

  private fun replayInterruptedHistory(multiple: Boolean, split: Boolean) {
    val context = instrumentation.targetContext
    val dir = java.io.File(context.cacheDir, "recovery-${UUID.randomUUID()}").apply { mkdirs() }
    try {
      val valid = JSONObject().withHistoryMetadata().put("id", "same").put("status", "closed")
        .put("text", "原文").put("createdAt", "2026-01-01T12:34:56Z").put("future", 17)
      val newer = JSONObject(valid.toString()).put("text", "较新正文").put("createdAt", "2026-01-02T00:00:00Z").put("future", 18)
      val bad = JSONObject(valid.toString()).put("text", "无效").put("createdAt", "2026-02-01T00:00:00Z")
        .put("appName", 42)
      PressayAccountDatabase.access(context, dir) {}
      val app = "history.app.jsonl"
      val damaged = if (split) "history.keyboard.jsonl" else app
      val logs = linkedMapOf(app to mutableListOf(valid))
      if (multiple) logs.getValue(app).add(newer)
      logs.getOrPut(damaged) { mutableListOf() }.add(bad)
      val db = BundledSQLiteDriver().open(java.io.File(dir, "account.sqlite").absolutePath)
      try {
        for ((name, rows) in logs) {
          java.io.File(dir, name).writeText(rows.joinToString("\n"))
          db.prepare("INSERT INTO legacy_cleanup(path) VALUES(?)").use { it.bindText(1, name); it.step() }
          for (row in rows) {
            val hash = MessageDigest.getInstance("SHA-256").digest(row.toString().toByteArray()).joinToString("") { "%02x".format(it) }
            db.prepare("INSERT INTO legacy_lines VALUES(?,?)").use { it.bindText(1, name); it.bindText(2, hash); it.step() }
            db.prepare("INSERT INTO write_history(entry,policy) VALUES(?,'import')").use { it.bindText(1, row.toString()); it.step() }
          }
        }
      } finally {
        db.close()
      }
      repeat(2) {
        val history = JSONObject(PressayAccountDatabase.access(context, dir) { it.history() })
        assertEquals(if (multiple) "较新正文" else "原文", history.getString("text"))
        assertEquals(if (multiple) 18 else 17, history.getInt("future"))
        assertEquals(bad.toString(), java.io.File(dir, damaged).readText())
        if (split) assertFalse(java.io.File(dir, app).exists())
      }
    } finally {
      dir.deleteRecursively()
    }
  }

  fun test_历史导入和键盘追加并发完成时均保留记录() {
    val context = instrumentation.targetContext
    val dir = java.io.File(context.cacheDir, "migration-${UUID.randomUUID()}").apply { mkdirs() }
    val created = "2026-01-01T12:34:56.000Z"
    fun row(id: String) = JSONObject().put("id", id).put("createdAt", created).put("status", "closed").withHistoryMetadata().put("text", id)
    val pending = java.io.File(dir, "history.app.jsonl")
    val pool = java.util.concurrent.Executors.newFixedThreadPool(2)
    try {
      val recording = UUID.randomUUID().toString()
      val folder = java.io.File(dir, "recordings/$recording").apply { mkdirs() }
      java.io.File(folder, "recording.json").writeText(JSONObject().put("id", recording).put("extra", 123).toString())
      pending.writeText(row("legacy").put("recordingId", recording).put("context", JSONObject().put("visibleText", "原文")).toString())
      java.io.File(dir, "history.keyboard.jsonl").writeText(row("deleted").toString() + "\n" + JSONObject().put("id", "deleted").put("deletedAt", created))
      val start = java.util.concurrent.CountDownLatch(1)
      val writes = listOf("app", "keyboard").map { id ->
        pool.submit {
          start.await()
          PressayAccountDatabase.access(context, dir) { it.write(row(id), "append") }
        }
      }
      start.countDown()
      writes.forEach { it.get() }
      PressayAccountDatabase.access(context, dir) {
        val history = it.history().lines().associate { line -> JSONObject(line).let { entry -> entry.getString("id") to entry } }
        assertEquals(setOf("app", "keyboard", "legacy"), history.keys)
        assertEquals("原文", history.getValue("legacy").getJSONObject("context").getString("visibleText"))
        assertEquals(123, it.audio(recording)?.getInt("extra"))
        it.write(JSONObject().put("id", "legacy").put("deletedAt", created), "append")
      }
      assertFalse(pending.exists())
      assertFalse(java.io.File(folder, "recording.json").exists())
      assertEquals(2, PressayAccountDatabase.access(context, dir) { it.history().lines().size })
    } finally {
      pool.shutdownNow()
      dir.deleteRecursively()
    }
  }

  fun test_待迁移历史没有来源时回退到现有条目() {
    val context = instrumentation.targetContext
    val dir = java.io.File(context.cacheDir, "pending-${UUID.randomUUID()}").apply { mkdirs() }
    fun row(id: String) = JSONObject().put("id", id).put("createdAt", "2026-01-01T12:34:56.000Z").put("status", "closed").withHistoryMetadata().put("text", id)
      .put("context", JSONObject().put("visibleText", "$id 原文"))
    try {
      val app = java.io.File(dir, "history.app.jsonl")
      val keyboard = java.io.File(dir, "history.keyboard.jsonl")
      val kept = row("kept").toString()
      app.writeText(kept + "\n" + row("truncated"))
      keyboard.writeText(row("deleted").toString())
      PressayAccountDatabase.access(context, dir) { assertEquals(3, it.history().lines().size) }
      // No public key available; context remains in the original text; subsequently, the original text is truncated and deleted.
      app.writeText(kept + "\n")
      assertTrue(keyboard.delete())
      PressayAccountDatabase.access(context, dir) {
        val history = it.history().lines().associate { line -> JSONObject(line).let { entry -> entry.getString("id") to entry } }
        assertEquals(setOf("kept", "truncated", "deleted"), history.keys)
        assertEquals("kept 原文", history.getValue("kept").getJSONObject("context").getString("visibleText"))
        // The pending relocation in the view is "context": null, which is synonymous with no context in HISTORY_ENTRY_SCHEMA.
        assertTrue(history.getValue("truncated").isNull("context"))
        assertEquals("deleted", history.getValue("deleted").getString("text"))
        assertTrue(history.getValue("deleted").isNull("context"))
      }
    } finally {
      dir.deleteRecursively()
    }
  }

  fun test_键盘队列按当前偏好和会话保留记录() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val queue = PressayAccountQueue.keyboard
    val previousAuth = store.readText(store.authFile)
    val owner = "history-retention-${UUID.randomUUID()}"
    val directory = store.accountDirectory(owner)
    fun writeAuth(token: String) {
      assertTrue(
        store.writeAtomic(
          store.authFile,
          JSONObject().put("userId", owner)
            .put("session", JSONObject().put("accessToken", token)).toString()
        )
      )
    }
    fun writeRetention(retention: String) {
      assertTrue(
        store.writeAtomic(
          store.accountFile(owner),
          JSONObject()
            .put("preferences", JSONObject().put("historyRetention", retention)).toString()
        )
      )
    }
    try {
      for (scenario in listOf("forever", "relogin", "unknown", "expired", "disabled")) {
        writeAuth("old-token")
        writeRetention("1d")
        PressayAccountDatabase.access(context, directory) { db ->
          db.write(
            JSONObject().put("id", "old-$scenario").put("status", "closed").withHistoryMetadata()
              .put("text", "旧历史-$scenario").put("createdAt", "2020-01-01T00:00:00Z"),
            "append"
          )
          db.write(
            JSONObject().put("id", "new-$scenario").put("status", "closed").withHistoryMetadata()
              .put("text", "新历史-$scenario").put("createdAt", PressayStore.nowIso()),
            "append"
          )
        }
        val expectedAuth = store.authSnapshot()
        val release = java.util.concurrent.CountDownLatch(1)
        val result = java.util.concurrent.CompletableFuture<Unit>()
        queue.run {
          try {
            check(release.await(10, java.util.concurrent.TimeUnit.SECONDS))
            if (scenario != "disabled") PressayAccountDatabase.compactKeyboardHistory(context, store, expectedAuth)
            val entry = JSONObject().put("id", "queued-$scenario").put("status", "closed").withHistoryMetadata()
              .put("text", "排队写入-$scenario").put("createdAt", PressayStore.nowIso())
            val saved = PressayAccountDatabase.appendKeyboardHistory(context, store, expectedAuth, entry)
            assertEquals(scenario, scenario != "relogin" && scenario != "disabled", saved)
            result.complete(Unit)
          } catch (error: Throwable) {
            result.completeExceptionally(error)
          }
        }
        try {
          when (scenario) {
            "forever" -> writeRetention("forever")

            "relogin" -> {
              store.remove(store.authFile)
              writeAuth("new-token")
            }

            "unknown" -> store.remove(store.accountFile(owner))

            "disabled" -> writeRetention("none")
          }
        } finally {
          release.countDown()
        }
        result.get(10, java.util.concurrent.TimeUnit.SECONDS)
        val history = PressayAccountDatabase.access(context, directory) { it.history() }
        assertTrue(scenario, history.contains("新历史-$scenario"))
        assertEquals(scenario, scenario != "expired", history.contains("旧历史-$scenario"))
        assertEquals(scenario, scenario != "relogin" && scenario != "disabled", history.contains("排队写入-$scenario"))
      }
    } finally {
      queue.await { }
      directory.deleteRecursively()
      if (previousAuth == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previousAuth)
    }
  }

  fun test_实时OpusJNI保留短录音和不完整的尾帧() {
    for (sampleCount in listOf(3, 320, 16003)) {
      val file = java.io.File(instrumentation.targetContext.cacheDir, "opus-${UUID.randomUUID()}.ogg")
      try {
        LiveOpusEncoder().use { encoder ->
          file.outputStream().use { output ->
            var offset = 0
            while (offset < sampleCount) {
              val count = minOf(320, sampleCount - offset)
              output.write(encoder.encode(ByteArray(count * 2)))
              offset += count
            }
            assertTrue(file.length() > 0)
            output.write(encoder.finish())
          }
        }
        val encoded = file.readBytes().toString(Charsets.ISO_8859_1)
        assertTrue(encoded.startsWith("OggS"))
        assertEquals(1, Regex("OpusHead").findAll(encoded).count())
        assertEquals(sampleCount, RecordingCodec.samples(file.absolutePath))
      } finally {
        file.delete()
      }
    }
  }

  fun test_安全输入丢弃录制中和已封口的音频后同账号重登均无记录() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previous = store.readText(store.authFile)
    val owner = "secure-test-${UUID.randomUUID()}"
    val auth = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "fixture"))
    try {
      assertTrue(store.writeAtomic(store.authFile, auth.toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), """{"preferences":{"historyRetention":"forever"}}"""))
      for (sealed in listOf(false, true)) {
        val id = UUID.randomUUID().toString()
        val snapshot = store.authSnapshot()
        assertTrue(recordings.begin(id, "dictation", snapshot))
        recordings.append(id, ByteArray(640), 640)
        if (sealed) recordings.finish(id)
        recordings.discardSecureRun(id, snapshot)
        recordings.invalidate()
        store.remove(store.authFile)
        assertTrue(store.writeAtomic(store.authFile, auth.toString()))
        assertFalse(recordings.list().any { it.getString("id") == id })
        assertFalse(java.io.File(store.accountDirectory(owner), "recordings/$id/audio.ogg").exists())
      }
    } finally {
      recordings.invalidate()
      store.accountDirectory(owner).deleteRecursively()
      if (previous == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previous)
    }
  }

  fun test_确认后的PCM以Ogg保存且关闭保留后删除文件() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previousAuth = store.readText(store.authFile)
    val owner = "recording-test-${UUID.randomUUID()}"
    val id = UUID.randomUUID().toString()
    val auth = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "recording-fixture-token"))
    try {
      assertTrue(store.writeAtomic(store.authFile, auth.toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString()))
      assertTrue(recordings.begin(id, "dictation", PressayAuthSnapshot.of(auth)))
      val frame = ByteBuffer.allocate(640).order(ByteOrder.LITTLE_ENDIAN)
      repeat(320) { frame.putShort((kotlin.math.sin(it * 0.17) * 10000).toInt().toShort()) }
      repeat(50) { recordings.append(id, frame.array(), 640) }
      val manifest = recordings.seal(id)!!
      assertEquals("sealed", manifest.getString("state"))
      assertEquals(16000L, manifest.getLong("sampleCount"))
      val audio = recordings.audio(id)
      assertEquals("OggS", audio.inputStream().use { String(it.readNBytes(4), Charsets.US_ASCII) })
      assertEquals(64, manifest.getString("sha256").length)
      assertEquals(manifest.getString("sha256"), PressayRecordingStore.digest(audio))
      assertTrue(recordings.list().any { it.getString("id") == id })
      // Capturing metadata left by simulated process termination: Only local state is corrected, no recognition request is sent.
      val manifestFile = java.io.File(audio.parentFile, "recording.json")
      assertFalse(manifestFile.exists())
      PressayAccountDatabase.access(context, store.accountDirectory(owner)) {
        it.putAudio(JSONObject(manifest.toString()).put("state", "capturing"))
      }
      val restarted = recordings.list().first { it.getString("id") == id }
      assertEquals("incomplete", restarted.getString("state"))
      assertEquals(16000L, restarted.getLong("sampleCount"))
      assertFalse(restarted.has("attemptRequestId"))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "none")).toString()))
      recordings.applyRetention(owner)
      assertFalse(audio.exists())
      assertFalse(recordings.begin(UUID.randomUUID().toString(), "dictation"))
    } finally {
      recordings.invalidate()
      store.accountDirectory(owner).deleteRecursively()
      if (previousAuth == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previousAuth)
    }
  }

  /** The operations such as recording, appending, and sealing used by the keyboard main thread do not affect the account library. When the queue is occupied by migration or compression, it will return as usual, and the list will then be stored in the library in the order of submission. */
  fun test_键盘录音不等待账号队列() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previousAuth = store.readText(store.authFile)
    val owner = "recording-queue-${UUID.randomUUID()}"
    val id = UUID.randomUUID().toString()
    val auth = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "queue-fixture-token"))
    val release = java.util.concurrent.CountDownLatch(1)
    val occupied = java.util.concurrent.CountDownLatch(1)
    try {
      assertTrue(store.writeAtomic(store.authFile, auth.toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString()))
      // Occupying the account library queue, simulating migration and old log import in progress.
      PressayAccountQueue.keyboard.run {
        occupied.countDown()
        release.await(30, java.util.concurrent.TimeUnit.SECONDS)
      }
      assertTrue(occupied.await(10, java.util.concurrent.TimeUnit.SECONDS))
      val started = System.nanoTime()
      assertTrue(recordings.begin(id, "dictation", PressayAuthSnapshot.of(auth)))
      val frame = ByteBuffer.allocate(640).order(ByteOrder.LITTLE_ENDIAN)
      repeat(320) { frame.putShort((kotlin.math.sin(it * 0.17) * 10000).toInt().toShort()) }
      repeat(50) { recordings.append(id, frame.array(), 640) }
      val closed = recordings.finish(id)!!
      recordings.updateLater(id, JSONObject().put("noSpeech", true))
      val elapsedMs = (System.nanoTime() - started) / 1_000_000
      assertEquals(1L, release.count)
      assertTrue("keyboard capture waited ${elapsedMs}ms on the account queue", elapsedMs < 3000)
      assertEquals("sealed", closed.getString("state"))
      assertEquals(16000L, closed.getLong("sampleCount"))
      assertFalse(closed.has("sha256"))
      // When there are no ongoing captures, the account database is not read retrospectively.
      assertNull(recordings.finish(id))
      release.countDown()
      // Record list, seal, modify and store in the order of submission: reading the list comes after them.
      val durable = recordings.manifest(id)
      assertEquals("sealed", durable.getString("state"))
      assertEquals(16000L, durable.getLong("sampleCount"))
      assertTrue(durable.getBoolean("noSpeech"))
      assertEquals(PressayRecordingStore.digest(recordings.audio(id)), durable.getString("sha256"))
    } finally {
      release.countDown()
      recordings.invalidate()
      PressayAccountQueue.keyboard.await { }
      store.accountDirectory(owner).deleteRecursively()
      if (previousAuth == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previousAuth)
    }
  }

  /** Keyboard cancels operations and checks for empty results: Sealed items and any subsequent modifications to the list do not affect the account database. After being stored in the database, the list will be marked accordingly. */
  fun test_封存后写入键盘取消和无语音状态() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previousAuth = store.readText(store.authFile)
    val owner = "recording-cancel-${UUID.randomUUID()}"
    val cancelled = UUID.randomUUID().toString()
    val silent = UUID.randomUUID().toString()
    val auth = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "cancel-fixture-token"))
    val release = java.util.concurrent.CountDownLatch(1)
    val occupied = java.util.concurrent.CountDownLatch(1)
    try {
      assertTrue(store.writeAtomic(store.authFile, auth.toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString()))
      PressayAccountQueue.keyboard.run {
        occupied.countDown()
        release.await(30, java.util.concurrent.TimeUnit.SECONDS)
      }
      assertTrue(occupied.await(10, java.util.concurrent.TimeUnit.SECONDS))
      val started = System.nanoTime()
      assertTrue(recordings.begin(cancelled, "dictation", PressayAuthSnapshot.of(auth)))
      repeat(10) { recordings.append(cancelled, ByteArray(640), 640) }
      assertEquals("incomplete", recordings.finish(cancelled, false)!!.getString("state"))
      recordings.updateLater(cancelled, JSONObject().put("cancelled", true))
      assertTrue(recordings.begin(silent, "dictation", PressayAuthSnapshot.of(auth)))
      repeat(10) { recordings.append(silent, ByteArray(640), 640) }
      assertEquals("sealed", recordings.finish(silent)!!.getString("state"))
      recordings.updateLater(silent, JSONObject().put("noSpeech", true))
      val elapsedMs = (System.nanoTime() - started) / 1_000_000
      assertEquals(1L, release.count)
      assertTrue("keyboard cancel waited ${elapsedMs}ms on the account queue", elapsedMs < 3000)
      release.countDown()
      val first = recordings.manifest(cancelled)
      assertEquals("incomplete", first.getString("state"))
      assertTrue(first.getBoolean("cancelled"))
      assertEquals(3200L, first.getLong("sampleCount"))
      val second = recordings.manifest(silent)
      assertEquals("sealed", second.getString("state"))
      assertTrue(second.getBoolean("noSpeech"))
      assertEquals(setOf(cancelled, silent), recordings.list().map { it.getString("id") }.toSet())
    } finally {
      release.countDown()
      recordings.invalidate()
      PressayAccountQueue.keyboard.await { }
      store.accountDirectory(owner).deleteRecursively()
      if (previousAuth == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previousAuth)
    }
  }

  /** Native module development of the host app: Wait for the development list to be stored in the database before returning; Keep the original semantics for sealing, modification, reading, and deletion used by background threads. */
  fun test_主App开始时等待打开录音清单并保持阻塞语义() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previousAuth = store.readText(store.authFile)
    val owner = "recording-app-${UUID.randomUUID()}"
    val id = UUID.randomUUID().toString()
    val auth = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "app-fixture-token"))
    try {
      assertTrue(store.writeAtomic(store.authFile, auth.toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString()))
      assertTrue(recordings.begin(id, "dictation", PressayAuthSnapshot.of(auth), awaitManifest = true))
      // The return recording list is already in the account database.
      assertEquals("capturing", PressayAccountDatabase.access(context, store.accountDirectory(owner)) { it.audio(id) }!!.getString("state"))
      repeat(25) { recordings.append(id, ByteArray(640), 640) }
      val sealed = recordings.seal(id)!!
      assertEquals("sealed", sealed.getString("state"))
      assertEquals(8000L, sealed.getLong("sampleCount"))
      assertEquals(PressayRecordingStore.digest(recordings.audio(id)), sealed.getString("sha256"))
      // Sealed again after sealing: returns the list in the account library.
      assertEquals("sealed", recordings.seal(id)!!.getString("state"))
      val updated = recordings.update(id, JSONObject().put("attemptRequestId", id).put("taskId", "task-fixture"))
      assertEquals("task-fixture", updated.getString("taskId"))
      assertEquals("task-fixture", recordings.manifest(id).getString("taskId"))
      var rejected = false
      try {
        recordings.update(id, JSONObject().put("sha256", "forged"))
      } catch (_: IllegalStateException) {
        rejected = true
      }
      assertTrue(rejected)
      // The same ID cannot be used for duplicate recording.
      var duplicate = false
      try {
        recordings.begin(id, "dictation", PressayAuthSnapshot.of(auth), awaitManifest = true)
      } catch (_: IllegalStateException) {
        duplicate = true
      }
      assertTrue(duplicate)
      recordings.remove(id)
      assertTrue(recordings.list().isEmpty())
      assertFalse(java.io.File(store.accountDirectory(owner), "recordings/$id").exists())
    } finally {
      recordings.invalidate()
      PressayAccountQueue.keyboard.await { }
      store.accountDirectory(owner).deleteRecursively()
      if (previousAuth == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previousAuth)
    }
  }

  /** Scheduled cleanup does not perform initial migration or import of old logs for the host app; migration occurs only when the host app reads the recording list. */
  fun test_清理将未迁移账号留给主App() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previousAuth = store.readText(store.authFile)
    val owner = "recording-sweep-${UUID.randomUUID()}"
    val directory = store.accountDirectory(owner).apply { mkdirs() }
    val legacy = java.io.File(directory, "history.app.jsonl")
    val database = java.io.File(directory, "account.sqlite")
    val line = JSONObject().put("id", "legacy").put("createdAt", "2026-01-01T12:34:56.000Z").put("status", "closed").withHistoryMetadata().put("text", "旧历史").toString()
    try {
      assertTrue(store.writeAtomic(store.authFile, JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "sweep-fixture-token")).toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString()))
      legacy.writeText(line + "\n")
      recordings.sweep()
      PressayAccountQueue.keyboard.await { }
      assertFalse(database.exists())
      assertEquals(line + "\n", legacy.readText())
      recordings.list()
      assertTrue(database.isFile)
      assertTrue(PressayAccountDatabase.isCurrent(context, directory))
      assertTrue(PressayAccountDatabase.access(context, directory) { it.history() }.contains("旧历史"))
      assertFalse(legacy.exists())
      // After migration to the current version, the scheduled cleanup will still be performed in the account library.
      recordings.sweep()
      PressayAccountQueue.keyboard.await { }
      assertTrue(PressayAccountDatabase.isCurrent(context, directory))
    } finally {
      PressayAccountQueue.keyboard.await { }
      directory.deleteRecursively()
      if (previousAuth == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previousAuth)
    }
  }

  fun test_关闭历史保留时允许临时录音且不创建文件() = verifyTransientRecording("none", false)

  fun test_永久保存时引导练习录音只供本次恢复且不创建文件() = verifyTransientRecording("forever", true)

  private fun verifyTransientRecording(retention: String, practice: Boolean) {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previous = store.readText(store.authFile)
    val owner = "recording-memory-${UUID.randomUUID()}"
    val id = UUID.randomUUID().toString()
    val auth = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "memory-token"))
    try {
      assertTrue(store.writeAtomic(store.authFile, auth.toString()))
      assertTrue(store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", retention)).toString()))
      assertTrue(recordings.begin(id, "command", PressayAuthSnapshot.of(auth), allowTransient = true, practice = practice))
      repeat(10) { recordings.append(id, ByteArray(640), 640) }
      assertEquals(3200L, recordings.seal(id)?.getLong("sampleCount"))
      val bytes = recordings.transcriptionBytes(id)!!
      assertEquals("OggS", bytes.copyOf(4).toString(Charsets.US_ASCII))
      assertEquals(PressayRecordingStore.digest(bytes), recordings.manifest(id).getString("sha256"))
      assertFalse(java.io.File(store.accountDirectory(owner), "recordings/$id").exists())
      assertTrue(recordings.list().isEmpty())
      recordings.discardTransient(id)
      assertNull(recordings.transcriptionBytes(id))
    } finally {
      recordings.invalidate()
      store.accountDirectory(owner).deleteRecursively()
      if (previous == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previous)
    }
  }

  fun test_新登录不能领取上个会话的录音() {
    val context = instrumentation.targetContext
    val store = PressayStore.forContext(context)
    val recordings = PressayRecordingStore.forContext(context)
    val previous = store.readText(store.authFile)
    val owner = "recording-owner-${UUID.randomUUID()}"
    val old = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "old-token"))
    val fresh = JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "new-token"))
    try {
      store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString())
      store.writeAtomic(store.authFile, fresh.toString())
      var rejected = false
      try {
        recordings.begin(UUID.randomUUID().toString(), "dictation", PressayAuthSnapshot.of(old))
      } catch (_: IllegalStateException) {
        rejected = true
      }
      assertTrue(rejected)
      assertTrue(recordings.list().isEmpty())
    } finally {
      recordings.invalidate()
      store.accountDirectory(owner).deleteRecursively()
      if (previous == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previous)
    }
  }

  fun test_清单损坏时使用最新文件时间且清理意图会过期() {
    val store = PressayStore.forContext(instrumentation.targetContext)
    val recordings = PressayRecordingStore.forContext(instrumentation.targetContext)
    val previous = store.readText(store.authFile)
    val owner = "recording-retention-${UUID.randomUUID()}"
    try {
      store.writeAtomic(store.authFile, JSONObject().put("userId", owner).put("session", JSONObject().put("accessToken", "retention-token")).toString())
      store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "1d")).toString())
      val root = java.io.File(store.accountDirectory(owner), "recordings")
      val old = java.io.File(root, UUID.randomUUID().toString()).apply { mkdirs() }
      val manifest = java.io.File(old, "recording.json").apply { writeText("{") }
      val audio = java.io.File(old, "audio.ogg").apply { writeBytes(byteArrayOf(1)) }
      val expiredAt = System.currentTimeMillis() - 2 * 86400000L
      listOf(manifest, audio, old).forEach { assertTrue(it.setLastModified(expiredAt)) }
      val intent = java.io.File(root, UUID.randomUUID().toString()).apply { mkdirs() }
      val intentFile = java.io.File(intent, "recording.json").apply {
        writeText(JSONObject().put("id", intent.name).put("abandonRequested", true).put("sampleCount", 0).toString())
      }
      assertTrue(intentFile.setLastModified(expiredAt))
      recordings.list()
      assertFalse(old.exists())
      val recent = java.io.File(root, UUID.randomUUID().toString()).apply { mkdirs() }
      java.io.File(recent, "recording.json").writeText("{")
      recordings.list()
      assertTrue(recent.exists())
      store.writeAtomic(store.accountFile(owner), JSONObject().put("preferences", JSONObject().put("historyRetention", "forever")).toString())
      assertFalse(intent.exists())
    } finally {
      store.accountDirectory(owner).deleteRecursively()
      if (previous == null) store.remove(store.authFile) else store.writeAtomic(store.authFile, previous)
    }
  }
}
