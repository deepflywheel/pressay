package com.deepflywheel.pressay

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.File
import java.io.FileOutputStream
import org.json.JSONObject

/** Single-slot typed mailbox; only the latest acknowledgment is retained, and monotonic merging according to the same cycle does not lose semantics. */
internal class PressayQuotaNoticeAckFiles(private val file: File) {
  fun write(command: JSONObject): Boolean {
    val directory = file.parentFile ?: return false
    if (!directory.mkdirs() && !directory.isDirectory) return false
    val temporary = File(directory, PressayStore.temporaryFileName(file.name))
    temporary.delete()
    return try {
      FileOutputStream(temporary).use { stream ->
        stream.write(command.toString().toByteArray(Charsets.UTF_8))
        stream.fd.sync()
      }
      if (!temporary.renameTo(file)) {
        file.delete()
        if (!temporary.renameTo(file)) return false
      }
      true
    } catch (_: Throwable) {
      temporary.delete()
      false
    }
  }

  fun read(): JSONObject? = if (!file.isFile) {
    null
  } else {
    try {
      JSONObject(file.readText())
    } catch (_: Throwable) {
      null
    }
  }

  fun remove(commandId: String) {
    if (read()?.optString("commandId") == commandId) file.delete()
  }

  fun removeAll() {
    file.delete()
  }
}

/** IME is only written when "knowing" is indicated within the same visible host level; the host app deletes after device.json is written. */
object PressayQuotaNoticeAckBroker {
  /** Command id only accepts character sets that can form valid file names. */
  private val VALID_COMMAND_ID = Regex("^[A-Za-z0-9-]{1,64}$")
  private val main by lazy { Handler(Looper.getMainLooper()) }

  @Volatile private var emitter: ((JSONObject) -> Boolean)? = null

  @Volatile private var inFlightId: String? = null

  fun enqueue(context: Context, command: JSONObject): Boolean {
    if (!isValid(command) || command.optString("ownerId") != PressayStore.forContext(context).ownerId()) return false
    if (!files(context).write(command)) return false
    main.post { emitPending(context) }
    return true
  }

  fun complete(context: Context, commandId: String) {
    val command = files(context).read() ?: return
    if (command.optString("commandId") != commandId ||
      command.optString("ownerId") != PressayStore.forContext(context).ownerId()
    ) {
      return
    }
    files(context).remove(commandId)
    if (inFlightId == commandId) inFlightId = null
  }

  fun attach(context: Context, nextEmitter: (JSONObject) -> Boolean) {
    emitter = nextEmitter
    main.post { emitPending(context) }
  }

  fun requestEmit(context: Context) {
    main.post { emitPending(context) }
  }

  fun detach(nextEmitter: ((JSONObject) -> Boolean)? = null) {
    if (nextEmitter == null || emitter === nextEmitter) emitter = null
    inFlightId = null
  }

  fun clearAll(context: Context) {
    files(context).removeAll()
    inFlightId = null
  }

  private fun emitPending(context: Context) {
    val send = emitter ?: return
    val command = files(context).read() ?: return
    val id = command.optString("commandId")
    if (!isValid(command) ||
      command.optString("ownerId") != PressayStore.forContext(context).ownerId() ||
      inFlightId == id
    ) {
      return
    }
    if (send(command)) inFlightId = id
  }

  private fun files(context: Context) = PressayQuotaNoticeAckFiles(PressayStore.forContext(context).quotaNoticeAckFile)

  internal fun isValid(command: JSONObject): Boolean = command.optString("action") == "ack-quota-notice" &&
    VALID_COMMAND_ID.matches(command.optString("commandId")) &&
    command.optString("ownerId").isNotBlank() &&
    command.optString("periodEndsAt").isNotBlank() &&
    command.optString("level") in setOf("low", "exhausted") &&
    command.optLong("hostSessionGeneration", -1) >= 0 &&
    command.optString("shownAt").isNotBlank()
}
