package com.deepflywheel.pressay

/** Native keyboard scheduling kernel; millisecond monotonic clock and unique timer provided by the platform adapter. */
internal class PressayNotificationScheduler<Content> {
  data class Entry<Content>(
    val id: Int,
    val key: String,
    val fifo: Boolean,
    val priority: Int,
    var remainingMs: Long?,
    var content: Content
  )
  private val entries = mutableListOf<Entry<Content>>()
  private var serial = 0
  private var visible = true
  private var lastTime: Long? = null
  val current: Entry<Content>?
    get() = entries.firstOrNull { it.fifo }
      ?: entries.minWithOrNull(compareBy<Entry<Content>> { it.priority }.thenByDescending { it.id })

  fun entry(key: String): Entry<Content>? = entries.firstOrNull { it.key == key }

  fun advance(now: Long) {
    val entry = current
    val elapsed = lastTime?.let { (now - it).coerceAtLeast(0) } ?: 0
    if (visible && entry?.remainingMs != null) {
      entry.remainingMs = (entry.remainingMs!! - elapsed).coerceAtLeast(0)
      if (entry.remainingMs == 0L) entries.removeAll { it.id == entry.id }
    }
    lastTime = now
  }
  fun post(key: String, fifo: Boolean, priority: Int, durationMs: Long?, content: Content, now: Long): Int {
    advance(now)
    if (!fifo) entries.removeAll { it.key == key }
    val id = ++serial
    entries.add(Entry(id, key, fifo, priority, durationMs, content))
    return id
  }
  fun update(key: String, content: Content, now: Long): Boolean {
    advance(now)
    val entry = entries.firstOrNull { it.key == key } ?: return false
    entry.content = content
    return true
  }
  fun remove(key: String, now: Long) = removeWhere({ it.key == key }, now)
  fun remove(id: Int, now: Long) = removeWhere({ it.id == id }, now)
  fun removeWhere(predicate: (Entry<Content>) -> Boolean, now: Long) {
    advance(now)
    entries.removeAll(predicate)
  }
  fun setVisible(visible: Boolean, now: Long) {
    advance(now)
    this.visible = visible
  }
  fun clear(now: Long) {
    entries.clear()
    lastTime = now
  }
}
