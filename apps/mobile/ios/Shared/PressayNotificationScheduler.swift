import Foundation

/// Native Keyboard Scheduling Kernel: The platform adapter is responsible for managing individual timers and the projection of the current item, with time units in milliseconds.
final class PressayNotificationScheduler<Content> {
  final class Entry {
    let id: Int
    let key: String
    let fifo: Bool
    let priority: Int
    var content: Content
    var remainingMs: Double?
    init(id: Int, key: String, fifo: Bool, priority: Int, durationMs: Double?, content: Content) {
      self.id = id; self.key = key; self.fifo = fifo; self.priority = priority
      self.remainingMs = durationMs; self.content = content
    }
  }
  private var entries: [Entry] = []
  private var serial = 0
  private var visible = true
  private var lastTime: Double?
  static var now: Double { ProcessInfo.processInfo.systemUptime * 1000 }

  var current: Entry? {
    if let receipt = entries.first(where: { $0.fifo }) { return receipt }
    return entries.min { a, b in a.priority == b.priority ? a.id > b.id : a.priority < b.priority }
  }

  func entry(key: String) -> Entry? { entries.first { $0.key == key } }

  func advance(_ now: Double) {
    if visible, let lastTime, let entry = current, let remaining = entry.remainingMs {
      entry.remainingMs = max(0, remaining - max(0, now - lastTime))
      if entry.remainingMs == 0 { entries.removeAll { $0.id == entry.id } }
    }
    lastTime = now
  }

  @discardableResult
  func post(key: String, fifo: Bool, priority: Int, durationMs: Double?, content: Content, now: Double) -> Int {
    advance(now)
    if !fifo { entries.removeAll { $0.key == key } }
    serial += 1
    entries.append(Entry(id: serial, key: key, fifo: fifo, priority: priority, durationMs: durationMs, content: content))
    return serial
  }

  @discardableResult
  func update(key: String, content: Content, now: Double) -> Bool {
    advance(now)
    guard let entry = entries.first(where: { $0.key == key }) else { return false }
    entry.content = content
    return true
  }

  func remove(key: String, now: Double) { removeWhere({ $0.key == key }, now: now) }
  func remove(id: Int, now: Double) { removeWhere({ $0.id == id }, now: now) }
  func removeWhere(_ predicate: (Entry) -> Bool, now: Double) {
    advance(now)
    entries.removeAll(where: predicate)
  }
  func setVisible(_ visible: Bool, now: Double) { advance(now); self.visible = visible }
  func clear(now: Double) { entries.removeAll(); lastTime = now }
}
