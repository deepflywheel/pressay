package com.deepflywheel.pressay

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

/**
 * The unique file layer for local storage on mobile devices.
 *
 * The layout and file name are taken from the contract `LOCAL_FILE` / `LOCAL_DIRECTORY` / `accountDirectoryName()` (paths.ts):
 * Root directory `auth.json`, `device.json`, `keyboard.json`; under `accounts/<encodeURIComponent(userId)>/`
 * `account.json`、`dictionary.json`、`vocabulary.json`、`account.sqlite`。
 *
 * The host app (RN module) and IME share this file, but **there is exactly one writer for each file**:
 * The host app is written in `auth.json`, `device.json`, `account.json`, `dictionary.json`, and `vocabulary.json`.
 * - IME writes `keyboard.json`. Both are updated through PressayAccountDatabase.
 *
 * Read-only byte transfer: If unable to read, only report; run in empty state; do not rename, do not delete, do not rewrite.
 * Container-level damage quarantine is only accessible to the writer.
 * `root` Can be injected for JVM unit testing only; product code is always retrieved from [forContext]'s private filesDir.
 */
class PressayStore(private val root: File) {
  val deviceFile: File get() = File(root, FILE_DEVICE)
  val keyboardFile: File get() = File(root, FILE_KEYBOARD)
  val authFile: File get() = File(root, FILE_AUTH)
  val quotaNoticeAckFile: File get() = File(root, FILE_QUOTA_NOTICE_ACK)

  /** `accounts/<userId>`, the directory names are encoded according to the `encodeURIComponent` semantic percent notation. */
  fun accountDirectory(ownerId: String): File = File(File(root, DIRECTORY_ACCOUNTS), encodeUriComponent(ownerId))

  /** After confirmation by the server, a marker is placed outside the account directory. The marker is removed only after the entire directory is successfully deleted. */
  fun pendingDeletionFile(ownerId: String): File {
    require(ownerId.isNotEmpty() && ownerId != "." && ownerId != "..")
    return File(File(root, DIRECTORY_ACCOUNT_DELETIONS), encodeUriComponent(ownerId))
  }

  fun hasPendingDeletion(ownerId: String): Boolean = ownerId.isNotEmpty() && ownerId != "." && ownerId != ".." && pendingDeletionFile(ownerId).isFile

  fun pendingDeletionOwnerIds(): List<String> {
    fun entries(directory: File): List<File> = if (directory.exists()) checkNotNull(directory.listFiles()).toList() else emptyList()
    val markers = entries(File(root, DIRECTORY_ACCOUNT_DELETIONS))
      .filter { it.isFile && !it.name.startsWith(".") }
    val legacy = entries(File(root, DIRECTORY_ACCOUNTS))
      .filter { it.isDirectory && File(it, FILE_PENDING_DELETION).isFile }
    return (markers + legacy).mapNotNull {
      val ownerId = decodeUriComponent(it.name)
      ownerId.takeIf { owner -> encodeUriComponent(owner) == it.name }
    }.distinct().sorted()
  }

  fun deleteConfirmedAccountData(ownerId: String) {
    val directory = accountDirectory(ownerId)
    val marker = pendingDeletionFile(ownerId)
    if (!marker.isFile && File(directory, FILE_PENDING_DELETION).isFile) {
      check(writeAtomic(marker, "{}"))
    }
    if (storedOwnerId() == ownerId) {
      check(marker.isFile && (authFile.delete() || !authFile.exists()))
    }
    check(directory.deleteRecursively() && !directory.exists())
    check(marker.delete() || !marker.exists())
  }

  fun accountFile(ownerId: String) = File(accountDirectory(ownerId), FILE_ACCOUNT)
  fun dictionaryFile(ownerId: String) = File(accountDirectory(ownerId), FILE_DICTIONARY)
  fun vocabularyFile(ownerId: String) = File(accountDirectory(ownerId), FILE_VOCABULARY)
  fun appHistoryFile(ownerId: String) = File(accountDirectory(ownerId), FILE_HISTORY_APP)
  fun keyboardHistoryFile(ownerId: String) = File(accountDirectory(ownerId), FILE_HISTORY_KEYBOARD)

  /** IME writes words from the direct observation window: IME writes, the host app reads and idempotently merges into the dictionary. */
  fun keyboardDictionaryLogFile(ownerId: String) = File(accountDirectory(ownerId), FILE_DICTIONARY_KEYBOARD)

  /** The host app's quarantined files only allow those that it owns (spec:quarantineFile). */
  fun mainAppOwnedFile(name: String, ownerId: String?): File? = when (name) {
    FILE_DEVICE -> deviceFile
    FILE_ACCOUNT -> ownerId?.let { accountFile(it) }
    FILE_DICTIONARY -> ownerId?.let { dictionaryFile(it) }
    FILE_VOCABULARY -> ownerId?.let { vocabularyFile(it) }
    else -> null
  }

  // MARK: READ: (Pure reading: No verification, no renaming, no deletion)

  /** File original; returns null if not exist or reading failed. Container determination is at the call side (JS's readLocalContainer or the following readObject). */
  fun readText(file: File): String? = if (file.isFile) {
    try {
      file.readText()
    } catch (_: Throwable) {
      null
    }
  } else {
    null
  }

  /** Synonymous with [readText]; the retained name is only for clarity when the calling code knows it is reading a JSON file. */
  fun readJsonText(file: File): String? = readText(file)

  /** Full log text; skipped bad lines line by line from the reading side. */
  fun readLog(file: File): String? = readText(file)

  /**
   * Reading object file: Not a valid JSON or the top level is not an object, i.e., the "container is damaged". Only one log is recorded and null is returned.
   * Whether isolation is applied is determined by the caller—only the writer can call [quarantine] on their own file.
   */
  fun readObject(file: File): JSONObject? {
    val text = readText(file) ?: return null
    return try {
      JSONObject(text)
    } catch (_: Throwable) {
      reportCorrupt(file)
      null
    }
  }

  /** Writer reads own object file: Container is damaged, so it is isolated and continues in an empty state. IME uses it only for keyboard.json. */
  fun readOwnObject(file: File): JSONObject? {
    val text = readText(file) ?: return null
    return try {
      JSONObject(text)
    } catch (_: Throwable) {
      quarantine(file)
      null
    }
  }

  /**
   * Container-level corruption renamed `<name>.corrupt-<timestamp>`, retaining the original bytes; for use by the writer only.
   * Failed to rename (read-only disk), the original file remains in place, and the caller still starts in an empty state.
   */
  fun quarantine(file: File): Boolean {
    if (!file.isFile) return false
    val target = File(file.parentFile, corruptFileName(file.name))
    val renamed = try {
      file.renameTo(target)
    } catch (_: Throwable) {
      false
    }
    // Development Phase Channel: Only output in DEBUG builds; Isolation itself should not fail due to inability to record logs (PressayDevLog).
    PressayDevLog.w(TAG) { if (renamed) "quarantined ${file.name} -> ${target.name}" else "quarantine failed for ${file.name}" }
    return renamed
  }

  private fun reportCorrupt(file: File) {
    PressayDevLog.w(TAG) { "corrupt container ${file.name}; running with empty state" }
  }

  // MARK: Writes

  /** Full rewrite: `.<name>.tmp` → fsync → rename; delete residual temporary files before writing. */
  fun writeAtomic(file: File, text: String): Boolean {
    val directory = file.parentFile ?: return false
    directory.mkdirs()
    val temporary = File(directory, temporaryFileName(file.name))
    temporary.delete()
    try {
      FileOutputStream(temporary).use { stream ->
        stream.write(text.toByteArray(Charsets.UTF_8))
        stream.fd.sync()
      }
      // Windows JVMs cannot replace an existing file with File.renameTo.
      // Android uses POSIX rename, including on API 24 and 25.
      if (File.separatorChar == '\\') {
        replaceOnWindows(temporary, file)
        return true
      }
      if (temporary.renameTo(file)) return true
      temporary.delete()
      return false
    } catch (_: Throwable) {
      temporary.delete()
      return false
    }
  }

  @android.annotation.TargetApi(26)
  private fun replaceOnWindows(source: File, target: File) {
    java.nio.file.Files.move(
      source.toPath(), target.toPath(),
      java.nio.file.StandardCopyOption.ATOMIC_MOVE,
      java.nio.file.StandardCopyOption.REPLACE_EXISTING
    )
  }

  // A failed replacement leaves the last committed bytes intact. Do not let either reader treat
  // those bytes as a current authorization until the corresponding write has succeeded.
  private fun pendingState(file: File) = File(file.parentFile, ".${file.name}.pending")
  fun statePending(file: File) = pendingState(file).exists()

  fun writeState(file: File, text: String?): Boolean {
    val committed = if (text == null) file.delete() || !file.exists() else writeAtomic(file, text)
    val pending = pendingState(file)
    if (!committed) {
      runCatching { pending.createNewFile() }
      return false
    }
    return !pending.exists() || pending.delete()
  }

  fun remove(file: File) {
    file.delete()
  }

  /** The writer cleans the residual temporary files in their files when starting up. */
  fun cleanTemporary(file: File) {
    File(file.parentFile ?: return, temporaryFileName(file.name)).delete()
  }

  /** Existing account directory on disk (does not decode directory names, used only for enumerating files by directory). */
  private fun accountDirectories(): List<File> = File(root, DIRECTORY_ACCOUNTS).listFiles()?.filter(File::isDirectory) ?: emptyList()

  /**
   * Host app starts cleaning up
   * Only remove the remnants of the `.<name>.tmp` form, only clear the files in the host app that are written by the author—root directory `auth.json`.
   * `device.json` corresponds to `account/dictionary/vocabulary.json` and `history.app.jsonl` under each account directory.
   */
  fun sweepMainAppTemporaries() {
    cleanTemporary(authFile)
    cleanTemporary(deviceFile)
    for (directory in accountDirectories()) {
      for (name in arrayOf(FILE_ACCOUNT, FILE_DICTIONARY, FILE_VOCABULARY, FILE_HISTORY_APP)) {
        cleanTemporary(File(directory, name))
      }
    }
  }

  /**
   * IME Start Cleaning (Same as above): IME is `keyboard.json` and `history.keyboard.jsonl` under each account directory
   * The sole writer, only clearing the remnants of these two documents, `.<name>.tmp`.
   */
  fun sweepImeTemporaries() {
    cleanTemporary(keyboardFile)
    for (directory in accountDirectories()) {
      cleanTemporary(File(directory, FILE_HISTORY_KEYBOARD))
      cleanTemporary(File(directory, FILE_DICTIONARY_KEYBOARD))
    }
  }

  /** Log appending: one entry per line, forming a complete line before writing, followed by fsync after appending. */
  fun appendLine(file: File, line: String): Boolean = try {
    file.parentFile?.mkdirs()
    FileOutputStream(file, true).use { stream ->
      stream.write((line.trimEnd('\n') + "\n").toByteArray(Charsets.UTF_8))
      stream.fd.sync()
    }
    true
  } catch (_: Exception) {
    false
  }

  // MARK: Conversation (Host app writes, IME reads only; Shape `{session:{accessToken,expiresAt}, userId}`)

  fun auth(): JSONObject? = readObject(authFile)?.takeUnless {
    val owner = it.optString("userId")
    statePending(authFile) || hasPendingDeletion(owner) || (owner.isNotEmpty() && statePending(accountFile(owner)))
  }

  /** Restored from an interruption where the primary app has confirmed deregistration but not yet cleared credentials. */
  fun storedOwnerId(): String? = readObject(authFile)?.optString("userId")?.ifBlank { null }

  fun ownerId(): String? = auth()?.optString("userId")?.ifBlank { null }

  fun accessToken(): String? = auth()?.optJSONObject("session")?.optString("accessToken")?.ifBlank { null }

  /**
   * Use it for all outlets: The owner and token come from the same snapshot read by `auth.json`
   * ("Before leaving the network, comparison and credential retrieval are done on the same origin"); Calling [ownerId] and [accessToken] is done twice for separate operations.
   * Account can be transferred between two readings.
   */
  fun authSnapshot(): PressayAuthSnapshot = PressayAuthSnapshot.of(auth())

  /**
   * A protected request answered 401 for [accessToken]: invalidate exactly that session, the same way the host app
   * does on session expiry (it deletes `auth.json`). Compare-and-delete under [AUTH_LOCK], which the host app's
   * `writeAuth` also holds, so an old request's late 401 never removes a session written after it (another account
   * or a fresh sign-in). Account directories stay on disk for the same account to sign back in.
   * Returns whether the session was removed.
   */
  fun invalidateSession(accessToken: String, deleted: Boolean = false): Boolean = synchronized(AUTH_LOCK) {
    val rejected = PressayAuthSnapshot.of(readObject(authFile))
    if (rejected.accessToken != accessToken) return false
    if (deleted && !writeAtomic(pendingDeletionFile(rejected.ownerId ?: return false), "{}")) return false
    remove(authFile)
    !authFile.exists()
  }

  // MARK: Device and Account Preferences (host app writes, IME reads only)

  fun device(): JSONObject = readObject(deviceFile) ?: JSONObject()

  fun hasDataSendingConsent(ownerId: String?): Boolean = hasDataSendingConsent(device(), ownerId)

  /** IME's own state (keyboard.json); IME is the writer, and corruption is isolated before writing. */
  fun keyboard(): JSONObject = readObject(keyboardFile) ?: JSONObject()

  /** `accounts/<id>/account.json` = `{user, preferences}`; Prefer read-only cache. */
  fun account(ownerId: String): JSONObject? = readObject(accountFile(ownerId))

  fun preferences(ownerId: String?): JSONObject = ownerId?.let { account(it)?.optJSONObject("preferences") } ?: JSONObject()

  /** Interface Language: `device.localeOverride ?? account.preferences.locale ?? normalizedSystemLocale`. */
  fun displayLocale(): String {
    // The drop-down field is set according to the DISPLAY_LOCALE enumeration `.catch(null)`: if it is not one of the three languages, i.e., null, it will not be normalized.
    val override = device().optString("localeOverride").takeIf { it in DISPLAY_LOCALES }
    if (override != null) return override
    val account = preferences(ownerId()).optString("locale").takeIf { it in DISPLAY_LOCALES }
    if (account != null) return account
    return normalizeDisplayLocale(Locale.getDefault().toLanguageTag())
  }

  /**
   * Inject a dictionary read-only host app derived from `vocabulary.json` (`{vocabulary: [{word, heardAs}]}`), IME does not parse the dictionary.
   *
   * The outbound contract is a strict object array: Here, `{word, heardAs}` is reconstructed item by item, and no redundant keys will be exposed online.
   */
  fun vocabulary(ownerId: String): JSONArray {
    val raw = readObject(vocabularyFile(ownerId))?.optJSONArray("vocabulary") ?: return JSONArray()
    val terms = JSONArray()
    for (index in 0 until raw.length()) {
      if (terms.length() >= DICTIONARY_INJECTION_LIMIT) break
      val entry = raw.optJSONObject(index) ?: continue
      val word = entry.optString("word").trim()
      if (word.isEmpty()) continue
      val heardAs = JSONArray()
      val rawHeardAs = entry.optJSONArray("heardAs") ?: JSONArray()
      for (formIndex in 0 until rawHeardAs.length()) {
        val form = rawHeardAs.optString(formIndex).trim()
        if (form.isNotEmpty()) heardAs.put(form)
      }
      terms.put(JSONObject().put("word", word).put("heardAs", heardAs))
    }
    return terms
  }

  /**
   * Next run's injection list: Host app-derived `vocabulary.json`
   * And add the words written later than this dictionary to the word log of IME learning. The learned words also need to be carried along before merging with the host app.
   *
   * The word lines written earlier than the dictionary have been merged by the host app (the host app merges the logs before loading and rereading to derive the dictionary).
   * If it isn't in the dictionary, it means the user has deleted or modified it, or it has been removed from the budget. Reinserting it will cause the deleted words to continue to bias the recognition.
   */
  fun vocabularyWithLearned(ownerId: String): JSONArray {
    val terms = vocabulary(ownerId)
    val seen = HashSet<String>()
    for (index in 0 until terms.length()) {
      terms.optJSONObject(index)?.optString("word")?.let { seen.add(normalizeWord(it)) }
    }
    val vocabularyFile = vocabularyFile(ownerId)
    val derivedAtMs = if (vocabularyFile.exists()) vocabularyFile.lastModified() else 0L
    for ((word, heardAs) in learnedTerms(ownerId, learnedAfterMs = derivedAtMs)) {
      if (terms.length() >= DICTIONARY_INJECTION_LIMIT) break
      if (!seen.add(normalizeWord(word))) continue
      terms.put(JSONObject().put("word", word).put("heardAs", JSONArray().put(heardAs)))
    }
    return terms
  }

  /** Words learned from the word log (word form → misheard form); only rows with `createdAt` later than [learnedAfterMs] are included, and rows with unreadable times are retained. */
  fun learnedTerms(ownerId: String, learnedAfterMs: Long = 0L): List<Pair<String, String>> {
    val text = readLog(keyboardDictionaryLogFile(ownerId)) ?: return emptyList()
    val learned = LinkedHashMap<String, Triple<String, String, String>>()
    for (raw in text.split('\n')) {
      if (raw.isBlank()) continue
      val line = try {
        JSONObject(raw)
      } catch (_: Throwable) {
        continue
      }
      val word = line.optString("word").trim()
      if (word.isEmpty()) continue
      val learnedAtMs = parseIsoMillis(line.optString("createdAt"))
      if (learnedAtMs != null && learnedAtMs <= learnedAfterMs) continue
      val key = normalizeWord(word)
      when (line.optString("op")) {
        "learn" -> learned[key] = Triple(word, line.optString("heardAs").trim(), line.optString("createdAt"))
      }
    }
    return learned.values.map { it.first to it.second }
  }

  /** Parsing the UTC time written in `nowIso` format; minSdk 24 does not have java.time, so the same format string is used. */
  private fun parseIsoMillis(value: String): Long? = try {
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
      isLenient = false
    }.parse(value)?.time
  } catch (_: Throwable) {
    null
  }

  private fun normalizeWord(word: String): String = java.text.Normalizer.normalize(word, java.text.Normalizer.Form.NFKC).trim().lowercase()

  /** When IME appears, it compresses its word learning log: only the last 200 lines are retained, and lines that cannot be read are written back as they were. */
  fun compactKeyboardDictionaryLog(ownerId: String) {
    val file = keyboardDictionaryLogFile(ownerId)
    val lines = readLog(file)?.split('\n')?.filter { it.isNotBlank() } ?: return
    if (lines.size <= DICTIONARY_LOG_LINE_LIMIT) return
    writeAtomic(file, lines.takeLast(DICTIONARY_LOG_LINE_LIMIT).joinToString("\n", postfix = "\n"))
  }

  // MARK: Log compression (implemented using the compactHistoryLog semantic; writers only compress their own files).

  /**
   * Historical Retention Period (Contract `HISTORY_RETENTION_SCHEMA`): Closed string value, not in days.
   *
   * The number of days is encoded using `0` to indicate not to save, and `-1` to indicate permanent. Readers need to remember these two magic numbers. Worse yet, the sentry can participate in arithmetic operations.
   * If a condition is missed, `-1` will be treated as the number of days until a future deadline. As a result, "permanent" will instead become "fully expired".
   * The string value is described, and no arithmetic operations can be performed: `parse` recognizes it as that level, and if it doesn't recognize it, then it doesn't recognize it.
   *
   * It does not solve the issue of 'unreadable': `parse(null)` still falls back to `DAYS_30`. Any encoding is the same in this case.
   * The change from 'permanent' to 30 days is achieved through the upper-level guard mechanism—without being able to read account preferences, history is not compressed.
   *
   * `expiryDays` is the sole source of days on the native side; otherwise, use the value names elsewhere.
   */
  enum class HistoryRetention(val value: String, val expiryDays: Int?) {
    NONE("none", null),
    DAYS_1("1d", 1),
    DAYS_7("7d", 7),
    DAYS_30("30d", 30),
    FOREVER("forever", null);

    companion object {
      /** Contract `DEFAULT_HISTORY_RETENTION`; also the point where any unreadable values are dropped. */
      val FALLBACK = HistoryRetention.FOREVER

      /** If it can be recognized, it's that version; if not (missing, empty string, unknown value), it's null. Compressed data is thus "if it can't be read, don't delete it." */
      fun parseOrNull(raw: String?): HistoryRetention? = HistoryRetention.entries.firstOrNull { it.value == raw }

      /** For display purposes: If the text cannot be read, it will revert to the default value specified in the contract. Paths that are deleted are marked with `parseOrNull`. */
      fun parse(raw: String?): HistoryRetention = parseOrNull(raw) ?: FALLBACK
    }
  }

  /**
   * Only delete lines that have expired or are blocked by the log monument (`{id, deletedAt}`); write the monument and unreadable lines back as they were.
   * No rewriting if there is no change; retention period `none` deletes the file; `forever` only discards as a monument. Returns whether to write back or delete.
   */
  fun compactLog(file: File, retention: HistoryRetention, nowMs: Long = System.currentTimeMillis()): Boolean {
    val text = readLog(file) ?: return false
    val lines = text.split('\n').filter { it.isNotBlank() }
    if (retention == HistoryRetention.NONE) {
      remove(file)
      return lines.isNotEmpty()
    }
    val expiryDays = retention.expiryDays
    val cutoff = if (expiryDays == null) null else nowMs - expiryDays * 86_400_000L
    val parsed = lines.map { line -> line to parseLogLine(line) }
    val deleted = parsed.mapNotNullTo(HashSet()) { (_, kind) -> (kind as? LogLine.Tombstone)?.id }
    val kept = parsed.filter { (_, kind) ->
      when (kind) {
        is LogLine.Entry -> kind.id !in deleted && (cutoff == null || kind.createdAtMs >= cutoff)
        else -> true
      }
    }
    if (kept.size == lines.size) return false
    if (kept.isEmpty()) {
      remove(file)
      return true
    }
    return writeAtomic(file, kept.joinToString(separator = "\n", postfix = "\n") { it.first })
  }

  /**
   * Export status updated locally: After the failure state is "written here" by the user, it is reclassified as delivered, still on the same line.
   * Adding a new line will cause the same text to appear twice in the history. Only change the `status` in that line, and write the rest of the bytes back as is.
   */
  fun updateLogEntryStatus(file: File, id: String, status: String): Boolean {
    if (status !in HISTORY_STATUSES) return false
    val text = readLog(file) ?: return false
    val lines = text.split('\n').filter { it.isNotBlank() }
    var changed = false
    val rewritten = lines.map { line ->
      val kind = parseLogLine(line)
      if (kind !is LogLine.Entry || kind.id != id || kind.obj.optString("status") == status) return@map line
      changed = true
      kind.obj.put("status", status).toString()
    }
    if (!changed) return false
    return writeAtomic(file, rewritten.joinToString(separator = "\n", postfix = "\n"))
  }

  private sealed class LogLine {
    class Entry(val id: String, val createdAtMs: Long, val obj: JSONObject) : LogLine()
    class Tombstone(val id: String) : LogLine()
    object Unreadable : LogLine()
  }

  /**
   * The record line criterion is completely consistent with iOS `classifyHistoryLine` (PressayStore.swift)—this is the direction of line deletion.
   * The criteria must be the same at both ends: status must be within the valid value set, text must be a string, and durationMs must be...
   * wordCount is a numerical value, createdAt is parseable, and it counts as an entry only if all conditions are met; the tombstone row only has id and deletedAt.
   * All remaining text is "unreadable" and remains unedited.
   */
  private fun parseLogLine(line: String): LogLine {
    val obj = try {
      JSONObject(line)
    } catch (_: Throwable) {
      return LogLine.Unreadable
    }
    val id = obj.optString("id").ifBlank { return LogLine.Unreadable }
    val status = obj.opt("status") as? String
    if (status != null && status in HISTORY_STATUSES &&
      obj.opt("text") is String &&
      obj.opt("durationMs") is Number &&
      obj.opt("wordCount") is Number
    ) {
      val createdAt = (obj.opt("createdAt") as? String)?.let { parseIsoMillis(it) }
      if (createdAt != null) return LogLine.Entry(id, createdAt, obj)
    }
    if (obj.has("deletedAt") && parseIsoMillis(obj.optString("deletedAt")) != null) return LogLine.Tombstone(id)
    return LogLine.Unreadable
  }

  companion object {
    private const val TAG = "PressayStore"

    // Maximum number of common vocabulary entries between the Voice Start and Commands API.
    private const val DICTIONARY_INJECTION_LIMIT = 200

    // Align with the contract LOCAL_FILE / LOCAL_DIRECTORY word-for-word (paths.ts).
    const val FILE_AUTH = "auth.json"
    const val FILE_DEVICE = "device.json"
    const val FILE_KEYBOARD = "keyboard.json"
    const val FILE_ACCOUNT = "account.json"
    const val FILE_HISTORY_APP = "history.app.jsonl"
    const val FILE_HISTORY_KEYBOARD = "history.keyboard.jsonl"
    const val FILE_DICTIONARY = "dictionary.json"
    const val FILE_VOCABULARY = "vocabulary.json"
    const val FILE_DICTIONARY_KEYBOARD = "dictionary.keyboard.jsonl"
    const val DICTIONARY_LOG_LINE_LIMIT = 200
    const val FILE_QUOTA_NOTICE_ACK = "quota-notice-ack.json"
    const val FILE_PENDING_DELETION = "pending-delete"
    const val DIRECTORY_ACCOUNTS = "accounts"
    const val DIRECTORY_ACCOUNT_DELETIONS = "account-deletions"

    /** Three-language baseline (DISPLAY_LOCALE). */
    val DISPLAY_LOCALES = setOf("zh-CN", "zh-TW", "en-US")

    /** Historical valid value set, consistent with iOS `historyStatuses` word-for-word. */
    private val HISTORY_STATUSES = setOf("inserted", "copied", "closed", "failed")

    fun forContext(context: Context): PressayStore = PressayStore(File(context.filesDir, "pressay"))

    /** Serializes every `auth.json` write in the app process (host app `writeAuth` and IME session invalidation). */
    val AUTH_LOCK = Any()

    /** Temporary files are fixed as `.<name>.tmp` (container.ts temporaryFileName). */
    fun temporaryFileName(name: String): String = ".$name.tmp"

    /** `<name>.corrupt-<timestamp>`, the timestamp is the ISO time without `:` and `.` (container.ts corruptFileName). */
    fun corruptFileName(name: String, now: Date = Date()): String = "$name.corrupt-" + nowIso(now).replace(':', '-').replace('.', '-')

    /**
     * `encodeURIComponent` Semantics: RFC 3986 unreserved (letters, numbers, `-_.~`) with additional reserved space for JS
     * Everything except `!'()*` is in UTF-8 byte `%XX` (uppercase). It is not the form encoding of `URLEncoder` (spaces remain unchanged in `+`).
     */
    fun encodeUriComponent(value: String): String {
      val out = StringBuilder(value.length + 8)
      for (byte in value.toByteArray(Charsets.UTF_8)) {
        val c = byte.toInt() and 0xff
        val ch = c.toChar()
        if ((ch in 'A'..'Z') || (ch in 'a'..'z') || (ch in '0'..'9') || ch in "-_.!~*'()") {
          out.append(ch)
        } else {
          out.append('%').append("0123456789ABCDEF"[c shr 4]).append("0123456789ABCDEF"[c and 0x0f])
        }
      }
      return out.toString()
    }

    /** Inverse of [encodeUriComponent]: The `%XX` sequence is restored to UTF-8 bytes, while other characters (including `+`) are retained as they were. */
    fun decodeUriComponent(value: String): String {
      val bytes = ArrayList<Byte>(value.length)
      var index = 0
      while (index < value.length) {
        val ch = value[index]
        if (ch == '%' && index + 2 < value.length) {
          val high = Character.digit(value[index + 1], 16)
          val low = Character.digit(value[index + 2], 16)
          if (high >= 0 && low >= 0) {
            bytes.add(((high shl 4) or low).toByte())
            index += 3
            continue
          }
        }
        bytes.add(ch.code.toByte())
        index += 1
      }
      return String(bytes.toByteArray(), Charsets.UTF_8)
    }

    /** Regions where Traditional Chinese is standardized: Taiwan, Hong Kong, Macau (the localization rules). */
    private val TRADITIONAL_REGIONS = setOf("tw", "hk", "mo")

    /** Normalized to the main language sub-tag in Chinese: Official language and several Chinese language groups that still use Chinese characters for writing. */
    private val CHINESE_PRIMARY_TAGS = setOf("zh", "yue", "cmn", "nan", "hak")

    /**
     * Equivalent to each clause of the contract `normalizeDisplayLocaleOrDefault`.
     *
     * Determined by BCP-47 **subtag**, no prefix matching required: Prefix matching bypasses the subtag boundary.
     * `zha` (in Zhuang language) will be translated into Chinese by `startsWith("zh")`, with `zh-Hant-HK`'s text subtagged in between.
     * `zh-hant` / `zh-hk` Neither of the two prefix rules matches, so traditional Chinese users switched to the simplified interface.
     *
     * Text takes precedence over regionality, `zh-Hans-HK` (simplified Chinese used in Hong Kong is simplified) Therefore, it is simplified.
     * Criterion: PressayStoreTest reads `packages/contracts/fixtures/display-locale.json`.
     * The Swift side runs the same copy.
     */
    fun normalizeDisplayLocale(input: String): String {
      val subtags = input.lowercase(Locale.ROOT).split('-', '_').filter { it.isNotEmpty() }
      val primary = subtags.firstOrNull() ?: return "en-US"
      if (primary !in CHINESE_PRIMARY_TAGS) return "en-US"
      when (subtags.firstOrNull { it.length == 4 }) {
        "hant" -> return "zh-TW"
        "hans" -> return "zh-CN"
      }
      val traditionalRegion = subtags.drop(1).any { it.length == 2 && it in TRADITIONAL_REGIONS }
      return if (traditionalRegion) "zh-TW" else "zh-CN"
    }

    fun nowIso(now: Date = Date()): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
    }.format(now)

    fun parseIsoMillis(value: String): Long? {
      if (value.isBlank()) return null
      for (pattern in arrayOf("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "yyyy-MM-dd'T'HH:mm:ssXXX")) {
        try {
          return SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.parse(value)?.time
        } catch (_: Throwable) {}
      }
      return null
    }
  }
}
