package com.deepflywheel.pressay

import android.content.Context
import com.deepflywheel.pressay.audio.RecordingCodec
import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject

/**
 * App and IME share this one process-owned writer. No path is accepted from JavaScript.
 *
 * Thread Convention:
 * - [lock] Only protects the captures and transient memory tables. No disk or account database access is performed during its holding period. The keyboard main thread and the audio capture thread do not wait for IO to access it.
 * Encoding writes to the [queue], only encoding and closing the encoder, without touching the account database: slow databases cannot be used for audio capture.
 * Account library access is handled via [accounts] (a process-internal serial queue shared with keyboard history): Recording lists are stored in the order they are submitted, with the recording list being opened first, followed by the sealing.
 * The keyboard main thread only uses [begin], [append], [finish], [updateLater], and [discardTransient], none of which are related to the account library.
 */
class PressayRecordingStore private constructor(private val context: Context) {
  private val store = PressayStore.forContext(context)
  private val lock = Any()
  private val queue = Executors.newSingleThreadExecutor()
  private val accounts = PressayAccountQueue.keyboard
  private val pending = AtomicInteger()

  /** Total byte count of all account recording files; negative numbers indicate unstatistical data. Statistical updates are cumulative during archiving, and the total space limit is determined based on recording start, rather than traversing directories in the main thread. */
  private val audioBytes = AtomicLong(-1)
  private val sweeper = Executors.newSingleThreadScheduledExecutor()
  private val captures = mutableMapOf<String, Capture>()
  private data class TransientRecording(val auth: String, val audio: ByteArray, val manifest: JSONObject)
  private val transient = mutableMapOf<String, TransientRecording>()
  private data class Capture(val owner: String, val auth: String, val id: String, val manifest: JSONObject, var encoder: Long, val memoryOnly: Boolean = false, var samples: Long = 0, @Volatile var failed: Boolean = false)

  /** Results after closing the encoder: [manifest] is immediately available; [settle] involves the pending disk wiping, summary generation, and database unloading, which must be performed on [accounts]. There is no such feature for pure memory recording. */
  private class Closing(val manifest: JSONObject?, val settle: (() -> JSONObject?)?)
  init {
    sweeper.scheduleAtFixedRate({ runCatching { sweep() } }, 0, 60, TimeUnit.SECONDS)
  }
  private fun auth(): String? {
    val snapshot = store.authSnapshot()
    return if (snapshot.ownerId != null && snapshot.accessToken != null) snapshot.ownerId + "\n" + snapshot.accessToken else null
  }
  private fun owner(): String = store.ownerId() ?: error("Recording owner unavailable")
  private fun root(owner: String) = File(store.accountDirectory(owner), "recordings")
  private fun directory(owner: String, id: String): File {
    require(UUID.fromString(id).toString() == id.lowercase())
    return File(root(owner), id)
  }
  private fun retention(owner: String) = store.readObject(store.accountFile(owner))?.optJSONObject("preferences")?.optString("historyRetention")
  private fun expired(owner: String, manifest: JSONObject?, dir: File): Boolean {
    val hours = when (retention(owner)) {
      "none" -> return true
      "1d" -> 24
      "7d" -> 168
      "30d" -> 720
      else -> return false
    }
    val created = runCatching { Instant.parse(manifest?.getString("createdAt")).toEpochMilli() }.getOrNull()
      ?: listOf(dir, File(dir, "audio.ogg"), File(dir, "recording.json")).maxOf { it.lastModified() }
    return created > 0 && created + hours * 3600000L <= System.currentTimeMillis()
  }
  private fun active(id: String) = synchronized(lock) { captures.containsKey(id) }
  private fun measureAudioBytes(): Long = store.accountDirectory("recording-scan").parentFile!!
    .walkTopDown().filter { it.isFile && it.name == "audio.ogg" }.sumOf { it.length() }

  /** Call only on [accounts]. */
  private fun write(owner: String, id: String, manifest: JSONObject) {
    check(manifest.getString("id") == id)
    PressayAccountDatabase.access(context, store.accountDirectory(owner)) { it.putAudio(manifest) }
  }

  /** Call only on [accounts]. */
  private fun load(owner: String, id: String): JSONObject {
    val value = PressayAccountDatabase.access(context, store.accountDirectory(owner)) { it.audio(id) } ?: error("Recording unavailable")
    check(value.optString("id") == id && (!expired(owner, value, directory(owner, id)) || value.optBoolean("abandonRequested")))
    return value
  }

  /**
   * The calling thread only checks ownership, opens the encoder, and registers the capture; the recording list is handed over to [accounts] for storage. Even when the library has not been migrated, it completes the migration in the background.
   * The keyboard main thread does not wait for this write operation: If it cannot write, mark the capture as a failure, which will be reported by the subsequent [append] operation.
   * [awaitManifest] For the native module thread of the host app: Wait for the manifest to be loaded into the database. If it fails, cancel the recording and throw an exception.
   */
  fun begin(id: String, mode: String, expected: PressayAuthSnapshot? = null, allowTransient: Boolean = false, awaitManifest: Boolean = false, practice: Boolean = false): Boolean {
    val snapshot = store.authSnapshot()
    check(expected == null || expected == snapshot)
    val owner = snapshot.ownerId ?: error("Recording owner unavailable")
    val binding = snapshot.accessToken?.let { owner + "\n" + it } ?: error("Recording owner unavailable")
    val retention = retention(owner) ?: return false
    check(mode == "dictation" || mode == "command" || mode == "translation")
    require(UUID.fromString(id).toString() == id.lowercase())
    val manifest = JSONObject().put("version", 1).put("id", id).put("createdAt", Instant.now().toString()).put("mode", if (mode == "translation") "dictation" else mode).put("inputMode", mode).put("state", "capturing").put("sampleCount", 0)
    if (practice || retention == "none") {
      if (!allowTransient) return false
      check(synchronized(lock) { !captures.containsKey(id) && !transient.containsKey(id) })
      val encoder = RecordingCodec.open(null)
      check(encoder != 0L)
      synchronized(lock) { captures[id] = Capture(owner, binding, id, manifest, encoder, memoryOnly = true) }
      return true
    }
    val bytes = audioBytes.get().takeIf { it >= 0 } ?: measureAudioBytes().also(audioBytes::set)
    check(bytes + PressayRecordingLimits.MAX_AUDIO_BYTES <= 512L * 1024 * 1024)
    val dir = directory(owner, id)
    check(!dir.exists() && dir.mkdirs())
    val encoder = RecordingCodec.open(File(dir, "audio.ogg").absolutePath)
    if (encoder == 0L) {
      dir.deleteRecursively()
      error("Recording encoder unavailable")
    }
    val capture = Capture(owner, binding, id, manifest, encoder)
    synchronized(lock) { captures[id] = capture }
    // The list will also be rewritten when sealed: the copy at this moment is handed over to the queue.
    val opening = JSONObject(manifest.toString())
    if (awaitManifest) {
      try {
        accounts.await { write(owner, id, opening) }
      } catch (error: Throwable) {
        synchronized(lock) { captures.remove(id) }
        queue.execute {
          RecordingCodec.close(capture.encoder)
          dir.deleteRecursively()
        }
        throw error
      }
    } else {
      accounts.run {
        try {
          write(owner, id, opening)
        } catch (error: Throwable) {
          capture.failed = true
          PressayDevLog.w(TAG) { "recording manifest not opened: ${error.javaClass.simpleName}" }
        }
      }
    }
    return true
  }
  fun append(id: String, bytes: ByteArray, count: Int) {
    val capture = synchronized(lock) { captures[id] } ?: return
    check(!capture.failed) { "Recording write failed" }
    if (count <= 0 || count % 2 != 0 || pending.addAndGet(count) > 320000) {
      if (count > 0) pending.addAndGet(-count)
      capture.failed = true
      error("Recording write queue exhausted")
    }
    val copy = bytes.copyOf(count)
    queue.execute {
      try {
        if (capture.failed || capture.auth != auth() || (!capture.memoryOnly && retention(capture.owner) == "none")) {
          capture.failed = true
          return@execute
        }
        check(capture.samples + count / 2 <= PressayRecordingLimits.MAX_SAMPLES)
        check(RecordingCodec.write(capture.encoder, copy, count) == 0)
        capture.samples += count / 2
      } catch (_: Throwable) {
        capture.failed = true
      } finally {
        pending.addAndGet(-count)
      }
    }
  }
  fun appendActive(bytes: ByteArray, count: Int) {
    val id = synchronized(lock) { captures.keys.firstOrNull() } ?: return
    append(id, bytes, count)
  }

  /** Remove the capture, wait for the encoding queue to empty, and turn off the encoder (seal and write to the queue). Do not access the account library. */
  private fun close(id: String, complete: Boolean): Closing? {
    val capture = synchronized(lock) { captures.remove(id) } ?: return null
    return queue.submit<Closing> {
      if (capture.memoryOnly) {
        if (!complete || capture.failed || capture.auth != auth()) {
          RecordingCodec.close(capture.encoder)
          return@submit Closing(null, null)
        }
        val audio = RecordingCodec.finishMemory(capture.encoder) ?: error("Recording unavailable")
        capture.manifest.put("state", "sealed").put("sampleCount", capture.samples).put("sha256", digest(audio))
        val binding = auth()
        synchronized(lock) { if (capture.auth == binding) transient[id] = TransientRecording(capture.auth, audio, capture.manifest) }
        return@submit Closing(capture.manifest, null)
      }
      val closed = RecordingCodec.close(capture.encoder) == 0
      capture.encoder = 0
      val dir = directory(capture.owner, id)
      if (retention(capture.owner) == "none") {
        return@submit Closing(null) {
          dir.deleteRecursively()
          PressayAccountDatabase.access(context, store.accountDirectory(capture.owner)) { it.removeAudio(id) }
          null
        }
      }
      if (capture.auth != auth()) return@submit Closing(null) { null }
      capture.manifest.put("state", if (complete && closed && !capture.failed) "sealed" else "incomplete").put("sampleCount", capture.samples)
      val file = File(dir, "audio.ogg")
      Closing(JSONObject(capture.manifest.toString())) {
        RandomAccessFile(file, "rw").use { it.fd.sync() }
        capture.manifest.put("sha256", digest(file))
        write(capture.owner, id, capture.manifest)
        val length = file.length()
        audioBytes.updateAndGet { if (it < 0) it else it + length }
        capture.manifest
      }
    }.get()
  }

  /**
   * Sealed for keyboard use: Return to the status and sample count immediately after the encoding queue is empty. Write to disk, generate summaries, and store lists for [accounts]. The returned list does not include `sha256`.
   * Return null when no capture is in progress, do not read the account database retrospectively.
   */
  fun finish(id: String, complete: Boolean = true): JSONObject? {
    val closing = close(id, complete) ?: return null
    closing.settle?.let { settle ->
      accounts.run { runCatching(settle).onFailure { PressayDevLog.w(TAG) { "recording manifest not sealed: ${it.javaClass.simpleName}" } } }
    }
    return closing.manifest
  }

  /** Return the complete list after the inventory is stored in the database; only used for background threads, [finish] is used for the main keyboard thread. */
  fun seal(id: String, complete: Boolean = true): JSONObject? {
    val closing = close(id, complete) ?: return runCatching { manifest(id) }.getOrNull()
    val settle = closing.settle ?: return closing.manifest
    return accounts.await(settle)
  }

  /** Account database; for use only by background threads. */
  fun manifest(id: String): JSONObject {
    val binding = auth()
    synchronized(lock) { transient[id]?.takeIf { it.auth == binding }?.let { return JSONObject(it.manifest.toString()) } }
    return accounts.await { load(owner(), id) }
  }
  fun transcriptionBytes(id: String): ByteArray? {
    val binding = auth()
    return synchronized(lock) { transient[id]?.takeIf { it.auth == binding }?.audio }
  }

  /** A secure-field transition discards both active and already sealed audio for the original run.
   * Unregister the capture immediately so a concurrent logout cannot turn it into an incomplete entry.
   * Queue deletion after any pending opening write, without waiting for the database on the IME thread.
   */
  fun discardSecureRun(id: String, auth: PressayAuthSnapshot) {
    val owner = auth.ownerId ?: return
    val capture = synchronized(lock) {
      transient.remove(id)
      captures[id]?.takeIf { it.owner == owner }?.also {
        it.failed = true
        captures.remove(id)
      }
    }
    if (capture != null) queue.execute { RecordingCodec.close(capture.encoder) }
    accounts.run {
      runCatching { removeStored(owner, id) }
        .onFailure { PressayDevLog.w(TAG) { "secure recording not removed: ${it.javaClass.simpleName}" } }
    }
  }

  fun isTransient(id: String) = synchronized(lock) { transient.containsKey(id) }
  fun discardTransient(id: String) {
    val capture = synchronized(lock) {
      transient.remove(id)
      captures[id]?.takeIf { it.memoryOnly }?.also { captures.remove(id) }
    }
    if (capture != null) queue.execute { RecordingCodec.close(capture.encoder) }
  }
  private val patchable = setOf("diagnostics", "state", "taskId", "attemptRequestId", "recoveredText", "noSpeech", "cancelled", "abandonRequested", "historyId")

  /** Pure memory recording updates the inventory in place; returns null when it is not pure memory recording. */
  private fun reviseTransient(id: String, patch: JSONObject): JSONObject? {
    patch.keys().forEach { check(it in patchable) }
    val binding = auth()
    return synchronized(lock) {
      transient[id]?.takeIf { it.auth == binding }?.manifest?.let { value ->
        patch.keys().forEach { value.put(it, patch.get(it)) }
        JSONObject(value.toString())
      }
    }
  }

  /** Call only on [accounts]. */
  private fun revise(id: String, patch: JSONObject): JSONObject {
    val owner = owner()
    reviseTransient(id, patch)?.let { return it }
    val value = load(owner, id)
    patch.keys().forEach { value.put(it, patch.get(it)) }
    if (patch.length() != 0) write(owner, id, value)
    return JSONObject(value.toString())
  }

  /** Equal account libraries; only for background threads, use [updateLater] for the main keyboard thread. */
  fun update(id: String, patch: JSONObject): JSONObject = accounts.await { revise(id, patch) }

  /** List modification for unequal results: This recording has been submitted for recording and sealing, and then stored in the database. */
  fun updateLater(id: String, patch: JSONObject) {
    if (reviseTransient(id, patch) != null) return
    accounts.run { runCatching { revise(id, patch) }.onFailure { PressayDevLog.w(TAG) { "recording manifest not updated: ${it.javaClass.simpleName}" } } }
  }

  /** Scheduled cleanup: First, calculate the total space (without touching the account database), and then schedule the expired items to be cleaned up in [accounts]. */
  internal fun sweep() {
    runCatching { audioBytes.set(measureAudioBytes()) }
    accounts.run { prune(importing = false) }
  }

  /**
   * Call only on [accounts]. When [importing] is false, do not perform the initial migration or import of old logs for the host app:
   * Accounts whose account libraries have not been migrated to the current version, whose library files do not exist, or whose host apps are holding a write lock will be skipped in this round.
   */
  private fun prune(importing: Boolean) {
    val accountsRoot = store.accountDirectory("recording-scan").parentFile!!
    for (account in accountsRoot.listFiles().orEmpty().filter { it.isDirectory }) {
      if (!importing && !PressayAccountDatabase.isCurrent(context, account)) continue
      val entryOwner = PressayStore.decodeUriComponent(account.name)
      runCatching {
        PressayAccountDatabase.access(context, account) { db ->
          val ids = db.audioIds().toSet() + root(entryOwner).list().orEmpty()
          for (id in ids) {
            val dir = runCatching { directory(entryOwner, id) }.getOrNull() ?: continue
            if (active(id)) continue
            val value = db.audio(id)
            val cleanupIntent = value?.optBoolean("abandonRequested") == true && value.optLong("sampleCount") == 0L
            val due = if (cleanupIntent) {
              db.modified(id)?.let { it + 86400000L <= System.currentTimeMillis() } == true
            } else {
              expired(entryOwner, value, dir)
            }
            if (due && (!dir.exists() || dir.deleteRecursively())) db.removeAudio(id)
          }
        }
      }
    }
  }

  /** Host app Audio Recorder List: Migration and import will proceed as usual. It is stored in the account database; only used for background threads. */
  fun list(): List<JSONObject> = accounts.await {
    prune(importing = true)
    val owner = owner()
    PressayAccountDatabase.access(context, store.accountDirectory(owner)) { db ->
      db.audioIds().mapNotNull { id ->
        val dir = directory(owner, id)
        val value = db.audio(id) ?: return@mapNotNull null
        if (expired(owner, value, dir) && !value.optBoolean("abandonRequested")) return@mapNotNull null
        if (value.optString("state") == "capturing" && !active(id)) {
          value.put("state", "incomplete")
          val audio = File(dir, "audio.ogg")
          if (audio.isFile) value.put("sampleCount", RecordingCodec.samples(audio.absolutePath)).put("sha256", digest(audio))
          db.putAudio(value)
        }
        value
      }
    }
  }

  /** Account database; for use only by background threads. */
  /** Read once so the uploaded bytes are exactly those verified against the account manifest. */
  fun feedbackAudio(id: String): ByteArray {
    val owner = owner()
    val manifest = accounts.await { load(owner, id) }
    check(manifest.optString("state") != "capturing" && !manifest.optBoolean("abandonRequested"))
    val file = File(directory(owner, id), "audio.ogg")
    check(file.length() in 1..PressayRecordingLimits.MAX_AUDIO_BYTES)
    val data = file.readBytes()
    check(digest(data) == manifest.optString("sha256"))
    var offset = 0
    while (data.size - offset >= 27) {
      check(String(data, offset, 4, Charsets.US_ASCII) == "OggS" && data[offset + 4].toInt() == 0)
      val count = data[offset + 26].toInt() and 255
      var next = offset + 27 + count
      check(next <= data.size)
      for (index in 0 until count) next += data[offset + 27 + index].toInt() and 255
      check(next <= data.size)
      if ((data[offset + 5].toInt() and 4) != 0) {
        check(next == data.size && this.owner() == owner)
        return data
      }
      offset = next
    }
    error("Unsealed recording")
  }

  fun audio(id: String): File {
    val owner = owner()
    val value = accounts.await { load(owner, id) }
    check(value.optString("state") != "capturing")
    return File(directory(owner, id), "audio.ogg").also { check(it.isFile && it.length() in 1..PressayRecordingLimits.MAX_AUDIO_BYTES) }
  }

  /** Account database; for use only by background threads. */
  fun remove(id: String) {
    seal(id, false)
    discardTransient(id)
    val owner = owner()
    accounts.await { removeStored(owner, id) }
  }

  /** [remove] for a recording the keyboard already finished: queued on [accounts] without waiting for it. */
  fun removeLater(id: String) {
    discardTransient(id)
    val owner = store.ownerId() ?: return
    accounts.run { runCatching { removeStored(owner, id) }.onFailure { PressayDevLog.w(TAG) { "recording not removed: ${it.javaClass.simpleName}" } } }
  }

  /** Call only on [accounts]. A pending abandon keeps a content-free stub so it can still be reported. */
  private fun removeStored(owner: String, id: String) {
    val dir = directory(owner, id)
    val manifest = PressayAccountDatabase.access(context, store.accountDirectory(owner)) { it.audio(id) }
    if (manifest?.optBoolean("abandonRequested") == true) {
      File(dir, "audio.ogg").delete()
      manifest.remove("recoveredText")
      manifest.remove("sha256")
      manifest.put("sampleCount", 0).put("state", "incomplete")
      write(owner, id, manifest)
    } else {
      PressayAccountDatabase.access(context, store.accountDirectory(owner)) { it.removeAudio(id) }
      dir.deleteRecursively()
    }
  }

  /** Account database; for use only by background threads. */
  fun applyRetention(owner: String) {
    if (retention(owner) == "none") {
      val ids = synchronized(lock) { captures.values.filter { it.owner == owner && !it.memoryOnly }.map { it.id } }
      ids.forEach { seal(it, false) }
    }
    if (store.ownerId() == owner) list()
  }
  fun invalidate() {
    val ids = synchronized(lock) { captures.keys.toList() }
    ids.forEach { runCatching { finish(it, false) } }
    synchronized(lock) { transient.clear() }
  }
  companion object {
    private const val TAG = "PressayRecordingStore"

    @Volatile private var instance: PressayRecordingStore? = null
    fun forContext(context: Context): PressayRecordingStore = instance ?: synchronized(this) { instance ?: PressayRecordingStore(context.applicationContext).also { instance = it } }
    fun digest(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    fun digest(file: File): String {
      val hash = MessageDigest.getInstance("SHA-256")
      file.inputStream().use { input ->
        val data = ByteArray(32768)
        while (true) {
          val n = input.read(data)
          if (n < 0) break
          hash.update(data, 0, n)
        }
      }
      return hash.digest().joinToString("") { "%02x".format(it) }
    }
  }
}
