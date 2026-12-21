package com.deepflywheel.pressay

import android.content.Context
import android.system.Os
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import org.json.JSONObject

/** The App and IME share the same SQLite driver, account directory, and immutable migrations. */
internal class PressayAccountDatabase private constructor(private val dir: File, private val db: SQLiteConnection) {
  private val logs = listOf("history.app.jsonl", "history.keyboard.jsonl", "history.jsonl")
  private fun audioPath(id: String) = "recordings/$id/audio.ogg"
  private fun obj(raw: String): JSONObject? {
    // Android's JSONObject can accept extra bytes after the object. Verify the complete JSON before cleaning up the old sources.
    if (run("SELECT json_valid(?)", raw).single()[0] != "1") return null
    return runCatching { JSONObject(raw) }.getOrNull()
  }
  private fun encrypted(value: JSONObject) = value.length() == 5 && value.opt("_encrypted") == true &&
    (value.opt("_v") as? Number)?.toDouble() == 1.0 && value.opt("_type") == "json" &&
    (value.opt("_key") as? String)?.length == 512 && ((value.opt("_data") as? String)?.length ?: 0) in 24..600000

  // ISO-8859-1 mapped byte by byte in memory; lines with decoding failures and original line breaks are retained to avoid overwriting bad bytes during cleanup.
  private fun rawLines(file: File): List<String> {
    val bytes = file.readText(Charsets.ISO_8859_1)
    return buildList {
      var start = 0
      while (start < bytes.length) {
        val lf = bytes.indexOf('\n', start)
        val end = if (lf < 0) bytes.length else lf + 1
        add(bytes.substring(start, end))
        start = end
      }
    }
  }
  private fun decode(line: String): String? = runCatching {
    Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(line.removeSuffix("\n").toByteArray(Charsets.ISO_8859_1))).toString()
  }.getOrNull()
  private fun run(sql: String, vararg args: String?): List<List<String?>> {
    val statement = db.prepare(sql)
    try {
      args.forEachIndexed { i, value -> if (value == null) statement.bindNull(i + 1) else statement.bindText(i + 1, value) }
      val rows = mutableListOf<List<String?>>()
      while (statement.step()) rows.add((0 until statement.getColumnCount()).map { if (statement.isNull(it)) null else statement.getText(it) })
      return rows
    } finally {
      statement.close()
    }
  }
  private fun <T> transaction(work: () -> T): T {
    run("BEGIN IMMEDIATE")
    try {
      val result = work()
      run("COMMIT")
      return result
    } catch (error: Throwable) {
      run("ROLLBACK")
      throw error
    }
  }
  private fun migrate(schema: String) {
    run("PRAGMA busy_timeout=5000")
    run("PRAGMA synchronous=FULL")
    run("PRAGMA secure_delete=ON")
    transaction {
      run("CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)")
      val legacy = run("PRAGMA table_info(schema_migrations)").any { it[1] == "version" }
      val ledger = run(if (legacy) "SELECT version,checksum FROM schema_migrations ORDER BY version" else "SELECT id,checksum FROM schema_migrations ORDER BY id")
      val blocks = schema.replace("\r\n", "\n").split("-- migration ").drop(1)
      check(blocks.isNotEmpty() && ledger.size <= blocks.size && (!legacy || ledger.size <= 1))
      var previousId = ""
      blocks.forEachIndexed { i, block ->
        val version = i + 1
        val id = block.substringBefore('\n')
        check(Regex("[0-9]{4}_[a-z][a-z0-9_]*").matches(id) && id.take(4).toInt() == version)
        val body = block.substringAfter('\n').trim()
        val checksum = sha(body)
        if (i < ledger.size) {
          check(ledger[i] == listOf(if (legacy) version.toString() else id, checksum))
          previousId = id
        } else {
          body.split("\n-- statement\n").forEach { run(it) }
          if (version == 1) {
            importLegacy()
            run("INSERT INTO schema_migrations(version,checksum) VALUES(?,?)", "1", checksum)
          } else {
            run("INSERT INTO schema_migrations(id,checksum) VALUES(?,?)", id, checksum)
          }
        }
      }
      // Only the migration performed this time is recorded; times not recorded in the old v1 remain NULL.
      run("UPDATE schema_migrations SET applied_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id>?", previousId)
    }
  }
  fun write(row: JSONObject, policy: String, source: String? = null, digest: String? = null) {
    val id = row.getString("id")
    if (tombstone(row)) {
      run("INSERT OR IGNORE INTO history_deletions VALUES(?)", id)
      return
    }
    check(entry(row))
    val recording = row.optString("recordingId").takeIf(uuid::matches) ?: id.takeIf {
      uuid.matches(it) &&
        (File(dir, "recordings/$id").isDirectory || run("SELECT 1 FROM history WHERE audio_local_path=? LIMIT 1", audioPath(id)).isNotEmpty())
    }
    run("INSERT INTO write_history VALUES(?,?,?,?,?)", row.toString(), recording?.let(::audioPath), policy, source, digest)
  }
  fun putAudio(metadata: JSONObject) {
    val id = metadata.getString("id")
    require(uuid.matches(id))
    run("INSERT INTO write_audio VALUES(?,?)", metadata.toString(), audioPath(id))
  }
  fun audio(id: String): JSONObject? = run(
    "SELECT audio_metadata FROM history WHERE audio_local_path=? AND audio_metadata IS NOT NULL LIMIT 1",
    audioPath(id)
  ).firstOrNull()?.get(0)?.let(::obj)
  fun audioIds() = run("SELECT DISTINCT audio_local_path FROM history WHERE audio_metadata IS NOT NULL")
    .map { it[0]!!.split('/')[1] }
  fun modified(id: String) = run("SELECT modified_ms FROM audio_modifications WHERE path=?", audioPath(id)).firstOrNull()?.get(0)?.toLong()
  fun removeAudio(id: String) {
    run("INSERT INTO remove_audio VALUES(?)", audioPath(id))
  }
  fun applyRetention(retention: PressayStore.HistoryRetention) {
    if (retention == PressayStore.HistoryRetention.NONE) {
      prune(null)
      run("INSERT OR IGNORE INTO legacy_cleanup(path) VALUES('purge-history')")
    } else {
      retention.expiryDays?.let { prune(PressayStore.nowIso(java.util.Date(System.currentTimeMillis() - it * 86400000L))) }
    }
  }
  private fun prune(cutoff: String?) {
    run("INSERT OR IGNORE INTO history_deletions SELECT id FROM history WHERE status IS NOT NULL AND (? IS NULL OR julianday(createdAt)<julianday(?))", cutoff, cutoff)
  }
  fun history(): String {
    val pending = mutableMapOf<String, Map<String, Any?>>()
    return run("SELECT entry,pending_source,pending_digest FROM history_entries").joinToString("\n") { row ->
      val value = row[0]!!
      val source = row[1]
      if (source == null) {
        value
      } else {
        // When the original text is deleted, truncated, or contains corrupted bytes, the entry becomes an entry without any context. In this case, the entire line cannot be read properly due to the missing original text.
        val contexts = pending.getOrPut(source) {
          runCatching { rawLines(File(dir, source)).mapNotNull(::decode).associate { sha(it) to obj(it)?.opt("context") } }
            .getOrElse {
              PressayDevLog.w(TAG) { "pending source unreadable: $source ${it.javaClass.simpleName}" }
              emptyMap()
            }
        }
        val context = contexts[row[2]]
        if (context == null) {
          PressayDevLog.w(TAG) { "pending context missing: $source" }
          value
        } else {
          JSONObject(value).put("context", context).toString()
        }
      }
    }
  }
  private fun importLine(row: JSONObject, source: String, hash: String, policy: String = "import") {
    run("INSERT OR IGNORE INTO legacy_lines VALUES(?,?)", source, hash)
    val plain = row.optJSONObject("context")
    if (plain != null && !encrypted(plain)) {
      row.remove("context")
      write(row, policy, source, hash)
    } else {
      write(row, policy)
    }
  }
  private fun importLegacy() {
    val root = File(dir, "recordings")
    val names = checkNotNull(dir.list()).toSet()
    if ("recordings" in names) {
      for (folder in checkNotNull(root.listFiles())) {
        if (!folder.isDirectory || !uuid.matches(folder.name)) continue
        val file = File(folder, "recording.json")
        if (File(folder, "audio.ogg").isFile) run("INSERT OR IGNORE INTO history(id,audio_local_path) VALUES(?,?)", folder.name, audioPath(folder.name))
        if ("recording.json" !in checkNotNull(folder.list())) continue
        val contents = file.readBytes()
        val raw = contents.toString(Charsets.UTF_8)
        if (!contents.contentEquals(raw.toByteArray(Charsets.UTF_8))) continue
        val metadata = obj(raw) ?: continue
        if (metadata.optString("id") != folder.name) continue
        putAudio(metadata)
        run("UPDATE audio_modifications SET modified_ms=? WHERE path=?", file.lastModified().toString(), audioPath(folder.name))
        run("INSERT INTO legacy_cleanup VALUES(?,?)", file.relativeTo(dir).invariantSeparatorsPath, sha(raw))
      }
    }
    for (name in logs) {
      val file = File(dir, name)
      if (name !in names) continue
      for (raw in rawLines(file)) {
        val line = decode(raw) ?: continue
        val row = obj(line) ?: continue
        if (!entry(row) && !tombstone(row)) continue
        importLine(row, name, sha(line))
      }
      run("INSERT INTO legacy_cleanup(path) VALUES(?)", name)
    }
  }
  private fun signature(row: JSONObject) = listOf(row.optString("id"), row.optString("createdAt"), row.optString("text"))

  // SQLite affinity can hide a malformed winner. Inspect all receipted sources before any file or
  // digest is removed, then replay the affected IDs in the original import order. Only the first
  // readable row bypasses the old winner. The regular trigger resolves later rows and tombstones.
  private fun repairLegacyWinners(pendingLogs: List<String>): Boolean {
    val damaged = mutableSetOf<List<String>>()
    val readable = mutableSetOf<List<String>>()
    for (name in pendingLogs) {
      val imported = run("SELECT digest FROM legacy_lines WHERE source=?", name).map { it[0] }.toSet()
      for (raw in rawLines(File(dir, name))) {
        val line = decode(raw) ?: continue
        val row = obj(line) ?: continue
        if (entry(row)) readable.add(signature(row))
        else if (!tombstone(row) && sha(line) in imported) damaged.add(signature(row))
      }
    }
    val ids = damaged.map { it.first() }.toSet().filterTo(mutableSetOf()) { id ->
      val saved = run("SELECT entry FROM history_entries WHERE id=?", id).firstOrNull()?.get(0)?.let(::obj)
      saved != null && signature(saved) in damaged && (!entry(saved) || signature(saved) !in readable)
    }
    if (ids.isEmpty()) return false
    val repaired = mutableSetOf<String>()
    for (name in pendingLogs) {
      for (raw in rawLines(File(dir, name))) {
        val line = decode(raw) ?: continue
        val row = obj(line) ?: continue
        val id = row.optString("id")
        if (id !in ids || (!entry(row) && !tombstone(row))) continue
        importLine(row, name, sha(line), if (repaired.add(id)) "repair" else "import")
      }
    }
    return repaired.isNotEmpty()
  }

  private fun cleanSources() {
    val receipts = run("SELECT path,manifest_digest FROM legacy_cleanup")
    val pendingLogs = logs.filter { name -> receipts.any { it[0] == name } && File(dir, name).exists() }
    if (receipts.none { it[0] == "purge-history" } && repairLegacyWinners(pendingLogs)) return
    for (receipt in receipts) {
      val name = receipt[0]!!
      if (name == "purge-history") {
        for (log in logs) {
          val file = File(dir, log)
          if (file.exists()) check(file.delete())
        }
        run("DELETE FROM legacy_cleanup WHERE path=?", name)
        continue
      }
      val parts = name.split('/')
      require(name in logs || (parts.size == 3 && parts[0] == "recordings" && uuid.matches(parts[1]) && parts[2] == "recording.json"))
      val file = File(dir, name)
      if (file.exists() && name in logs) {
        val temporary = File(dir, ".$name.sqlite.tmp")
        if (temporary.exists()) check(temporary.delete())
        val source = rawLines(file)
        val keep = mutableListOf<String>()
        var pending = false
        val account = File(dir, "account.json")
        val key = if (account.exists()) obj(account.readText())?.optString("encryptionPublicKey") else null
        val imported = run("SELECT digest FROM legacy_lines WHERE source=?", name).map { it[0] }.toSet()
        for (raw in source) {
          val line = decode(raw)
          if (line == null) {
            keep.add(raw)
            continue
          }
          val row = obj(line)
          if (row == null || (!entry(row) && !tombstone(row))) {
            keep.add(raw)
            continue
          }
          val hash = sha(line)
          if (hash !in imported) {
            importLine(row, name, hash)
            keep.add(raw)
            pending = true
            continue
          }
          // Old builds recorded a digest even when an unreadable winner displaced this row.
          // Only repair missing or unreadable winners, then recheck after a committed transaction.
          val id = row.getString("id")
          val proof = run(PressayHistoryFormat.verifyImport, id, line).single()
          if (proof[0] == "1") continue
          val stored = proof[1]?.let(::obj)
          if (tombstone(row) || stored == null || !entry(stored) || proof[4] == "older") {
            importLine(row, name, hash, if (proof[4] == "older") "import" else "repair")
            keep.add(raw)
            pending = true
            continue
          }
          if (proof[4] == "newer") continue
          if (proof[2] != name || proof[3] != hash) {
            val plain = row.optJSONObject("context")?.let { !encrypted(it) } == true
            if (proof[4] != "match" || (plain && stored.optJSONObject("context")?.let(::encrypted) != true)) keep.add(raw)
            continue
          }
          val sealed = row.optJSONObject("context")?.let { PressayContextEnvelope.encrypt(it, key) }
          if (sealed != null) {
            run("UPDATE history SET audio_context=? WHERE id=? AND status IS NOT NULL", sealed.toString(), id)
            run("UPDATE history_details SET pending_source=NULL,pending_digest=NULL WHERE id=?", id)
          }
          keep.add(raw)
          pending = true
        }
        if (keep.isEmpty()) {
          check(file.delete())
        } else {
          if (source != keep) {
            // In the same directory, perform atomic replacement. The main file remains intact until synchronization is completed, compatible with API 24.
            FileOutputStream(temporary).use { out ->
              for (line in keep) out.write(line.toByteArray(Charsets.ISO_8859_1))
              out.fd.sync()
            }
            Os.rename(temporary.absolutePath, file.absolutePath)
          }
        }
        if (pending) continue
      } else if (file.exists()) {
        val digest = sha(file.readBytes())
        if (digest != receipt[1]) continue
        check(file.delete())
      }
      run("DELETE FROM legacy_cleanup WHERE path=?", name)
    }
  }
  companion object {
    private fun validDate(value: Any?) = value is String && PressayHistoryFormat.date.matches(value)
    private fun nullableString(value: Any?) = value is String || value === JSONObject.NULL
    private fun count(value: Any?) = value is Number && value.toDouble() in 0.0..9007199254740991.0 && value.toDouble() % 1.0 == 0.0

    // Never let a row the shared reader would drop displace a readable entry or qualify for source cleanup.
    internal fun entry(row: JSONObject) =
      (row.opt("id") as? String)?.isNotEmpty() == true && (row.opt("status") as? String) in PressayHistoryFormat.statuses &&
        row.opt("text") is String && validDate(row.opt("createdAt")) &&
        nullableString(row.opt("appName")) && nullableString(row.opt("detectedLanguage")) &&
        count(row.opt("durationMs")) && count(row.opt("wordCount"))

    internal fun tombstone(row: JSONObject) =
      !row.has("createdAt") && !row.has("status") && validDate(row.opt("deletedAt")) &&
        (row.opt("id") as? String)?.isNotEmpty() == true


    private const val TAG = "PressayAccountDatabase"
    private val uuid = Regex("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
    private const val hex = "0123456789abcdef"
    private fun sha(value: String) = sha(value.toByteArray(Charsets.UTF_8))
    private fun sha(bytes: ByteArray) = buildString(64) {
      for (byte in MessageDigest.getInstance("SHA-256").digest(bytes)) {
        append(hex[(byte.toInt() and 255) ushr 4])
        append(hex[byte.toInt() and 15])
      }
    }
    fun <T> access(context: Context, dir: File, action: (PressayAccountDatabase) -> T): T {
      check(dir.isDirectory || dir.mkdirs())
      val db = BundledSQLiteDriver().open(File(dir, "account.sqlite").absolutePath)
      try {
        val store = PressayAccountDatabase(dir, db)
        val schema = context.assets.open("account.sql").bufferedReader().use { it.readText() }
        store.migrate(schema)
        store.transaction { store.cleanSources() }
        val result = store.transaction { action(store) }
        store.transaction { store.cleanSources() }
        return result
      } finally {
        db.close()
      }
    }

    fun appendKeyboardHistory(context: Context, store: PressayStore, expectedAuth: PressayAuthSnapshot, entry: JSONObject): Boolean {
      val owner = expectedAuth.ownerId ?: return false
      if (expectedAuth.accessToken == null || store.authSnapshot() != expectedAuth) return false
      return access(context, store.accountDirectory(owner)) { db ->
        val retention = PressayStore.HistoryRetention.parseOrNull(store.preferences(owner).optString("historyRetention"))
        if (retention == PressayStore.HistoryRetention.NONE || store.authSnapshot() != expectedAuth) return@access false
        db.write(entry, "append")
        true
      }
    }

    fun compactKeyboardHistory(context: Context, store: PressayStore, expectedAuth: PressayAuthSnapshot) {
      val owner = expectedAuth.ownerId ?: return
      if (expectedAuth.accessToken == null || store.authSnapshot() != expectedAuth) return
      val directory = store.accountDirectory(owner)
      if (!isCurrent(context, directory)) return
      access(context, directory) { db ->
        // Obtain the write lock on the database, then read the account preferences, and verify the session before deletion. Preferences acquired during queueing cannot be deleted.
        val retention = PressayStore.HistoryRetention.parseOrNull(store.preferences(owner).optString("historyRetention"))
        if (retention != null && store.authSnapshot() == expectedAuth) db.applyRetention(retention)
      }
    }

    /**
     * Has the account library been migrated to the current version. Read-only check: if the library file does not exist, no creation, no transaction writing, no migration, and no cleanup of the old source.
     * The keyboard only performs optional expiration compression after the migration of the host app and the import of old logs; if it cannot be read, it is considered not migrated.
     */
    fun isCurrent(context: Context, dir: File): Boolean = runCatching {
      val file = File(dir, "account.sqlite")
      if (!file.isFile) return false
      // No busy_timeout: The host app is holding a write lock (mostly during migration) and is immediately deemed not migrated. No compression is performed in this round.
      val versions = context.assets.open("account.sql").bufferedReader().use { it.readText() }
        .replace("\r\n", "\n").split("-- migration ").size - 1
      val db = BundledSQLiteDriver().open(file.absolutePath)
      try {
        val statement = db.prepare("SELECT count(*) FROM schema_migrations")
        try {
          versions > 0 && statement.step() && statement.getLong(0) == versions.toLong()
        } finally {
          statement.close()
        }
      } finally {
        db.close()
      }
    }.getOrDefault(false)
  }
}
