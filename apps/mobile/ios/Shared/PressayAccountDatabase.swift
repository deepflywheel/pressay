import Foundation
import CryptoKit
import SQLite3
import os.log
#if canImport(UIKit)
  import UIKit
#endif

/// The account library is shared in the App Group directory: When the process is suspended, it still holds file locks, and the system will directly terminate the process (0xdead10cc).
/// During each access period, request a non-suspended period of time from the system; notify the access party to release the lock immediately when the system needs to reclaim it.
/// The host app and the keyboard extension follow the same path (the extension does not have the background tasks of UIApplication).
final class PressaySuspensionGuard {
  private let lock = NSLock()
  private var granted = false
  private var finished = false
  private var expiring = false
  private var handler: (() -> Void)?
  private let started = DispatchSemaphore(value: 0)
  private let done = DispatchSemaphore(value: 0)

  /// Within a few seconds after the system issues a recall notice, the process may be suspended at any time. During this period, new applications will still be considered "successful", but there will be no further recall notices.
  /// If not returned by the specified time, the process will be terminated (verified in actual use). Therefore, after receiving one recall notice, no new accesses to the entire process will be initiated during this period.
  /// Disables upon returning to the foreground. Automatically disables after 5 seconds beyond the system's forced termination, for reawakening in the background in the future.
  private static let processLock = NSLock()
  private static var refusedUntil: Date?
  private static let foreground: Void = {
    var names = [NSNotification.Name.NSExtensionHostWillEnterForeground, .NSExtensionHostDidBecomeActive]
    #if canImport(UIKit)
      names += [UIApplication.willEnterForegroundNotification, UIApplication.didBecomeActiveNotification]
    #endif
    for name in names {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in
        processLock.lock(); refusedUntil = nil; processLock.unlock()
      }
    }
  }()
  private static func refuse() {
    processLock.lock(); refusedUntil = Date().addingTimeInterval(6); processLock.unlock()
  }
  private static var refusing: Bool {
    processLock.lock(); defer { processLock.unlock() }
    guard let until = refusedUntil else { return false }
    let now = Date()
    // When the system clock is reset, the rejection period cannot be extended indefinitely.
    if now < until, until.timeIntervalSince(now) <= 6 { return true }
    refusedUntil = nil
    return false
  }

  /// Executed when the system retracts time; if already retracted, it is executed immediately. Called within the guard's lock, must return quickly.
  func onExpire(_ work: @escaping () -> Void) {
    lock.lock(); defer { lock.unlock() }
    handler = work
    if expiring { work() }
  }
  /// Remove the callback before the access ends; the callback after returning will not be called, and there are no ongoing callbacks.
  func clear() { lock.lock(); handler = nil; lock.unlock() }

  /// Two callbacks of the system (for giving time and taking back time) arrive concurrently on different queues, with no definite order.
  private func activity(_ expired: Bool) {
    lock.lock()
    if expired {
      expiring = true
      Self.refuse()
      handler?()
      lock.unlock()
      started.signal()
      return
    }
    if finished { lock.unlock(); return }
    granted = true
    lock.unlock()
    started.signal()
    // Hold this callback until the access ends: the return time will be the return time of the callback.
    done.wait()
  }

  /// Execute `work` on the calling thread. If the system does not provide time (the process is about to be suspended), the execution will not be performed and an error will be thrown.
  /// If you try to retrieve the file lock at this time, either you will be suspended with the lock still attached, or you will fail to return the time that has just expired. Both scenarios will result in termination by the system.
  static func run<T>(_ reason: String, _ work: (PressaySuspensionGuard) throws -> T) throws -> T {
    _ = foreground
    guard !refusing else {
      #if DEBUG
        os_log("PressayAccountDatabase access skipped before suspension", type: .error)
      #endif
      throw NSError(domain: "PressayAccountDatabase", code: 2)
    }
    let state = PressaySuspensionGuard()
    ProcessInfo.processInfo.performExpiringActivity(withReason: reason) { state.activity($0) }
    // The callback starts asynchronously on the system's concurrent queue; if the thread pool is full, it does not wait indefinitely but proceeds as usual.
    _ = state.started.wait(timeout: .now() + 1)
    defer {
      state.lock.lock(); state.finished = true; state.handler = nil; state.lock.unlock()
      state.done.signal()
    }
    state.lock.lock(); let refused = state.expiring; state.lock.unlock()
    if refused {
      #if DEBUG
        os_log("PressayAccountDatabase access skipped before suspension", type: .error)
      #endif
      throw NSError(domain: "PressayAccountDatabase", code: 2)
    }
    return try work(state)
  }
}

/// An operation has a connection. SQLite's write transactions also cover the first migration competition between the host app and extensions.
final class PressayAccountDatabase {
  typealias Object = [String: Any]
  private let directory: URL
  private var connection: OpaquePointer?
  private let cancelLock = NSLock()
  private var cancelled = false
  /// The system is about to suspend the process: Interrupt the currently executing statement, causing subsequent statements to fail. After the transaction is rolled back, the lock is released. This can be called from any thread.
  func cancel() {
    cancelLock.lock(); cancelled = true; cancelLock.unlock()
    sqlite3_interrupt(connection)
    #if DEBUG
      os_log("PressayAccountDatabase access interrupted before suspension", type: .error)
    #endif
  }
  private var isCancelled: Bool { cancelLock.lock(); defer { cancelLock.unlock() }; return cancelled }
  private let fs = FileManager.default
  private let logs = ["history.app.jsonl", "history.keyboard.jsonl", "history.jsonl"]
  private static func failure() -> NSError { NSError(domain: "PressayAccountDatabase", code: 1) }
  private static func lineHash(_ line: String) -> String { sha(line.utf8.last == 10 ? String(decoding: line.utf8.dropLast(), as: UTF8.self) : line) }
  private static func sha(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  private func object(_ text: String) -> Object? {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? Object
  }
  private func json(_ value: Object) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  private func path(_ id: String) -> String { "recordings/\(id)/audio.ogg" }
  private func encrypted(_ value: Object) -> Bool {
    guard value.count == 5, let marker = value["_encrypted"] as? NSNumber,
          CFGetTypeID(marker) == CFBooleanGetTypeID(), marker.boolValue,
          let version = value["_v"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
          value["_type"] as? String == "json", (value["_key"] as? String)?.utf16.count == 512,
          let data = value["_data"] as? String else { return false }
    return (24 ... 600000).contains(data.utf16.count)
  }
  private func validDate(_ value: Any?) -> Bool {
    guard let date = value as? String else { return false }
    let full = NSRange(location: 0, length: date.utf16.count)
    return PressayHistoryFormat.date?.firstMatch(in: date, range: full)?.range == full
  }
  private func nullableString(_ value: Any?) -> Bool {
    value is String || value is NSNull
  }
  private func validCount(_ value: Any?) -> Bool {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
    let n = number.doubleValue
    return n >= 0 && n <= 9_007_199_254_740_991 && n.rounded() == n
  }
  private func tombstone(_ row: Object) -> Bool {
    row["createdAt"] == nil && row["status"] == nil && validDate(row["deletedAt"]) && (row["id"] as? String)?.isEmpty == false
  }
  // Check the shared reader's required fields before both id conflict resolution and source cleanup.
  private func entry(_ row: Object) -> Bool {
    guard let status = row["status"] as? String, PressayHistoryFormat.statuses.contains(status) else { return false }
    return (row["id"] as? String)?.isEmpty == false && row["text"] is String && validDate(row["createdAt"]) &&
      nullableString(row["appName"]) && nullableString(row["detectedLanguage"]) &&
      validCount(row["durationMs"]) && validCount(row["wordCount"])
  }

  init(directory: URL) throws {
    self.directory = directory
    try fs.createDirectory(at: directory, withIntermediateDirectories: true)
    let url = directory.appendingPathComponent("account.sqlite")
    guard sqlite3_open_v2(url.path, &connection, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else {
      sqlite3_close(connection); connection = nil; throw Self.failure()
    }
    sqlite3_busy_timeout(connection, 5000)
    #if os(iOS)
      try fs.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
      PressayStore.excludeFromBackup(url)
    #endif
    try run("PRAGMA synchronous=FULL")
    try run("PRAGMA secure_delete=ON")
  }
  /// Verify and execute the migration. Separate from opening the connection, so that suspension protection can interrupt the connection before the first write transaction.
  private func migrate() throws {
    try transaction {
      try run("CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)")
      guard let resource = Bundle(for: PressayAccountDatabase.self).url(forResource: "account", withExtension: "sql") else { throw Self.failure() }
      let sql = try String(contentsOf: resource, encoding: .utf8)
      let versions = sql.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "-- migration ").dropFirst()
      let legacy = try run("PRAGMA table_info(schema_migrations)").contains { $0[1] == "version" }
      let ledger = try run(legacy ? "SELECT version,checksum FROM schema_migrations ORDER BY version" : "SELECT id,checksum FROM schema_migrations ORDER BY id")
      guard !versions.isEmpty, ledger.count <= versions.count, !legacy || ledger.count <= 1 else { throw Self.failure() }
      var previousId = ""
      for (index, version) in versions.enumerated() {
        let parts = version.split(separator: "\n", maxSplits: 1)
        guard parts.count == 2 else { throw Self.failure() }
        let id = String(parts[0])
        guard id.range(of: "^[0-9]{4}_[a-z][a-z0-9_]*$", options: .regularExpression) != nil,
              Int(id.prefix(4)) == index + 1 else { throw Self.failure() }
        let body = String(parts[1]).trimmingCharacters(in: .whitespacesAndNewlines)
        let hash = Self.sha(body)
        if index < ledger.count {
          guard ledger[index] == [legacy ? String(index + 1) : id, hash] else { throw Self.failure() }
          previousId = id
        } else {
          for statement in body.components(separatedBy: "\n-- statement\n") { try run(statement) }
          if index == 0 {
            try importLegacy()
            try run("INSERT INTO schema_migrations(version,checksum) VALUES(?,?)", ["1", hash])
          } else { try run("INSERT INTO schema_migrations(id,checksum) VALUES(?,?)", [id, hash]) }
        }
      }
      // Only the migration performed this time is recorded; times not recorded in the old v1 remain NULL.
      try run("UPDATE schema_migrations SET applied_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id>?", [previousId])
    }
  }
  deinit { sqlite3_close(connection) }
  @discardableResult private func run(_ sql: String, _ args: [String?] = []) throws -> [[String?]] {
    // Rollback must be allowed: it is the step that releases the lock.
    guard sql == "ROLLBACK" || !isCancelled else { throw Self.failure() }
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(connection, sql, -1, &statement, nil) == SQLITE_OK else { throw Self.failure() }
    defer { sqlite3_finalize(statement) }
    for (i, arg) in args.enumerated() {
      let n = Int32(i + 1)
      let result = arg.map { sqlite3_bind_text(statement, n, $0, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self)) } ?? sqlite3_bind_null(statement, n)
      guard result == SQLITE_OK else { throw Self.failure() }
    }
    var rows: [[String?]] = []
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_DONE: return rows
      case SQLITE_ROW:
        rows.append((0 ..< sqlite3_column_count(statement)).map { sqlite3_column_text(statement, $0).map { String(cString: $0) } })
      default: throw Self.failure()
      }
    }
  }
  private func transaction<T>(_ work: () throws -> T) throws -> T {
    try run("BEGIN IMMEDIATE")
    do { let result = try work(); try run("COMMIT"); return result }
    catch { _ = try? run("ROLLBACK"); throw error }
  }
  static func access<T>(_ directory: URL?, _ work: (PressayAccountDatabase) throws -> T) throws -> T {
    guard let directory else { throw failure() }
    return try PressaySuspensionGuard.run("ai.pressay.account-database") { suspension in
      let db = try PressayAccountDatabase(directory: directory)
      suspension.onExpire { db.cancel() }
      defer { suspension.clear() }
      try db.migrate()
      try db.transaction { try db.cleanSources() }
      let result = try db.transaction { try work(db) }
      try db.transaction { try db.cleanSources() }
      return result
    }
  }
  /// Has the account library been migrated to the current version. Read-only check: if the library file does not exist, no creation, no transaction writing, no migration, and no cleanup of the old source.
  /// The keyboard only performs optional expiration compression after the migration of the host app and the import of old logs; if it cannot be read, it is considered not migrated.
  /// No busy_timeout: The host app is holding a write lock (mostly during migration) and is immediately deemed not migrated. No compression is performed in this round.
  static func isCurrent(_ directory: URL?) -> Bool {
    guard let directory,
          let resource = Bundle(for: PressayAccountDatabase.self).url(forResource: "account", withExtension: "sql"),
          let sql = try? String(contentsOf: resource, encoding: .utf8) else { return false }
    let versions = sql.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "-- migration ").count - 1
    let url = directory.appendingPathComponent("account.sqlite")
    guard versions > 0, FileManager.default.fileExists(atPath: url.path) else { return false }
    // The read-only query will also briefly hold a shared lock, which is included in the suspension protection.
    return (try? PressaySuspensionGuard.run("ai.pressay.account-database") { suspension -> Bool in
      var connection: OpaquePointer?
      defer { sqlite3_close(connection) }
      guard sqlite3_open_v2(url.path, &connection, SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else { return false }
      let opened = connection
      suspension.onExpire { sqlite3_interrupt(opened) }
      defer { suspension.clear() }
      var statement: OpaquePointer?
      defer { sqlite3_finalize(statement) }
      guard sqlite3_prepare_v2(connection, "SELECT count(*) FROM schema_migrations", -1, &statement, nil) == SQLITE_OK,
            sqlite3_step(statement) == SQLITE_ROW else { return false }
      return sqlite3_column_int64(statement, 0) == Int64(versions)
    }) ?? false
  }
  static func appendKeyboardHistory(_ directory: URL?, expectedAuth: PressayStore.AuthSnapshot, entry: Object,
                                    readAuth: () -> PressayStore.AuthSnapshot? = PressayStore.authSnapshot) throws -> Bool {
    guard let directory, readAuth() == expectedAuth else { return false }
    return try access(directory) { db in
      guard keyboardRetention(in: directory) != .off, readAuth() == expectedAuth else { return false }
      try db.write(entry, policy: "append")
      return true
    }
  }

  static func compactKeyboardHistory(_ directory: URL?, expectedAuth: PressayStore.AuthSnapshot,
                                     readAuth: () -> PressayStore.AuthSnapshot? = PressayStore.authSnapshot) throws {
    guard let directory, readAuth() == expectedAuth, isCurrent(directory) else { return }
    try access(directory) { db in
      // Obtain the write lock on the database, then read the account preferences, and verify the session before deletion. Preferences acquired during queueing cannot be deleted.
      guard let retention = keyboardRetention(in: directory),
            readAuth() == expectedAuth else { return }
      try db.applyRetention(retention)
    }
  }

  private static func keyboardRetention(in directory: URL) -> PressayStore.HistoryRetention? {
    let account = PressayStore.readObject(directory.appendingPathComponent(PressayStore.FileName.account))
    let preferences = account?["preferences"] as? Object
    return PressayStore.HistoryRetention.parseOrNil(preferences?["historyRetention"])
  }

  func write(_ row: Object, policy: String, source: String? = nil, digest: String? = nil) throws {
    guard let id = row["id"] as? String else { throw Self.failure() }
    if tombstone(row) { try run("INSERT OR IGNORE INTO history_deletions VALUES(?)", [id]); return }
    guard entry(row) else { throw Self.failure() }
    var recording = (row["recordingId"] as? String).flatMap { UUID(uuidString: $0) == nil ? nil : $0 }
    if recording == nil && UUID(uuidString: id) != nil {
      let found = try run("SELECT 1 FROM history WHERE audio_local_path=? LIMIT 1", [path(id)])
      if !found.isEmpty || fs.fileExists(atPath: directory.appendingPathComponent("recordings/\(id)").path) { recording = id }
    }
    try run("INSERT INTO write_history VALUES(?,?,?,?,?)", [try json(row), recording.map(path), policy, source, digest])
  }
  func putAudio(_ value: Object) throws {
    guard let id = value["id"] as? String, UUID(uuidString: id) != nil else { throw Self.failure() }
    try run("INSERT INTO write_audio VALUES(?,?)", [try json(value), path(id)])
  }
  func audio(_ id: String) throws -> Object? {
    let rows = try run("SELECT audio_metadata FROM history WHERE audio_local_path=? AND audio_metadata IS NOT NULL LIMIT 1", [path(id)])
    return rows.first?.first.flatMap { $0 }.flatMap(object)
  }
  func audioIds() throws -> [String] {
    try run("SELECT DISTINCT audio_local_path FROM history WHERE audio_metadata IS NOT NULL")
      .compactMap { $0.first.flatMap { $0 }?.components(separatedBy: "/").dropFirst().first }
  }
  func modified(_ id: String) throws -> Date? {
    let rows = try run("SELECT modified_ms FROM audio_modifications WHERE path=?", [path(id)])
    return rows.first?.first.flatMap { $0 }.flatMap(Double.init).map { Date(timeIntervalSince1970: $0 / 1000) }
  }
  func removeAudio(_ id: String) throws { try run("INSERT INTO remove_audio VALUES(?)", [path(id)]) }
  func applyRetention(_ retention: PressayStore.HistoryRetention) throws {
    if retention == .off {
      try prune(nil)
      try run("INSERT OR IGNORE INTO legacy_cleanup(path) VALUES('purge-history')")
    }
    else if let days = retention.expiryDays {
      try prune(ISO8601DateFormatter().string(from: Date().addingTimeInterval(-Double(days) * 86400)))
    }
  }
  private func prune(_ cutoff: String?) throws {
    try run("INSERT OR IGNORE INTO history_deletions SELECT id FROM history WHERE status IS NOT NULL AND (? IS NULL OR julianday(createdAt)<julianday(?))", [cutoff, cutoff])
  }
  func history() throws -> String {
    var pending: [String: [String: Any]] = [:]
    return try run("SELECT entry,pending_source,pending_digest FROM history_entries").map { result in
      guard let raw = result[0] else { throw Self.failure() }
      guard let source = result[1], let hash = result[2] else { return raw }
      if pending[source] == nil {
        var contexts: [String: Any] = [:]
        do {
          for data in try lines(source) { if let line = String(data: data, encoding: .utf8) { contexts[Self.lineHash(line)] = object(line)?["context"] } }
        } catch {
          #if DEBUG
            os_log("PressayAccountDatabase pending source unreadable: %{public}@", source)
          #endif
        }
        pending[source] = contexts
      }
      // When the original text is deleted, truncated, or contains corrupted bytes, the entry becomes an entry without any context. In this case, the entire line cannot be read properly due to the missing original text.
      guard var value = object(raw), let context = pending[source]?[hash] else {
        #if DEBUG
          os_log("PressayAccountDatabase pending context missing: %{public}@", source)
        #endif
        return raw
      }
      value["context"] = context
      return try json(value)
    }.joined(separator: "\n")
  }

  private func lines(_ name: String) throws -> [Data] {
    let bytes = try Data(contentsOf: directory.appendingPathComponent(name))
    var lines: [Data] = []
    var start = bytes.startIndex
    for lf in bytes.indices where bytes[lf] == 10 {
      lines.append(bytes[start ... lf])
      start = lf + 1
    }
    if start < bytes.endIndex { lines.append(bytes[start...]) }
    return lines
  }
  private func importLine(_ row: Object, _ source: String, _ hash: String, policy: String = "import") throws {
    try run("INSERT OR IGNORE INTO legacy_lines VALUES(?,?)", [source, hash])
    if let context = row["context"] as? Object, !encrypted(context) {
      var entry = row
      entry.removeValue(forKey: "context")
      try write(entry, policy: policy, source: source, digest: hash)
    } else { try write(row, policy: policy) }
  }
  private func importLegacy() throws {
    let root = directory.appendingPathComponent("recordings")
    let names = Set(try fs.contentsOfDirectory(atPath: directory.path))
    if names.contains("recordings") {
      for id in try fs.contentsOfDirectory(atPath: root.path) where UUID(uuidString: id) != nil {
        let name = "recordings/\(id)/recording.json"
        let file = directory.appendingPathComponent(name)
        if fs.fileExists(atPath: root.appendingPathComponent(id).appendingPathComponent("audio.ogg").path) {
          try run("INSERT OR IGNORE INTO history(id,audio_local_path) VALUES(?,?)", [id, path(id)])
        }
        guard try fs.contentsOfDirectory(atPath: root.appendingPathComponent(id).path).contains("recording.json") else { continue }
        guard let raw = String(data: try Data(contentsOf: file), encoding: .utf8), let metadata = object(raw), metadata["id"] as? String == id else { continue }
        try putAudio(metadata)
        let modified = try file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        if let modified { try run("UPDATE audio_modifications SET modified_ms=? WHERE path=?", [String(Int64(modified.timeIntervalSince1970 * 1000)), path(id)]) }
        try run("INSERT INTO legacy_cleanup VALUES(?,?)", [name, Self.sha(raw)])
      }
    }
    for name in logs where names.contains(name) {
      for bytes in try lines(name) {
        guard let raw = String(data: bytes, encoding: .utf8), let row = object(raw), entry(row) || tombstone(row) else { continue }
        try importLine(row, name, Self.lineHash(raw))
      }
      try run("INSERT INTO legacy_cleanup(path) VALUES(?)", [name])
    }
  }
  private func signature(_ row: Object) -> [String] {
    ["id", "createdAt", "text"].map { row[$0] as? String ?? "" }
  }

  // An older importer may have stored a coerced value. Check every source before discarding any
  // receipts. Replay in the original import order so the normal trigger resolves later candidates.
  private func repairLegacyWinners(_ pendingLogs: [String]) throws -> Bool {
    var damaged = Set<[String]>()
    var readable = Set<[String]>()
    for name in pendingLogs {
      let imported = Set(try run("SELECT digest FROM legacy_lines WHERE source=?", [name]).compactMap { $0[0] })
      for bytes in try lines(name) {
        guard let line = String(data: bytes, encoding: .utf8), let row = object(line) else { continue }
        if entry(row) { readable.insert(signature(row)) }
        else if !tombstone(row), imported.contains(Self.lineHash(line)) { damaged.insert(signature(row)) }
      }
    }
    var ids = Set<String>()
    for id in Set(damaged.map { $0[0] }) {
      guard let text = try run("SELECT entry FROM history_entries WHERE id=?", [id]).first?[0],
            let saved = object(text), damaged.contains(signature(saved)),
            !entry(saved) || !readable.contains(signature(saved)) else { continue }
      ids.insert(id)
    }
    if ids.isEmpty { return false }
    var repaired = Set<String>()
    for name in pendingLogs {
      for bytes in try lines(name) {
        guard let line = String(data: bytes, encoding: .utf8), let row = object(line),
              let id = row["id"] as? String, ids.contains(id), entry(row) || tombstone(row) else { continue }
        try importLine(row, name, Self.lineHash(line), policy: repaired.insert(id).inserted ? "repair" : "import")
      }
    }
    return !repaired.isEmpty
  }

  private func cleanSources() throws {
    let receipts = try run("SELECT path,manifest_digest FROM legacy_cleanup")
    let pendingLogs = logs.filter { name in
      receipts.contains { $0[0] == name } && fs.fileExists(atPath: directory.appendingPathComponent(name).path)
    }
    if !receipts.contains(where: { $0[0] == "purge-history" }), try repairLegacyWinners(pendingLogs) { return }
    for receipt in receipts {
      guard let name = receipt[0] else { throw Self.failure() }
      if name == "purge-history" {
        for log in logs {
          let file = directory.appendingPathComponent(log)
          if fs.fileExists(atPath: file.path) { try fs.removeItem(at: file) }
        }
        try run("DELETE FROM legacy_cleanup WHERE path=?", [name])
        continue
      }
      let parts = name.components(separatedBy: "/")
      guard logs.contains(name) || (parts.count == 3 && parts[0] == "recordings" && UUID(uuidString: parts[1]) != nil && parts[2] == "recording.json") else { throw Self.failure() }
      let file = directory.appendingPathComponent(name)
      if fs.fileExists(atPath: file.path) && logs.contains(name) {
        let source = try lines(name)
        var keep: [Data] = []
        var pending = false
        let key = PressayStore.readObject(directory.appendingPathComponent("account.json"))?["encryptionPublicKey"] as? String
        let imported = Set(try run("SELECT digest FROM legacy_lines WHERE source=?", [name]).compactMap { $0[0] })
        for bytes in source {
          guard let line = String(data: bytes, encoding: .utf8), let row = object(line), entry(row) || tombstone(row) else { keep.append(bytes); continue }
          let hash = Self.lineHash(line)
          if !imported.contains(hash) {
            try importLine(row, name, hash)
            keep.append(bytes); pending = true; continue
          }
          // A pre-upgrade digest can point at an unreadable winner. Repair it without replacing
          // a valid winner, then keep the original until a later transaction verifies the result.
          guard let id = row["id"] as? String,
                let proof = try run(PressayHistoryFormat.verifyImport, [id, line]).first else { throw Self.failure() }
          if proof[0] == "1" { continue }
          guard !tombstone(row), let saved = proof[1], let stored = object(saved), entry(stored),
                proof[4] != "older" else {
            try importLine(row, name, hash, policy: proof[4] == "older" ? "import" : "repair")
            keep.append(bytes); pending = true; continue
          }
          if proof[4] == "newer" { continue }
          if proof[2] != name || proof[3] != hash {
            let plain = (row["context"] as? Object).map { !encrypted($0) } ?? false
            let sealed = (stored["context"] as? Object).map(encrypted) ?? false
            if proof[4] != "match" || (plain && !sealed) { keep.append(bytes) }
            continue
          }
          if let key, let context = row["context"] as? Object,
             let sealed = PressaySealContext(try JSONSerialization.data(withJSONObject: context), key) {
            try run("UPDATE history SET audio_context=? WHERE id=? AND status IS NOT NULL", [sealed, id])
            try run("UPDATE history_details SET pending_source=NULL,pending_digest=NULL WHERE id=?", [id])
          }
          keep.append(bytes); pending = true
        }
        if keep.isEmpty { try fs.removeItem(at: file) }
        else if keep != source {
          guard PressayStore.writeAtomic(Data(keep.joined()), to: file, protect: true) else { throw Self.failure() }
        }
        if pending { continue }
      } else if fs.fileExists(atPath: file.path) {
        guard let raw = String(data: try Data(contentsOf: file), encoding: .utf8), Self.sha(raw) == receipt[1] else { continue }
        try fs.removeItem(at: file)
      }
      try run("DELETE FROM legacy_cleanup WHERE path=?", [name])
    }
  }
}
