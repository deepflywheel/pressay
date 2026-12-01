package com.deepflywheel.pressay.ime

import android.content.Context
import java.io.File
import org.json.JSONObject

/** Snapshot of the C++ Session Core (ime/cpp/PressayRime.h `Snapshot::toJson`), fields with the same name as JS `ImeSnapshot`. */
data class ImeSnapshot(
  val ready: Boolean,
  val input: String,
  val preedit: String,
  val candidates: List<Candidate>,
  val pageNo: Int,
  val isLastPage: Boolean,
  val highlighted: Int,
  val commit: String
) {
  data class Candidate(val text: String, val comment: String)

  val composing: Boolean get() = input.isNotEmpty()

  companion object {
    val NOT_READY = ImeSnapshot(false, "", "", emptyList(), 0, true, 0, "")

    fun parse(json: String): ImeSnapshot = runCatching {
      val root = JSONObject(json)
      val list = root.getJSONArray("candidates")
      ImeSnapshot(
        ready = root.getBoolean("ready"),
        input = root.getString("input"),
        preedit = root.getString("preedit"),
        candidates = List(list.length()) { index ->
          val item = list.getJSONObject(index)
          Candidate(item.getString("text"), item.getString("comment"))
        },
        pageNo = root.getInt("pageNo"),
        isLastPage = root.getBoolean("isLastPage"),
        highlighted = root.getInt("highlighted"),
        commit = root.getString("commit")
      )
    }.getOrDefault(NOT_READY)
  }
}

/**
 * Librime session core Android shell.
 *
 * Only type conversion: Each method is forwarded to `ime/cpp/PressayRime.cpp`, returning its JSON snapshot.
 * Buffering, word selection, and upper screen judgment are all handled within the C++ core, and no additional judgment should be added here.
 */
class PressayRime private constructor(private var handle: Long) : AutoCloseable {
  fun snapshot(): String = wire { nativeSnapshot(it) }
  fun type(letter: Char): String = wire { nativeType(it, letter) }
  fun backspace(): String = wire { nativeBackspace(it) }
  fun confirm(): String = wire { nativeConfirm(it) }
  fun select(index: Int): String = wire { nativeSelect(it, index) }
  fun commitRaw(): String = wire { nativeCommitRaw(it) }
  fun changePage(backward: Boolean): String = wire { nativeChangePage(it, backward) }
  fun clear(): String = wire { nativeClear(it) }

  override fun close() {
    if (handle != 0L) nativeClose(handle)
    handle = 0L
  }

  private inline fun wire(call: (Long) -> ByteArray?): String {
    if (handle == 0L) return "{}"
    return call(handle)?.toString(Charsets.UTF_8) ?: "{}"
  }

  companion object {
    init {
      System.loadLibrary("pressayime")
    }

    private const val ASSET_ROOT = "rime/build"

    /**
     * Process-level initialization, repeated calls only take effect once.
     *
     * Librime only recognizes file paths; resources within the APK cannot be read: Copy the compiled products that come with the package to the application cache directory according to the installed version.
     * Redistribute; copy again when the cache is cleared by the system. The writable directory is also in the cache—the current solution does not support this.
     * User word frequency, the engine does not generate data that needs to be retained.
     */
    @Synchronized
    fun initialize(context: Context): Boolean {
      val app = context.applicationContext
      val installed = app.packageManager.getPackageInfo(app.packageName, 0).lastUpdateTime
      val root = File(app.cacheDir, "rime")
      val shared = File(root, installed.toString())
      val build = File(shared, "build")
      val marker = File(shared, ".complete")
      if (!marker.exists()) {
        root.listFiles()?.forEach { if (it.name != installed.toString()) it.deleteRecursively() }
        shared.deleteRecursively()
        build.mkdirs()
        val names = app.assets.list(ASSET_ROOT).orEmpty()
        if (names.isEmpty()) return false
        for (name in names) {
          app.assets.open("$ASSET_ROOT/$name").use { input -> File(build, name).outputStream().use { input.copyTo(it) } }
        }
        marker.createNewFile()
      }
      val user = File(root, "user").apply { mkdirs() }
      return nativeInitialize(shared.absolutePath, user.absolutePath)
    }

    /** Establish a schema session; returns null if Librime is not ready or the schema is missing. The caller degrades to an unready state. */
    fun open(context: Context, schemaId: String): PressayRime? {
      if (!initialize(context)) return null
      val session = PressayRime(nativeOpen(schemaId))
      if (!ImeSnapshot.parse(session.snapshot()).ready) {
        session.close()
        return null
      }
      return session
    }

    @JvmStatic private external fun nativeInitialize(shared: String, user: String): Boolean

    @JvmStatic private external fun nativeOpen(schemaId: String): Long

    @JvmStatic private external fun nativeClose(handle: Long)

    @JvmStatic private external fun nativeSnapshot(handle: Long): ByteArray?

    @JvmStatic private external fun nativeType(handle: Long, letter: Char): ByteArray?

    @JvmStatic private external fun nativeBackspace(handle: Long): ByteArray?

    @JvmStatic private external fun nativeConfirm(handle: Long): ByteArray?

    @JvmStatic private external fun nativeSelect(handle: Long, index: Int): ByteArray?

    @JvmStatic private external fun nativeCommitRaw(handle: Long): ByteArray?

    @JvmStatic private external fun nativeChangePage(handle: Long, backward: Boolean): ByteArray?

    @JvmStatic private external fun nativeClear(handle: Long): ByteArray?
  }
}
