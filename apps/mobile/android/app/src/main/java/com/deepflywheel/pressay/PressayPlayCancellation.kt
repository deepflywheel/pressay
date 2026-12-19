package com.deepflywheel.pressay

import java.io.File
import java.util.UUID
import org.json.JSONObject

/** Only an order known not to have reached Play, or explicitly declined by Play, is recoverable. */
internal class PressayPlayCancellation(private val store: PressayStore) {
  private fun file(token: String): File {
    val auth = store.authSnapshot()
    val owner = requireNotNull(auth.ownerId)
    require(owner != "." && owner != ".." && auth.accessToken == token)
    return File(store.accountDirectory(owner), "play-cancellation.json")
  }

  private fun pending(file: File): String? {
    if (!file.exists()) return null
    return checkNotNull(store.readObject(file)).getString("orderId").also {
      require(UUID.fromString(it).toString() == it)
    }
  }

  fun read(token: String): String? = synchronized(PressayStore.AUTH_LOCK) {
    pending(file(token))
  }

  fun remember(token: String, id: String) = synchronized(PressayStore.AUTH_LOCK) {
    require(UUID.fromString(id).toString() == id)
    val file = file(token)
    val previous = pending(file)
    check(previous == null || previous == id)
    check(store.writeAtomic(file, JSONObject().put("orderId", id).toString()))
  }

  fun clear(token: String, id: String): Boolean = synchronized(PressayStore.AUTH_LOCK) {
    val file = file(token)
    pending(file) == id && file.delete()
  }
}
