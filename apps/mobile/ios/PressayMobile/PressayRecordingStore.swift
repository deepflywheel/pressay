import Foundation
import CryptoKit

/// Main App is the sole iOS audio writer. Keyboard extensions receive no file capability.
final class PressayRecordingStore {
  static let shared = PressayRecordingStore()
  private let queue = DispatchQueue(label: "ai.pressay.recordings")
  private let lock = NSLock()
  private let sweeper = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
  private init() {
    sweeper.schedule(deadline: .now(), repeating: 60)
    sweeper.setEventHandler { [weak self] in self?.queue.async { [weak self] in self?.prune() } }
    sweeper.resume()
  }
  private var captures: [String: Capture] = [:]
  private struct TransientRecording {
    let auth: String
    let audio: Data
    var manifest: [String: Any]
  }
  private var transient: [String: TransientRecording] = [:]
  private var pendingBytes = 0
  private final class Capture {
    let owner: String; let auth: String; let id: String
    let memoryOnly: Bool
    var manifest: [String: Any]; var encoder: UnsafeMutableRawPointer?
    var samples = 0
    private let failureLock = NSLock()
    private var writeFailed = false
    var failed: Bool {
      get { failureLock.lock(); defer { failureLock.unlock() }; return writeFailed }
      set { failureLock.lock(); writeFailed = newValue; failureLock.unlock() }
    }
    init(owner: String, auth: String, id: String, manifest: [String: Any], encoder: UnsafeMutableRawPointer, memoryOnly: Bool = false) {
      self.owner = owner; self.auth = auth; self.id = id; self.manifest = manifest; self.encoder = encoder; self.memoryOnly = memoryOnly
    }
  }
  private func auth() -> String? {
    guard let value = PressayStore.auth(), let owner = value["userId"] as? String,
          let token = (value["session"] as? [String: Any])?["accessToken"] as? String else { return nil }
    return owner + "\n" + token
  }
  private func owner() throws -> String {
    guard let owner = PressayStore.ownerId() else { throw unavailable() }; return owner
  }
  private func unavailable() -> NSError { NSError(domain: "PressayRecording", code: 1) }
  private func root(_ owner: String) throws -> URL {
    guard let directory = PressayStore.accountDirectory(ownerId: owner) else { throw unavailable() }
    return directory.appendingPathComponent("recordings", isDirectory: true)
  }
  private func directory(_ owner: String, _ id: String) throws -> URL {
    guard UUID(uuidString: id) != nil, !id.contains("/") else { throw unavailable() }
    return try root(owner).appendingPathComponent(id, isDirectory: true)
  }
  private func retention(_ owner: String) -> String? {
    (PressayStore.readObject(PressayStore.accountURL(ownerId: owner))?["preferences"] as? [String: Any])?["historyRetention"] as? String
  }
  private func expired(_ owner: String, _ manifest: [String: Any]?, _ dir: URL) -> Bool {
    if retention(owner) == "none" { return true }
    let days: Double
    switch retention(owner) { case "1d": days = 1; case "7d": days = 7; case "30d": days = 30; default: return false }
    let fallback = [dir, dir.appendingPathComponent("audio.ogg"), dir.appendingPathComponent("recording.json")]
      .compactMap { try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate }.max()
    guard let date = (manifest?["createdAt"] as? String).flatMap(Self.date) ?? fallback else { return false }
    return date.addingTimeInterval(days * 86400) <= Date()
  }
  private static func date(_ text: String) -> Date? {
    let format = ISO8601DateFormatter(); format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.date(from: text) ?? ISO8601DateFormatter().date(from: text)
  }
  private func write(_ owner: String, _ id: String, _ manifest: [String: Any]) throws {
    guard manifest["id"] as? String == id else { throw unavailable() }
    try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: owner)) { try $0.putAudio(manifest) }
  }
  private func load(_ owner: String, _ id: String) throws -> [String: Any] {
    guard let value = try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: owner), { try $0.audio(id) }),
          value["id"] as? String == id, (!expired(owner, value, try directory(owner, id)) || value["abandonRequested"] as? Bool == true) else { throw unavailable() }
    return value
  }
  func begin(_ id: String, mode: String, expectedToken: String, allowTransient: Bool = false) throws -> Bool {
    try queue.sync {
      guard let snapshot = PressayStore.auth(), let owner = snapshot["userId"] as? String,
            let token = (snapshot["session"] as? [String: Any])?["accessToken"] as? String else { throw unavailable() }
      guard token == expectedToken else { throw unavailable() }
      let binding = owner + "\n" + token
      guard let retention = retention(owner) else { return false }
      guard mode == "dictation" || mode == "command" || mode == "translation", binding == auth(), UUID(uuidString: id) != nil else { throw unavailable() }
      let manifest: [String: Any] = ["version": 1, "id": id, "createdAt": ISO8601DateFormatter().string(from: Date()), "mode": mode == "translation" ? "dictation" : mode, "inputMode": mode, "state": "capturing", "sampleCount": 0]
      if PressayPractice.current(PressayAppGroup.defaults) != nil || retention == "none" {
        guard allowTransient else { return false }
        lock.lock()
        defer { lock.unlock() }
        guard captures[id] == nil, transient[id] == nil, let encoder = pressay_recording_open(nil) else { throw unavailable() }
        captures[id] = Capture(owner: owner, auth: binding, id: id, manifest: manifest, encoder: encoder, memoryOnly: true)
        return true
      }
      let accounts = PressayStore.accountsDirectory()
      var bytes = 0
      if let accounts, let files = FileManager.default.enumerator(at: accounts, includingPropertiesForKeys: [.fileSizeKey]) {
        for case let file as URL in files where file.lastPathComponent == "audio.ogg" { bytes += (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
      }
      guard bytes + PressayRecordingLimits.maxAudioBytes <= 512 * 1024 * 1024 else { throw unavailable() }
      let dir = try directory(owner, id)
      guard !FileManager.default.fileExists(atPath: dir.path) else { throw unavailable() }
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var protected = dir; var values = URLResourceValues(); values.isExcludedFromBackup = true; try protected.setResourceValues(values)
      let audio = dir.appendingPathComponent("audio.ogg")
      FileManager.default.createFile(atPath: audio.path, contents: nil, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication, .posixPermissions: 0o600])
      guard let encoder = pressay_recording_open(audio.path) else { throw unavailable() }
      do { try write(owner, id, manifest) } catch { _ = pressay_recording_close(encoder); throw error }
      lock.lock(); captures[id] = Capture(owner: owner, auth: binding, id: id, manifest: manifest, encoder: encoder); lock.unlock()
      return true
    }
  }
  func append(_ id: String, data: Data) throws {
    lock.lock()
    guard let capture = captures[id] else { lock.unlock(); return }
    guard !capture.failed else { lock.unlock(); throw unavailable() }
    guard pendingBytes + data.count <= 320000 else { capture.failed = true; lock.unlock(); throw unavailable() }
    pendingBytes += data.count
    queue.async {
      defer { self.lock.lock(); self.pendingBytes -= data.count; self.lock.unlock() }
      guard !capture.failed, capture.auth == self.auth(), (capture.memoryOnly || self.retention(capture.owner) != "none"), capture.samples + data.count / 2 <= PressayRecordingLimits.maxSamples else { capture.failed = true; return }
      let result = data.withUnsafeBytes { raw -> Int32 in
        guard let base = raw.baseAddress else { return -1 }
        return pressay_recording_write(capture.encoder, base.assumingMemoryBound(to: Int16.self), Int32(data.count / 2))
      }
      if result == 0 { capture.samples += data.count / 2 } else { capture.failed = true }
    }
    lock.unlock()
  }
  func appendActive(_ data: Data) throws {
    lock.lock(); let id = captures.keys.first; lock.unlock()
    if let id { try append(id, data: data) }
  }
  func seal(_ id: String, complete: Bool) throws -> [String: Any]? {
    lock.lock(); let capture = captures.removeValue(forKey: id); lock.unlock()
    return try queue.sync {
      guard let capture else {
        if let memory = transient[id], memory.auth == auth() { return memory.manifest }
        return try? load(owner(), id)
      }
      if capture.memoryOnly {
        guard complete, !capture.failed, capture.auth == auth() else {
          _ = pressay_recording_close(capture.encoder)
          return nil
        }
        var bytes = 0
        guard let encoded = pressay_recording_finish_memory(capture.encoder, &bytes) else { throw unavailable() }
        let audio = Data(bytesNoCopy: encoded, count: bytes, deallocator: .free)
        capture.manifest["state"] = "sealed"
        capture.manifest["sampleCount"] = capture.samples
        capture.manifest["sha256"] = SHA256.hash(data: audio).map { String(format: "%02x", $0) }.joined()
        transient[id] = TransientRecording(auth: capture.auth, audio: audio, manifest: capture.manifest)
        return capture.manifest
      }
      let closed = pressay_recording_close(capture.encoder) == 0; capture.encoder = nil
      let dir = try directory(capture.owner, id)
      if retention(capture.owner) == "none" {
        if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
        try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: capture.owner)) { try $0.removeAudio(id) }
        return nil
      }
      guard capture.auth == auth() else { return nil }
      let audio = dir.appendingPathComponent("audio.ogg")
      let handle = try FileHandle(forWritingTo: audio); try handle.synchronize(); try handle.close()
      capture.manifest["state"] = complete && closed && !capture.failed ? "sealed" : "incomplete"
      capture.manifest["sampleCount"] = capture.samples
      capture.manifest["sha256"] = try digest(audio)
      try write(capture.owner, id, capture.manifest)
      return capture.manifest
    }
  }
  func update(_ id: String, patch: [String: Any]) throws -> [String: Any] {
    try queue.sync {
      let owner = try self.owner()
      let memory = transient[id].flatMap { $0.auth == auth() ? $0 : nil }
      var value = try memory?.manifest ?? load(owner, id)
      let allowed: Set<String> = ["diagnostics", "state", "taskId", "attemptRequestId", "recoveredText", "noSpeech", "cancelled", "abandonRequested"]
      guard Set(patch.keys).isSubset(of: allowed) else { throw unavailable() }
      for (key, item) in patch { value[key] = item }
      if var memory { memory.manifest = value; transient[id] = memory }
      else if !patch.isEmpty { try write(owner, id, value) }
      return value
    }
  }
  private func prune() {
    guard let accounts = PressayStore.accountsDirectory(),
          let owners = try? FileManager.default.contentsOfDirectory(at: accounts, includingPropertiesForKeys: [.isDirectoryKey]) else { return }
    for account in owners where (try? account.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
      let owner = account.lastPathComponent.removingPercentEncoding ?? account.lastPathComponent
      do {
        // Read-Only Library within Transactions: File checking and deletion are performed outside of transactions, reducing the time spent holding file locks on shared directories.
        let rows = try PressayAccountDatabase.access(account) { db -> [String: (value: [String: Any]?, modified: Date?)] in
          var rows: [String: (value: [String: Any]?, modified: Date?)] = [:]
          for id in try db.audioIds() where UUID(uuidString: id) != nil { rows[id] = (try db.audio(id), try db.modified(id)) }
          return rows
        }
        let files = (try? FileManager.default.contentsOfDirectory(atPath: root(owner).path)) ?? []
        var due: [String] = []
        for id in Set(rows.keys).union(files) where UUID(uuidString: id) != nil {
          lock.lock(); let active = captures[id] != nil; lock.unlock()
          if active { continue }
          guard let dir = try? directory(owner, id) else { continue }
          let value = rows[id]?.value
          let cleanup = value?["abandonRequested"] as? Bool == true && value?["sampleCount"] as? Int == 0
          let expiry = cleanup ? (rows[id]?.modified.map { $0.addingTimeInterval(86400) <= Date() } ?? false) : expired(owner, value, dir)
          guard expiry else { continue }
          if FileManager.default.fileExists(atPath: dir.path), (try? FileManager.default.removeItem(at: dir)) == nil { continue }
          due.append(id)
        }
        // Delete files first, then delete records: If interrupted midway, only records without files will be left, and the next round of cleaning will proceed as usual.
        if !due.isEmpty { try PressayAccountDatabase.access(account) { db in for id in due { try db.removeAudio(id) } } }
      } catch { continue }
    }
  }
  func list() throws -> [[String: Any]] {
    try queue.sync {
      prune()
      let owner = try self.owner()
      return try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: owner)) { db in
        try db.audioIds().compactMap { id in
          let dir = try directory(owner, id)
          guard var value = try db.audio(id), !expired(owner, value, dir) || value["abandonRequested"] as? Bool == true else { return nil }
          lock.lock(); let active = captures[id] != nil; lock.unlock()
          if value["state"] as? String == "capturing", !active {
            let audio = dir.appendingPathComponent("audio.ogg")
            value["state"] = "incomplete"
            if FileManager.default.fileExists(atPath: audio.path) {
              value["sampleCount"] = Int(pressay_recording_sample_count(audio.path))
              value["sha256"] = try? digest(audio)
            }
            try db.putAudio(value)
          }
          return value
        }
      }
    }
  }
  func transcriptionAudio(_ id: String) throws -> Data {
    try queue.sync {
      if let memory = transient[id], memory.auth == auth(), !memory.audio.isEmpty { return memory.audio }
      return try Data(contentsOf: audio(id))
    }
  }
  func discardTransient(_ id: String) {
    lock.lock()
    let capture = captures[id].flatMap { $0.memoryOnly ? captures.removeValue(forKey: id) : nil }
    lock.unlock()
    queue.sync {
      if let capture { _ = pressay_recording_close(capture.encoder) }
      transient.removeValue(forKey: id)
    }
  }
  /// Only complete, unchanged bytes may leave the device as feedback.
  func feedbackAudio(_ id: String) throws -> Data {
    let owner = try self.owner()
    let manifest = try load(owner, id)
    guard manifest["state"] as? String != "capturing", manifest["abandonRequested"] as? Bool != true,
          let expected = manifest["sha256"] as? String else { throw unavailable() }
    let url = try directory(owner, id).appendingPathComponent("audio.ogg")
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size > 0, size <= PressayRecordingLimits.maxAudioBytes else { throw unavailable() }
    let data = try Data(contentsOf: url)
    let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    guard hash == expected, try self.owner() == owner else { throw unavailable() }
    var offset = 0
    while data.count - offset >= 27 {
      guard data[offset..<(offset + 4)].elementsEqual("OggS".utf8), data[offset + 4] == 0 else { throw unavailable() }
      let table = offset + 27
      let end = table + Int(data[offset + 26])
      guard end <= data.count else { throw unavailable() }
      let next = data[table..<end].reduce(end) { $0 + Int($1) }
      guard next <= data.count else { throw unavailable() }
      if data[offset + 5] & 4 != 0 {
        guard next == data.count else { throw unavailable() }
        return data
      }
      offset = next
    }
    throw unavailable()
  }
  func audio(_ id: String) throws -> URL {
    let owner = try self.owner(); let value = try load(owner, id)
    guard value["state"] as? String != "capturing" else { throw unavailable() }
    let url = try directory(owner, id).appendingPathComponent("audio.ogg")
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size > 0, size <= PressayRecordingLimits.maxAudioBytes else { throw unavailable() }; return url
  }
  func remove(_ id: String) throws {
    _ = try seal(id, complete: false)
    discardTransient(id)
    let owner = try self.owner(); let dir = try directory(owner, id)
    if var manifest = try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: owner), { try $0.audio(id) }), manifest["abandonRequested"] as? Bool == true {
      try? FileManager.default.removeItem(at: dir.appendingPathComponent("audio.ogg"))
      manifest.removeValue(forKey: "recoveredText"); manifest.removeValue(forKey: "sha256")
      manifest["sampleCount"] = 0; manifest["state"] = "incomplete"; try write(owner, id, manifest)
    } else {
      try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: owner)) { try $0.removeAudio(id) }
      if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
    }
  }
  func applyRetention(_ owner: String) {
    if retention(owner) == "none" {
      lock.lock(); let ids = captures.values.filter { $0.owner == owner && !$0.memoryOnly }.map { $0.id }; lock.unlock()
      for id in ids { _ = try? seal(id, complete: false) }
    }
    if PressayStore.ownerId() == owner { _ = try? list() }
  }
  func invalidate() {
    lock.lock(); let ids = Array(captures.keys); lock.unlock()
    for id in ids { _ = try? seal(id, complete: false) }
    queue.sync { transient.removeAll() }
  }
  private func digest(_ url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: url); defer { try? handle.close() }; var hash = SHA256()
    while let data = try handle.read(upToCount: 32768), !data.isEmpty { hash.update(data: data) }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }
}
