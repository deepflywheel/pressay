import Foundation
import XCTest
import CryptoKit
import SQLite3

// This test case simulates an account that is offline and has never obtained a public key. Calling encryption indicates that this precondition is violated.
func PressaySealContext(_ data: Data, _ key: String) -> String? {
  XCTFail("缺公钥时触发了上下文加密")
  return nil
}

private final class PictureInPictureControlsProbe: NSObject {
  @objc dynamic var controlsStyle = 0
}

@objc(PressayPictureInPictureAdapterProbe)
private final class PictureInPictureAdapterProbe: NSObject {
  @objc dynamic func _proxyControlsStyle() -> Int { 1 }
  @objc dynamic func _proxyControlsStyleName() -> NSString { "Playback" }
  @objc dynamic func existingContentType(_ proxy: AnyObject?) -> Int { 0 }
}

private func pictureInPictureContentType(of adapter: NSObject, selectorName: String) -> Int? {
  let selector = NSSelectorFromString(selectorName)
  guard adapter.responds(to: selector), let implementation = adapter.method(for: selector) else { return nil }
  typealias Callback = @convention(c) (AnyObject, Selector, AnyObject?) -> Int
  return unsafeBitCast(implementation, to: Callback.self)(adapter, selector, nil)
}

final class PressayNativeSemanticsTests: XCTestCase {
  func testRewriteOnlyOverwritesACompleteOriginalSelection() {
    let policy = PressayRewriteRangePolicy.self
    let complete = policy.range(scope: .all, before: " ", selected: "ab", after: "\n")
    let partial = policy.range(scope: .all, before: "a", selected: "b", after: "")
    XCTAssertTrue(policy.matches(frozen: "ab", current: complete))
    XCTAssertFalse(policy.matches(frozen: "ab", current: partial))
    XCTAssertTrue(policy.arrivedBehind(passed: "abc", window: "abc", before: "abc", after: "abc", previousAfter: ""))
    XCTAssertFalse(policy.arrivedBehind(passed: "abc", window: "abc", before: "abc", after: "abc", previousAfter: "abc"))
  }

  func testParagraphStartUsesBothSidesBeforeWalkingUp() {
    let policy = PressayRewriteRangePolicy.self
    XCTAssertTrue(policy.reachedParagraphStart(before: "前\n  ", after: "本段\n"))
    XCTAssertFalse(policy.reachedParagraphStart(before: "前\n  ", after: " \n下"))
    XCTAssertTrue(policy.reachedParagraphStart(before: "\n前\n  ", after: " \n下"))
    XCTAssertEqual(policy.range(scope: .paragraph, before: "上\u{2028}本", selected: "", after: "段\n下")?.text, "本段")
  }

  func test_交付慢提示沿用停录时钟且不得覆盖重试或新任务() {
    let delay = PressayKeyboardRunResultPolicy.waitDelay
    XCTAssertEqual(delay(0), 2)
    XCTAssertEqual(delay(1_999), 0.001, accuracy: 0.0001)
    XCTAssertEqual(delay(2_000), 0)
    XCTAssertEqual(delay(3_501), 0)
    let show = PressayKeyboardRunResultPolicy.canShowWait
    XCTAssertTrue(show("a", "a", nil, false, true, false))
    XCTAssertFalse(show("a", "a", "a", false, true, false))
    XCTAssertFalse(show("a", "a", nil, true, true, false))
    XCTAssertFalse(show("a", "a", nil, false, false, false))
    XCTAssertFalse(show("a", "a", nil, false, true, true))
    XCTAssertFalse(show("a", nil, nil, false, true, false))
    XCTAssertFalse(show("a", "b", nil, false, true, false))
  }

  func testLearningUndoGuardsAndDuplicateReadings() throws {
    var entries: [String: KeyboardLearning.Entry] = [:]
    XCTAssertNil(KeyboardLearning.prepare("Pressay", "ｐｒｅｓｓａｙ", entries: &entries))
    let first = try XCTUnwrap(KeyboardLearning.prepare("Pressay", "Press say", entries: &entries))
    XCTAssertNil(KeyboardLearning.prepare("PRESSAY", "press SAY", entries: &entries))
    let second = try XCTUnwrap(KeyboardLearning.prepare("Pressay", "Press way", entries: &entries))
    XCTAssertEqual(second.previous, ["Press say"])
    XCTAssertFalse(first.matches(entries))
    XCTAssertTrue(second.matches(entries))
    XCTAssertEqual(KeyboardLearning.short("DeepFlywheelWorkspace"), "DeepFly…rkspace")
  }

  func test写入失败保留原件并锁定旧设置直到重试成功() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let account = directory.appendingPathComponent("account.json")
    XCTAssertTrue(PressayStore.writeState("original", to: account))
    let marker = directory.appendingPathComponent(".account.json.tmp")
    try FileManager.default.createDirectory(at: marker, withIntermediateDirectories: true)
    try Data().write(to: marker.appendingPathComponent("block"))
    XCTAssertFalse(PressayStore.writeState("result", to: account))
    XCTAssertEqual(PressayStore.readText(account), "original")
    XCTAssertTrue(PressayStore.statePending(account))
    try FileManager.default.removeItem(at: marker)
    XCTAssertTrue(PressayStore.writeState("result", to: account))
    XCTAssertFalse(PressayStore.statePending(account))
    XCTAssertEqual(PressayStore.readText(account), "result")
  }

  func test_模拟器的字数计量核心逐条匹配共享夹具() throws {
    let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "cases", withExtension: "json"))
    XCTAssertEqual(try WordCountFixtures.mismatches(in: fixture), [])
  }

  private var temporaryDirectory: URL!

  private func migrationRows(_ directory: URL, execute: String = "") throws -> [[String?]] {
    var connection: OpaquePointer?
    let opened = sqlite3_open(directory.appendingPathComponent("account.sqlite").path, &connection)
    defer { sqlite3_close(connection) }
    guard opened == SQLITE_OK, sqlite3_exec(connection, execute, nil, nil, nil) == SQLITE_OK else {
      throw NSError(domain: "MigrationTest", code: 1)
    }
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(connection, "SELECT id,applied_at FROM schema_migrations ORDER BY id", -1, &statement, nil) == SQLITE_OK else {
      throw NSError(domain: "MigrationTest", code: 2)
    }
    defer { sqlite3_finalize(statement) }
    var rows: [[String?]] = []
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_DONE: return rows
      case SQLITE_ROW: rows.append((0 ..< 2).map { sqlite3_column_text(statement, $0).map { String(cString: $0) } })
      default: throw NSError(domain: "MigrationTest", code: 3)
      }
    }
  }

  func test_数据发送同意绑定当前账号且可读取历史记录() {
    let device: [String: Any] = ["consentOwnerIds": ["owner-a"], "consentOwnerId": "legacy-owner"]
    XCTAssertTrue(PressayStore.hasDataSendingConsent(ownerId: "owner-a", device: device))
    XCTAssertTrue(PressayStore.hasDataSendingConsent(ownerId: "legacy-owner", device: device))
    XCTAssertFalse(PressayStore.hasDataSendingConsent(ownerId: "owner-b", device: device))
    XCTAssertFalse(PressayStore.hasDataSendingConsent(ownerId: nil, device: device))
    XCTAssertFalse(PressayStore.hasDataSendingConsent(ownerId: "owner-a", device: [:]))
    XCTAssertFalse(PressayStore.hasDataSendingConsent(ownerId: "owner-a", device: ["consentOwnerIds": ["owner-a", 17]]))
  }

  func test_迁移账本保留迁移ID及执行时间() throws {
    let resource = try XCTUnwrap(Bundle(for: PressayAccountDatabase.self).url(forResource: "account", withExtension: "sql"))
    let schema = try String(contentsOf: resource, encoding: .utf8).replacingOccurrences(of: "\r\n", with: "\n")
    let v1 = schema.components(separatedBy: "-- migration ")[1].split(separator: "\n", maxSplits: 1)[1]
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let checksum = SHA256.hash(data: Data(v1.utf8)).map { String(format: "%02x", $0) }.joined()
    for legacy in [false, true] {
      let dir = temporaryDirectory.appendingPathComponent(legacy ? "legacy" : "fresh")
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      if legacy {
        var connection: OpaquePointer?
        XCTAssertEqual(sqlite3_open(dir.appendingPathComponent("account.sqlite").path, &connection), SQLITE_OK)
        defer { sqlite3_close(connection) }
        let seed = "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,checksum TEXT NOT NULL);\n" + v1 +
          "\nINSERT INTO schema_migrations VALUES(1,'\(checksum)');" +
          "\nINSERT INTO write_history(entry,policy) VALUES('{\"id\":\"old\",\"status\":\"closed\",\"text\":\"保留历史\",\"createdAt\":\"2026-01-01T00:00:00.000Z\"}','append');"
        XCTAssertEqual(sqlite3_exec(connection, seed, nil, nil, nil), SQLITE_OK)
      }
      let before = Date().timeIntervalSince1970
      try PressayAccountDatabase.access(dir) { db in
        if legacy { XCTAssertTrue(try db.history().contains("保留历史")) }
      }
      let rows = try migrationRows(dir)
      XCTAssertEqual(rows.map { $0[0] }, ["0001_initial_schema", "0002_migration_ledger"])
      let formatter = ISO8601DateFormatter()
      formatter.formatOptions.insert(.withFractionalSeconds)
      for (index, row) in rows.enumerated() {
        if legacy && index == 0 { XCTAssertNil(row[1]); continue }
        let text = try XCTUnwrap(row[1])
        XCTAssertNotNil(text.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$", options: .regularExpression))
        let time = try XCTUnwrap(formatter.date(from: text)).timeIntervalSince1970
        XCTAssertGreaterThanOrEqual(time, before - 0.001)
        XCTAssertLessThanOrEqual(time, Date().timeIntervalSince1970)
      }
      let saved = try migrationRows(dir, execute: "UPDATE schema_migrations SET applied_at='2026-01-01T00:00:00.000Z' WHERE id='0002_migration_ledger'")
      try PressayAccountDatabase.access(dir) { _ in }
      XCTAssertEqual(try migrationRows(dir), saved)
    }
  }

  func test_键盘队列按当前偏好和会话保留记录() throws {
    let root = try XCTUnwrap(temporaryDirectory)
    for scenario in ["forever", "relogin", "unknown", "expired", "disabled"] {
      let directory = root.appendingPathComponent(scenario)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let authFile = directory.appendingPathComponent("auth.json")
      let accountFile = directory.appendingPathComponent("account.json")
      func writeAuth(_ token: String) {
        XCTAssertTrue(PressayStore.writeJSON(["userId": "owner", "session": ["accessToken": token]], to: authFile))
      }
      func writeRetention(_ retention: String) {
        XCTAssertTrue(PressayStore.writeJSON(["preferences": ["historyRetention": retention]], to: accountFile))
      }
      writeAuth("old-token")
      writeRetention("1d")
      try PressayAccountDatabase.access(directory) { db in
        try db.write(historyFixture("old", "旧历史", "2020-01-01T00:00:00Z"), policy: "append")
        try db.write(historyFixture("new", "新历史", PressayRunStore.isoNow()), policy: "append")
      }
      let expectedAuth = try XCTUnwrap(PressayStore.AuthSnapshot(PressayStore.readObject(authFile)))
      let queue = DispatchQueue(label: "pressay-test-keyboard-retention")
      let release = DispatchSemaphore(value: 0)
      let completed = DispatchSemaphore(value: 0)
      queue.async {
        defer { completed.signal() }
        guard release.wait(timeout: .now() + 10) == .success else {
          XCTFail("未释放清理队列")
          return
        }
        do {
          let readAuth = { PressayStore.AuthSnapshot(PressayStore.readObject(authFile)) }
          if scenario != "disabled" {
            try PressayAccountDatabase.compactKeyboardHistory(directory, expectedAuth: expectedAuth, readAuth: readAuth)
          }
          let row = historyFixture("queued", "排队写入", PressayRunStore.isoNow())
          let saved = try PressayAccountDatabase.appendKeyboardHistory(directory, expectedAuth: expectedAuth, entry: row, readAuth: readAuth)
          XCTAssertEqual(saved, scenario != "relogin" && scenario != "disabled", scenario)
        } catch { XCTFail("历史清理失败：\(error)") }
      }
      switch scenario {
      case "forever": writeRetention("forever")
      case "relogin":
        PressayStore.remove(authFile)
        writeAuth("new-token")
      case "unknown": PressayStore.remove(accountFile)
      case "disabled": writeRetention("none")
      default: break
      }
      release.signal()
      XCTAssertEqual(completed.wait(timeout: .now() + 10), .success)
      let history = try PressayAccountDatabase.access(directory) { try $0.history() }
      XCTAssertTrue(history.contains("新历史"), scenario)
      XCTAssertEqual(history.contains("旧历史"), scenario != "expired", scenario)
      XCTAssertEqual(history.contains("排队写入"), scenario != "relogin" && scenario != "disabled", scenario)
    }
  }

  func test_无效新行不能覆盖同编号历史或被当作墓碑清理() throws {
    let dir = try XCTUnwrap(temporaryDirectory)
    let source = dir.appendingPathComponent("history.app.jsonl")
    func line(_ entry: [String: Any]) throws -> String {
      String(decoding: try JSONSerialization.data(withJSONObject: entry), as: UTF8.self)
    }
    let valid = try line(historyFixture("same", "原文", "2024-02-29T00:00:00Z"))
    let newer = historyFixture("same", "无效", "2026-01-02T00:00:00Z")
    var missing = newer
    missing.removeValue(forKey: "durationMs")
    let changes: [[String: Any]] = [
      ["status": "unknown"], ["wordCount": -1], ["durationMs": 0.5], ["detectedLanguage": false],
      ["createdAt": "2026-02-29T00:00:00Z"], ["status": false, "deletedAt": "2026-02-01T00:00:00Z"],
    ]
    let invalid = try changes.map { patch in try line(newer.merging(patch) { _, updated in updated }) }
    let bad = (invalid + [try line(missing), "{"]).joined(separator: "\n")
    try Data((valid + "\n" + bad).utf8).write(to: source)
    for _ in 0 ..< 2 {
      let history = try PressayAccountDatabase.access(dir) { try $0.history() }
      let entry = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(history.utf8)) as? [String: Any])
      XCTAssertEqual(entry["text"] as? String, "原文")
      XCTAssertEqual(try Data(contentsOf: source), Data(bad.utf8))
    }
  }

  func test_旧迁移中断后只修复损坏的胜出行并保留原始坏行() throws {
    try replayInterruptedHistory(multiple: false, split: false)
  }

  func test_旧迁移同编号两条合法行之后出现坏行时恢复较新的合法行() throws {
    try replayInterruptedHistory(multiple: true, split: false)
  }

  func test_键盘日志的坏行被旧版强制转型时仍保留主应用的合法行() throws {
    try replayInterruptedHistory(multiple: false, split: true)
  }

  private func replayInterruptedHistory(multiple: Bool, split: Bool) throws {
    let dir = try XCTUnwrap(temporaryDirectory)
    try PressayAccountDatabase.access(dir) { _ in }
    let app = "history.app.jsonl"
    let damaged = split ? "history.keyboard.jsonl" : app
    let valid = historyFixture("same", "原文", "2026-01-01T00:00:00Z").merging(["future": 17]) { _, new in new }
    let newer = historyFixture("same", "较新正文", "2026-01-02T00:00:00Z").merging(["future": 18]) { _, new in new }
    let bad = historyFixture("same", "无效", "2026-02-01T00:00:00Z").merging(["appName": 42]) { _, new in new }
    let rows = try [valid, newer, bad].map { String(decoding: try JSONSerialization.data(withJSONObject: $0), as: UTF8.self) }
    let readable = multiple ? [rows[0], rows[1]] : [rows[0]]
    let logs = split ? [(app, readable), (damaged, [rows[2]])] : [(app, readable + [rows[2]])]
    var seed = ""
    for (name, lines) in logs {
      try Data(lines.joined(separator: "\n").utf8).write(to: dir.appendingPathComponent(name))
      seed += "INSERT INTO legacy_cleanup(path) VALUES('\(name)');"
      for line in lines {
        let hash = SHA256.hash(data: Data(line.utf8)).map { String(format: "%02x", $0) }.joined()
        seed += "INSERT INTO legacy_lines VALUES('\(name)','\(hash)');"
        seed += "INSERT INTO write_history(entry,policy) VALUES('\(line)','import');"
      }
    }
    _ = try migrationRows(dir, execute: seed)
    for _ in 0 ..< 2 {
      let history = try PressayAccountDatabase.access(dir) { try $0.history() }
      let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(history.utf8)) as? [String: Any])
      XCTAssertEqual(saved["text"] as? String, multiple ? "较新正文" : "原文")
      XCTAssertEqual(saved["future"] as? Int, multiple ? 18 : 17)
      XCTAssertEqual(try Data(contentsOf: dir.appendingPathComponent(damaged)), Data(rows[2].utf8))
      if split { XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent(app).path)) }
    }
  }

  func test_并发历史迁移() throws {
    let dir = try XCTUnwrap(temporaryDirectory)
    let date = "2026-03-01T00:00:00.000Z"
    let legacy = dir.appendingPathComponent("history.app.jsonl")
    var entry = historyFixture("old", "旧记录", date)
    entry["context"] = ["visibleText": "旧上下文"]
    entry["future"] = 42
    try JSONSerialization.data(withJSONObject: entry).write(to: legacy)
    DispatchQueue.concurrentPerform(iterations: 2) { index in
      do {
        try PressayAccountDatabase.access(dir) { db in
          try db.write(historyFixture(String(index), "新记录", date), policy: "append")
        }
      } catch { XCTFail("并发打开失败 " + String(describing: error)) }
    }
    try PressayAccountDatabase.access(dir) { db in
      let rows = try db.history().components(separatedBy: "\n").map {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
      }
      XCTAssertEqual(rows.count, 3)
      let original = try XCTUnwrap(rows.first { $0["id"] as? String == "old" })
      XCTAssertEqual(original["context"] as? [String: String], ["visibleText": "旧上下文"])
      XCTAssertEqual(original["future"] as? Int, 42)
      try db.write(["id": "old", "deletedAt": date], policy: "append")
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: legacy.path))
    let after = try PressayAccountDatabase.access(dir) { try $0.history() }
    XCTAssertEqual(after.components(separatedBy: "\n").count, 2)
  }

  /// When the system reclaims background time: Interrupt the current access, perform a full rollback, and then resume normal operation.
  func testSuspensionCancelRollsBackAndLaterAccessWorks() throws {
    let dir = try XCTUnwrap(temporaryDirectory)
    let date = "2026-03-01T00:00:00.000Z"
    XCTAssertThrowsError(try PressayAccountDatabase.access(dir) { db in
      try db.write(historyFixture("lost", "被打断", date), policy: "append")
      db.cancel()
      try db.write(historyFixture("never", "不会执行", date), policy: "append")
    })
    XCTAssertEqual(try PressayAccountDatabase.access(dir) { try $0.history() }, "")
    // Rollback without locking: Another connection can be written immediately.
    try PressayAccountDatabase.access(dir) { db in
      try db.write(historyFixture("kept", "照常写入", date), policy: "append")
    }
    XCTAssertTrue(try PressayAccountDatabase.access(dir) { try $0.history() }.contains("照常写入"))
    XCTAssertEqual(try PressaySuspensionGuard.run("test") { _ in 7 }, 7)
  }

  func test_待处理历史无来源回退至条目() throws {
    let dir = try XCTUnwrap(temporaryDirectory)
    func line(_ id: String) throws -> String {
      var entry = historyFixture(id, id, "2026-03-01T00:00:00.000Z")
      entry["context"] = ["visibleText": "\(id) 原文"]
      return String(decoding: try JSONSerialization.data(withJSONObject: entry), as: UTF8.self)
    }
    let app = dir.appendingPathComponent("history.app.jsonl")
    let keyboard = dir.appendingPathComponent("history.keyboard.jsonl")
    let kept = try line("kept")
    try Data((kept + "\n" + (try line("truncated"))).utf8).write(to: app)
    try Data((try line("deleted")).utf8).write(to: keyboard)
    XCTAssertEqual(try PressayAccountDatabase.access(dir) { try $0.history() }.components(separatedBy: "\n").count, 3)
    // No public key available; context remains in the original text; subsequently, the original text is truncated and deleted.
    try Data((kept + "\n").utf8).write(to: app)
    try FileManager.default.removeItem(at: keyboard)
    let rows = try PressayAccountDatabase.access(dir) { try $0.history() }.components(separatedBy: "\n").map {
      try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
    }
    let byId = Dictionary(uniqueKeysWithValues: rows.map { ($0["id"] as? String ?? "", $0) })
    XCTAssertEqual(Set(byId.keys), ["kept", "truncated", "deleted"])
    XCTAssertEqual(byId["kept"]?["context"] as? [String: String], ["visibleText": "kept 原文"])
    // The pending relocation in the view is "context": null, which is synonymous with no context in HISTORY_ENTRY_SCHEMA.
    XCTAssertTrue(byId["truncated"]?["context"] is NSNull)
    XCTAssertEqual(byId["deleted"]?["text"] as? String, "deleted")
    XCTAssertTrue(byId["deleted"]?["context"] is NSNull)
  }

  override func setUpWithError() throws {
    temporaryDirectory = FileManager.default.temporaryDirectory
      .appendingPathComponent("pressay-xctest-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: temporaryDirectory)
  }

  func test_Release中画中画控件样式保留载体内容类型() {
    // AVKit will rewrite the content type every time the synchronization playback state changes from 0/1/2; it must be placed outside of that state when it is in place.
    let controller = PictureInPictureControlsProbe()
    XCTAssertTrue(PictureInPictureAppearance.applyControlsStyle(on: controller, carrierInstalled: true))
    XCTAssertEqual(controller.controlsStyle, 3)
  }

  func test_画中画控件样式不可用时回退到隐藏控件() {
    let controller = PictureInPictureControlsProbe()
    XCTAssertTrue(PictureInPictureAppearance.applyControlsStyle(on: controller, carrierInstalled: false))
    XCTAssertEqual(controller.controlsStyle, 2)
  }

  func test_不支持画中画的控制器跳过外观配置() {
    XCTAssertFalse(PictureInPictureAppearance.applyControlsStyle(on: NSObject(), carrierInstalled: true))
  }

  func test_Release中画中画载体样式替换代理样式() {
    let adapter = PictureInPictureAdapterProbe()
    XCTAssertEqual(adapter._proxyControlsStyle(), 1)
    XCTAssertTrue(PictureInPictureAppearance.installCarrierStyle(
      onClassNamed: "PressayPictureInPictureAdapterProbe",
      selectorName: "_proxyControlsStyle"
    ))
    XCTAssertEqual(adapter._proxyControlsStyle(), PictureInPictureAppearance.carrierProxyStyle)
    XCTAssertEqual(adapter.value(forKey: "_proxyControlsStyle") as? Int, 5)
  }

  func test_Release中画中画载体的内容类型可以添加和替换() {
    let adapter = PictureInPictureAdapterProbe()
    // The adapter of AVKit does not have this callback. After adding it, Pegasus's dynamic detection will use QNBacklink.
    XCTAssertNil(pictureInPictureContentType(of: adapter, selectorName: "pictureInPictureProxyContentType:"))
    XCTAssertTrue(PictureInPictureAppearance.installCarrierContentType(
      onClassNamed: "PressayPictureInPictureAdapterProbe",
      selectorName: "pictureInPictureProxyContentType:"
    ))
    XCTAssertEqual(pictureInPictureContentType(of: adapter, selectorName: "pictureInPictureProxyContentType:"), 6)
    // When the system implements a callback with the same signature in the future, it will replace instead of abandoning it.
    XCTAssertEqual(adapter.existingContentType(nil), 0)
    XCTAssertTrue(PictureInPictureAppearance.installCarrierContentType(
      onClassNamed: "PressayPictureInPictureAdapterProbe",
      selectorName: "existingContentType:"
    ))
    XCTAssertEqual(adapter.existingContentType(nil), PictureInPictureAppearance.carrierContentType)
  }

  func test_系统不支持时跳过画中画载体的内容类型配置() {
    XCTAssertFalse(PictureInPictureAppearance.installCarrierContentType(
      onClassNamed: "PressayMissingPictureInPictureAdapter",
      selectorName: "pictureInPictureProxyContentType:"
    ))
    // Parameter count mismatch in the same-named method: Replacement according to the incorrect calling convention will cause failure, and it must be skipped.
    XCTAssertFalse(PictureInPictureAppearance.installCarrierContentType(
      onClassNamed: "PressayPictureInPictureAdapterProbe",
      selectorName: "_proxyControlsStyleName"
    ))
  }

  func test_系统不支持时跳过画中画载体的样式配置() {
    XCTAssertFalse(PictureInPictureAppearance.installCarrierStyle(
      onClassNamed: "PressayMissingPictureInPictureAdapter",
      selectorName: "_proxyControlsStyle"
    ))
    XCTAssertFalse(PictureInPictureAppearance.installCarrierStyle(
      onClassNamed: "PressayPictureInPictureAdapterProbe",
      selectorName: "_missingProxyControlsStyle"
    ))
    // Return type is not NSInteger: Replacement according to incorrect calling convention will cause crashes; must be skipped.
    XCTAssertFalse(PictureInPictureAppearance.installCarrierStyle(
      onClassNamed: "PressayPictureInPictureAdapterProbe",
      selectorName: "_proxyControlsStyleName"
    ))
  }

  func test_语音上下文保持光标侧预算及缺失值() {
    let value = String(repeating: "😀", count: 600)
    let input = PressayDictationContext.input(before: value, after: value, selected: nil)
    XCTAssertEqual(input["before"]?.utf16.count, 1000)
    XCTAssertEqual(input["after"]?.utf16.count, 1000)
    XCTAssertNil(input["selected"])
    XCTAssertTrue(PressayDictationContext.input(before: nil, after: nil, selected: nil).isEmpty)
  }

  func test_可见宿主接受当前会话代次() {
    let accepted = PressayHostSessionPolicy.accepts(expectedGeneration: 4, currentGeneration: 4, visible: true)

    XCTAssertTrue(accepted)
  }

  func test_可见宿主拒绝上一会话代次() {
    let accepted = PressayHostSessionPolicy.accepts(expectedGeneration: 4, currentGeneration: 5, visible: true)

    XCTAssertFalse(accepted)
  }

  func test_隐藏的宿主也拒绝当前代次() {
    let accepted = PressayHostSessionPolicy.accepts(expectedGeneration: 4, currentGeneration: 4, visible: false)

    XCTAssertFalse(accepted)
  }

  func test_延迟配额通知仅在运行结束后可消耗一次() {
    var gate = PressayQuotaNoticeDeferralGate()

    let disposition = gate.receive(requestId: "run-1", activeRequestId: "run-1", generation: 8, validEnvelope: true)
    XCTAssertEqual(disposition, .deferUntilTerminal)

    let firstDelivery = gate.consumeAfterTerminal(requestId: "run-1", generation: 8)
    let repeatedDelivery = gate.consumeAfterTerminal(requestId: "run-1", generation: 8)

    XCTAssertTrue(firstDelivery)
    XCTAssertFalse(repeatedDelivery)
  }

  func test_当前请求变化后丢弃上次任务的额度通知() {
    var gate = PressayQuotaNoticeDeferralGate()
    _ = gate.receive(requestId: "run-1", activeRequestId: "run-1", generation: 8, validEnvelope: true)
    _ = gate.consumeAfterTerminal(requestId: "run-1", generation: 8)

    let disposition = gate.receive(requestId: "stale", activeRequestId: "current", generation: 9, validEnvelope: true)

    XCTAssertEqual(disposition, .drop)
  }

  func test_硬停和完成策略已关闭() {
    let maximum = TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000
    XCTAssertEqual(PressayCaptureHardStopPolicy.remainingSeconds(elapsedSinceConfirm: 0, maximum: maximum), maximum)
    XCTAssertEqual(PressayCaptureHardStopPolicy.remainingSeconds(elapsedSinceConfirm: maximum + 1, maximum: maximum), 0)
    XCTAssertEqual(PressayKeyboardRunCompletionPolicy.decision(cancelMarkerExists: true), .discardCancelled)
    XCTAssertEqual(PressayKeyboardRunCompletionPolicy.decision(cancelMarkerExists: false), .writeResult)
  }

  /// Cancel the ending without writing the result. The run with a tombstone is still considered ongoing for the host app; it is necessary to check the tombstone when delivering the log-in, otherwise it will be restarted every second.
  func test_取消或中止的运行永不重启() {
    XCTAssertTrue(PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: false, completed: false, tombstoned: false))
    XCTAssertFalse(PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: false, completed: false, tombstoned: true))
    XCTAssertFalse(PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: true, completed: false, tombstoned: false))
    XCTAssertFalse(PressayKeyboardStartEmissionPolicy.mayEmitStart(alreadyEmitted: false, completed: true, tombstoned: false))
    // Do not write results on tombstones; leave the directory for cleaning. Markings that have been delivered must be retained; otherwise, they will be re-delivered every second.
    XCTAssertTrue(PressayKeyboardRunCompletionPolicy.clearsEmittedControls(.writeResult))
    XCTAssertFalse(PressayKeyboardRunCompletionPolicy.clearsEmittedControls(.discardCancelled))
  }

  func test_超过录音上限时保留已有成稿但丢弃无人接管的录音() {
    let age = TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000 + 2
    XCTAssertTrue(PressayKeyboardRunResultPolicy.expired(age: age, unclaimed: false, completed: false))
    XCTAssertFalse(PressayKeyboardRunResultPolicy.expired(age: age, unclaimed: true, completed: true))
    XCTAssertFalse(PressayKeyboardRunResultPolicy.expired(age: age, unclaimed: false, completed: true))
  }

  func test_键盘离场或重建前已完成的结果只能降级而在途录音可继续() {
    XCTAssertFalse(PressayKeyboardRunResultPolicy.canInsert(visible: false, completedBeforeAttachment: false, secure: false))
    XCTAssertFalse(PressayKeyboardRunResultPolicy.canInsert(visible: true, completedBeforeAttachment: true, secure: false))
    XCTAssertTrue(PressayKeyboardRunResultPolicy.canInsert(visible: true, completedBeforeAttachment: false, secure: false))
  }

  func test_键盘离场后口述降级不标为翻译且翻译原话恢复仍按翻译保留() throws {
    let fallback = PressayKeyboardRunResultPolicy.spokenFallback
    let detached = PressayKeyboardRunResultPolicy.canInsert(visible: false, completedBeforeAttachment: false, secure: false)
    let dictation = try XCTUnwrap(fallback(detached, .dictation, nil))
    XCTAssertEqual(dictation, .dictation)
    XCTAssertNil(PressayCommandModePolicy.historyFields(dictation, instruction: nil)["inputMode"])
    XCTAssertEqual(fallback(detached, .translation, nil), .translation)
    XCTAssertEqual(fallback(true, .translation, "raw_recovery"), .translation)
    XCTAssertNil(fallback(true, .dictation, "raw_recovery"))
    XCTAssertNil(fallback(true, .translation, nil))
  }

  func test_从普通输入切换到属性尚未取得的输入框时禁止继续写入() {
    let states: [Bool?] = [false, nil, true, nil, false]
    XCTAssertEqual(states.map {
      PressayKeyboardRunResultPolicy.canInsert(visible: true, completedBeforeAttachment: false, secure: $0)
    }, [true, false, false, false, true])
  }

  /// Empty outcome does not mean failure: The "no error" status in the host app is represented as a JSON null, which is equivalent to an NSNull when read back.
  func test_结果为空且错误为null时不判为失败() throws {
    let json = try JSONSerialization.data(withJSONObject: ["text": "", "error": NSNull(), "metadata": NSNull()])
    let result = try XCTUnwrap(try JSONSerialization.jsonObject(with: json) as? [String: Any])
    XCTAssertTrue(PressayKeyboardRunResultPolicy.isEmptyTerminal(text: result["text"], error: result["error"]))
    XCTAssertFalse(PressayKeyboardRunResultPolicy.isEmptyTerminal(text: "", error: "语音服务暂时不可用，请重试"))
    XCTAssertFalse(PressayKeyboardRunResultPolicy.isEmptyTerminal(text: "你好", error: nil))
    XCTAssertFalse(PressayKeyboardRunResultPolicy.isEmptyTerminal(text: nil, error: nil))
  }

  /// After the point, a supplementary jump: After stopping, the host app writes the state into a sorted state or any final state, and then takes over; the silent run ends with an idle state, and the user must not be taken away from the host.
  func test_停止后每次状态推进均视为已收到确认() {
    XCTAssertTrue(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .idle))
    XCTAssertTrue(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .refining))
    XCTAssertTrue(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .succeeded))
    XCTAssertTrue(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .failed))
    XCTAssertFalse(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .sustained))
    XCTAssertFalse(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: .preparing))
    XCTAssertFalse(PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: nil))
  }

  func test_同账号续期保留任务而重新登录在写入新会话前作废旧任务和偏好() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let file = directory.appendingPathComponent("auth.json")
    let original = #"{"userId":"owner-a","session":{"accessToken":"first"}}"#
    let renewed = #"{"userId":"owner-a","session":{"accessToken":"first","expiresAt":"2099-01-01T00:00:00Z"}}"#
    let replacement = #"{"userId":"owner-a","session":{"accessToken":"second"}}"#
    XCTAssertTrue(PressayStore.writeState(original, to: file))
    let captured = try XCTUnwrap(PressayStore.AuthSnapshot(PressayStore.readObject(file)))
    XCTAssertTrue(PressayStore.replaceAuth(renewed, at: file) { XCTFail("同一会话续期不应取消任务") })
    var discarded = false
    XCTAssertTrue(PressayStore.replaceAuth(replacement, at: file) {
      XCTAssertEqual(PressayStore.readText(file), renewed)
      discarded = true
    })
    XCTAssertTrue(discarded)
    let latest = try XCTUnwrap(PressayStore.AuthSnapshot(PressayStore.readObject(file)))
    XCTAssertNotEqual(captured, latest)
    let snapshot = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: captured.ownerId, currentOwnerId: latest.ownerId,
      sessionChanged: captured.accessToken != latest.accessToken,
      stashedSnapshot: ["historyRetention": "forever"], freshlyLoadedForCurrentOwner: { [:] }
    )
    XCTAssertTrue(snapshot.isEmpty)
  }

  func test_登录退出和换号统一重新绑定账号归属() {
    XCTAssertFalse(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: "owner-a", currentOwnerId: "owner-a"))
    XCTAssertFalse(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: nil, currentOwnerId: nil))
    XCTAssertTrue(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: "owner-a", currentOwnerId: "owner-b"))
    XCTAssertTrue(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: "owner-a", currentOwnerId: nil))
    XCTAssertTrue(PressayAccountOwnerPolicy.requiresRebind(stashedOwnerId: nil, currentOwnerId: "owner-a"))
  }

  /**
   * Preferable snapshot is the account-level memory:
   * After switching accounts, A's historyRetention does not determine whether to write history lines for B. A's other preferences are also not retained in B's snapshot.
   */
  func test_偏好快照在账号切换时未保持() {
    let stale: [String: Any] = ["historyRetention": "forever", "spokenLanguages": ["ja"]]

    // Owner changed: The old snapshot is completely invalidated, and only the new owner's current reading results are used for reconstruction.
    var loads = 0
    let rebuilt = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: "owner-a",
      currentOwnerId: "owner-b",
      stashedSnapshot: stale,
      freshlyLoadedForCurrentOwner: { loads += 1; return ["historyRetention": "30d"] }
    )
    XCTAssertEqual(loads, 1)
    XCTAssertEqual(rebuilt["historyRetention"] as? String, "30d")
    XCTAssertNil(rebuilt["spokenLanguages"], "旧 owner 的偏好不得留在新 owner 的快照里")

    // The new owner's account.json cannot be read: the snapshot is empty (unknown). The downstream cannot read it without a retention period, so it is not compressed.
    let unknown = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: "owner-a",
      currentOwnerId: nil,
      stashedSnapshot: stale,
      freshlyLoadedForCurrentOwner: { [:] }
    )
    XCTAssertTrue(unknown.isEmpty)
    XCTAssertNil(PressayStore.HistoryRetention.parseOrNil(unknown["historyRetention"]), "读不出保留期就不压缩")

    // Owner unchanged: Use the temporary snapshot, no disk read triggered.
    var untouchedLoads = 0
    let kept = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: "owner-a",
      currentOwnerId: "owner-a",
      stashedSnapshot: stale,
      freshlyLoadedForCurrentOwner: { untouchedLoads += 1; return [:] }
    )
    XCTAssertEqual(untouchedLoads, 0)
    XCTAssertEqual(kept["historyRetention"] as? String, "forever")
  }

  /** When ack is carried and displayed, the owner is different from the owner at the moment of disk writing; it is discarded. */
  func test_额度通知确认绑定到展示时的账号() {
    XCTAssertTrue(PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: "owner-a", currentOwnerId: "owner-a"))
    XCTAssertFalse(PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: "owner-a", currentOwnerId: "owner-b"))
    XCTAssertFalse(PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: "owner-a", currentOwnerId: nil))
    XCTAssertFalse(PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: nil, currentOwnerId: "owner-a"))
    XCTAssertFalse(PressayQuotaNoticeAckPolicy.allowsAck(shownOwnerId: nil, currentOwnerId: nil))
  }

  /**
   * The pattern is determined by the entrance: The capsule always selects spoken candidates, and no selection is read at once.
   * The "Help Me Write" key is always a command. The selection is read only once at the moment it is pressed. It is not read again in the safe input context.
   */
  func test_模式由入口决定且仅指令键读取一次选区() {
    var microphoneReads = 0
    XCTAssertEqual(
      PressayCommandModePolicy.modeAtPress(entry: .microphone, secureInput: false, readSelection: { microphoneReads += 1; return "hello" }),
      .dictation
    )
    XCTAssertEqual(microphoneReads, 0, "有无选区不改变模式，胶囊不读选区")
    var reads = 0
    XCTAssertEqual(
      PressayCommandModePolicy.modeAtPress(entry: .commandKey, secureInput: false, readSelection: { reads += 1; return "hello" }),
      .command(selection: "hello")
    )
    XCTAssertEqual(reads, 1)
    // No selection still means instructions: generated as required, but without any materials.
    XCTAssertEqual(PressayCommandModePolicy.modeAtPress(entry: .commandKey, secureInput: false, readSelection: { "" }), .command(selection: nil))
    XCTAssertEqual(PressayCommandModePolicy.modeAtPress(entry: .commandKey, secureInput: false, readSelection: { nil }), .command(selection: nil))
    var secureReads = 0
    XCTAssertEqual(
      PressayCommandModePolicy.modeAtPress(entry: .commandKey, secureInput: true, readSelection: { secureReads += 1; return "secret" }),
      .command(selection: nil)
    )
    XCTAssertEqual(secureReads, 0, "安全输入上下文不得读选区")
  }

  /** Keyboard Reconstruction Recovery: For instructions, refer to request.mode (optional for selection); for translation, refer to commit.outputLanguage; for the rest, provide oral instructions. */
  func test_恢复时先读请求模式再提交输出语言() {
    XCTAssertEqual(
      PressayCommandModePolicy.restoredMode(request: ["mode": "command", "selection": "a b"], commit: nil),
      .command(selection: "a b")
    )
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: ["mode": "command"], commit: nil), .command(selection: nil))
    // Initiate identity verification: Record comparisons item by item; if records are lost during reconstruction, do not downgrade directly, but hand them over to the constituency for verification; if there is no reconstruction and no records, still do not confirm.
    let document = UUID()
    let recorded = (app: "com.apple.mobilenotes", document: document)
    XCTAssertTrue(PressayCommandModePolicy.originConfirmed(recorded: recorded, currentApp: "com.apple.mobilenotes", currentDocument: document, rebuilt: false))
    XCTAssertFalse(PressayCommandModePolicy.originConfirmed(recorded: recorded, currentApp: "com.tencent.xin", currentDocument: document, rebuilt: false))
    XCTAssertFalse(PressayCommandModePolicy.originConfirmed(recorded: recorded, currentApp: "com.apple.mobilenotes", currentDocument: UUID(), rebuilt: true))
    XCTAssertTrue(PressayCommandModePolicy.originConfirmed(recorded: nil, currentApp: nil, currentDocument: UUID(), rebuilt: true))
    XCTAssertFalse(PressayCommandModePolicy.originConfirmed(recorded: nil, currentApp: "com.apple.mobilenotes", currentDocument: document, rebuilt: false))
    // Even after reconstruction, the selection area still needs to be verified: if the frozen selection area is different from the current one, it will not be replaced. If there is a selection area at the moment but no selection area is pressed, it will not be inserted.
    XCTAssertEqual(PressayCommandModePolicy.writeBack(delivery: .replace, frozenSelection: "原文", currentSelection: "别的", keyboardPresent: true), .landInHistory)
    XCTAssertEqual(PressayCommandModePolicy.writeBack(delivery: .insert, frozenSelection: nil, currentSelection: "别的", keyboardPresent: true), .landInHistory)
    XCTAssertEqual(PressayCommandModePolicy.writeBack(delivery: .insert, frozenSelection: nil, currentSelection: nil, keyboardPresent: true), .insert)
    XCTAssertEqual(
      PressayCommandModePolicy.restoredMode(request: ["mode": "command", "selection": ""], commit: ["outputLanguage": "ja"]),
      .command(selection: nil),
      "指令 run 不因 commit 里的字段变成翻译"
    )
    XCTAssertEqual(
      PressayCommandModePolicy.restoredMode(request: ["mode": "dictation"], commit: ["at": "t", "atTicks": "1", "outputLanguage": "ja"]),
      .translation(language: "ja")
    )
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: ["mode": "dictation"], commit: ["at": "t", "atTicks": "1"]), .dictation)
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: ["mode": "dictation"], commit: ["outputLanguage": ""]), .dictation)
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: ["mode": "dictation"], commit: nil), .dictation)
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: nil, commit: nil), .dictation)
  }

  /** Reading a rewrite range walks the cursor backward: a step that lands right before a line break still counts. */
  func testRewriteWalkBackwardStepArrival() {
    // Not moved yet: the before-window is unchanged.
    XCTAssertFalse(PressayRewriteRangePolicy.arrivedBehind(passed: "第二行", window: "第二行", before: "第二行", after: ""))
    // Moved over text: the text after the cursor starts with what was passed (the window may end at a line break).
    XCTAssertTrue(PressayRewriteRangePolicy.arrivedBehind(passed: "第二行", window: "第二行", before: "\n", after: "第二行"))
    XCTAssertTrue(PressayRewriteRangePolicy.arrivedBehind(passed: "一\n二", window: "一\n二", before: "", after: "一"))
    XCTAssertFalse(PressayRewriteRangePolicy.arrivedBehind(passed: "第二行", window: "第二行", before: "\n", after: "别的"))
    // Moved over a leading line break: the proxy shares nothing after the cursor there.
    XCTAssertTrue(PressayRewriteRangePolicy.arrivedBehind(passed: "\n", window: "\n", before: "第一行", after: ""))
    XCTAssertTrue(PressayRewriteRangePolicy.arrivedBehind(passed: "\r\n第二行", window: "\r\n第二行", before: "第一行", after: ""))
    // Nothing after the cursor without a leading line break is not an arrival.
    XCTAssertFalse(PressayRewriteRangePolicy.arrivedBehind(passed: "第二行", window: "第二行", before: "第一行", after: ""))
  }

  /** A rewrite range run looks like listening from the release on, while the range is still read. */
  func testRangeReadLook() {
    XCTAssertEqual(
      PressayCommandModePolicy.rangeReadLook(listeningSinceRelease: true, hostWakeAttempted: false, stopPending: false),
      .listening)
    // A stop tapped before the range is frozen waits for the commit.
    XCTAssertEqual(
      PressayCommandModePolicy.rangeReadLook(listeningSinceRelease: true, hostWakeAttempted: false, stopPending: true),
      .refining)
    // The host app is being woken: nothing is captured yet.
    XCTAssertEqual(
      PressayCommandModePolicy.rangeReadLook(listeningSinceRelease: true, hostWakeAttempted: true, stopPending: false),
      .connecting)
    // Any other run connects as before.
    XCTAssertEqual(
      PressayCommandModePolicy.rangeReadLook(listeningSinceRelease: false, hostWakeAttempted: false, stopPending: false),
      .connecting)
  }

  /** Between two line breaks a cursor move shows in no window: only the host's change notice confirms it. */
  func testRewriteWalkMoveBetweenLineBreaks() {
    // The host reported a change and the window before the cursor is as it was: the move over the break happened.
    XCTAssertTrue(PressayRewriteRangePolicy.movedUnseen(passed: "\n", notified: true, startBefore: "\n", before: "\n"))
    // No notice: the move may have been dropped.
    XCTAssertFalse(PressayRewriteRangePolicy.movedUnseen(passed: "\n", notified: false, startBefore: "\n", before: "\n"))
    // Text was passed: the windows must show it.
    XCTAssertFalse(PressayRewriteRangePolicy.movedUnseen(passed: "二\n", notified: true, startBefore: "二\n", before: "二\n"))
    XCTAssertFalse(PressayRewriteRangePolicy.movedUnseen(passed: "", notified: true, startBefore: "\n", before: "\n"))
    // The window changed: the ordinary arrival check decides.
    XCTAssertFalse(PressayRewriteRangePolicy.movedUnseen(passed: "\n", notified: true, startBefore: "\n", before: "第一行"))
  }

  /** Rewrite range (held "Help me write"): same rules as Android `PressayRewriteRangePolicy` and HarmonyOS `RewriteRange.ts`. */
  func test_改写范围按光标所在行或全部正文切出_换行留在原处() {
    let before = "第一行\n第二行前"
    let after = "后\r\n第三行"
    XCTAssertEqual(PressayRewriteRangePolicy.range(scope: .all, before: before, selected: "", after: after)?.text, "第一行\n第二行前后\r\n第三行")
    XCTAssertEqual(
      PressayRewriteRangePolicy.range(scope: .paragraph, before: before, selected: "", after: after),
      PressayRewriteRange(head: "第二行前", selected: "", tail: "后")
    )
    XCTAssertEqual(PressayRewriteRangePolicy.range(scope: .paragraph, before: before, selected: "选中", after: after)?.text, "第二行前选中后")
    XCTAssertEqual(PressayRewriteRangePolicy.range(scope: .paragraph, before: "上\u{2029}", selected: "", after: "段\n下")?.text, "段")
    // A blank line walks back to the last line with text; the blank lines in between are the gap.
    XCTAssertEqual(
      PressayRewriteRangePolicy.range(scope: .paragraph, before: "上一行\n", selected: "", after: "\n下一行"),
      PressayRewriteRange(head: "上一行\n", selected: "", tail: "", gap: "\n")
    )
    XCTAssertEqual(PressayRewriteRangePolicy.range(scope: .paragraph, before: "上一行\n", selected: "", after: "\n下一行")?.text, "上一行")
    XCTAssertEqual(
      PressayRewriteRangePolicy.range(scope: .paragraph, before: "第一行\n第二行  \n\n \n  ", selected: "", after: "  "),
      PressayRewriteRange(head: "第二行  \n\n \n  ", selected: "", tail: "", gap: "  \n\n \n  ")
    )
    // Whitespace around the material stays in the host; a selection is material as a whole.
    let trailing = PressayRewriteRangePolicy.range(scope: .all, before: "\n正文\n\n\n", selected: "", after: "\n ")
    XCTAssertEqual(trailing, PressayRewriteRange(head: "正文\n\n\n", selected: "", tail: "", gap: "\n\n\n"))
    XCTAssertEqual(trailing?.text, "正文")
    let leading = PressayRewriteRangePolicy.range(scope: .all, before: "  ", selected: "", after: " \n正文 ")
    XCTAssertEqual(leading, PressayRewriteRange(head: "", selected: "", tail: " \n正文", lead: " \n"))
    XCTAssertEqual(leading?.text, "正文")
    XCTAssertEqual(
      PressayRewriteRangePolicy.range(scope: .paragraph, before: "\n前", selected: " 选中 ", after: " \n后")?.text,
      "前 选中 "
    )
    XCTAssertNil(PressayRewriteRangePolicy.range(scope: .paragraph, before: "\n \n", selected: "", after: "\n下一行"))
    XCTAssertNil(PressayRewriteRangePolicy.range(scope: .paragraph, before: "上一行\n", selected: " ", after: "\n"))
    XCTAssertNil(PressayRewriteRangePolicy.range(scope: .all, before: " \n", selected: "", after: " "))
    // Write-back: the recomputed range must be identical to the frozen material.
    let same = PressayRewriteRangePolicy.range(scope: .paragraph, before: "a\nb", selected: "", after: "cd\ne")
    let edited = PressayRewriteRangePolicy.range(scope: .paragraph, before: "a\nbc", selected: "", after: "dx\ne")
    XCTAssertTrue(PressayRewriteRangePolicy.matches(frozen: "bcd", current: same))
    XCTAssertFalse(PressayRewriteRangePolicy.matches(frozen: "bcd", current: edited))
    XCTAssertFalse(PressayRewriteRangePolicy.matches(frozen: nil, current: same))
  }

  /** A command confirmed on a rewrite range carries its material and scope in commit.json; the rebuilt keyboard restores both. */
  func test_改写范围随提交标记恢复() {
    let request: [String: Any] = ["mode": "command", "selection": "按下时的选区"]
    let commit: [String: Any] = ["at": "t", "atTicks": "1", "selection": "第二行", "rewriteScope": "paragraph"]
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: request, commit: commit), .command(selection: "第二行"))
    XCTAssertEqual(PressayCommandModePolicy.restoredRewriteScope(request: request, commit: commit), .paragraph)
    XCTAssertEqual(PressayCommandModePolicy.restoredMode(request: request, commit: ["at": "t"]), .command(selection: "按下时的选区"))
    XCTAssertNil(PressayCommandModePolicy.restoredRewriteScope(request: request, commit: ["at": "t"]))
    XCTAssertNil(PressayCommandModePolicy.restoredRewriteScope(request: ["mode": "dictation"], commit: commit))
  }

  func test_仅在能证明选区未变时回写改写结果() {
    XCTAssertEqual(PressayCommandModePolicy.writeBack(frozenSelection: "a b", currentSelection: "a b", keyboardPresent: true), .replace)
    XCTAssertEqual(PressayCommandModePolicy.writeBack(frozenSelection: "a b", currentSelection: "a", keyboardPresent: true), .landInHistory)
    XCTAssertEqual(PressayCommandModePolicy.writeBack(frozenSelection: "a b", currentSelection: nil, keyboardPresent: true), .landInHistory)
    XCTAssertEqual(PressayCommandModePolicy.writeBack(frozenSelection: "a b", currentSelection: "a b", keyboardPresent: false), .landInHistory)
    // The instruction did not take effect.
    XCTAssertFalse(PressayCommandModePolicy.resultTakesEffect(result: "  ", selection: "a b", delivery: .replace))
    XCTAssertFalse(PressayCommandModePolicy.resultTakesEffect(result: "a b", selection: "a b", delivery: .replace))
    XCTAssertTrue(PressayCommandModePolicy.resultTakesEffect(result: "A B", selection: "a b", delivery: .replace))
    // Insert a test case that requires the result to be non-empty: no comparison with the original text.
    XCTAssertFalse(PressayCommandModePolicy.resultTakesEffect(result: " \n", selection: nil, delivery: .insert))
    XCTAssertTrue(PressayCommandModePolicy.resultTakesEffect(result: "新正文", selection: nil, delivery: .insert))
    XCTAssertTrue(PressayCommandModePolicy.resultTakesEffect(result: "a b", selection: "a b", delivery: .insert))
  }

  /**
   * Writing back of the writing instructions: Deliver the intended receipt metadata; failure if missing.
   * insert is only used when there is no selection active, and currently no selection exists. All other operations are recorded in history. It never overwrites existing materials or other selections.
   */
  func test_没有冻结选区且当前也无选区时指令交付才插入() {
    XCTAssertNil(PressayCommandModePolicy.delivery(metadata: "replace", frozenSelection: nil))
    XCTAssertEqual(PressayCommandModePolicy.delivery(metadata: "replace", frozenSelection: "a b"), .replace)
    XCTAssertEqual(PressayCommandModePolicy.delivery(metadata: "insert", frozenSelection: "a b"), .insert)
    XCTAssertNil(PressayCommandModePolicy.delivery(metadata: nil, frozenSelection: "a b"))
    XCTAssertNil(PressayCommandModePolicy.delivery(metadata: nil, frozenSelection: nil))
    XCTAssertNil(PressayCommandModePolicy.delivery(metadata: "unknown", frozenSelection: ""))

    func decide(_ delivery: PressayCommandModePolicy.Delivery, frozen: String?, current: String?, present: Bool = true) -> PressayCommandModePolicy.WriteBack {
      PressayCommandModePolicy.writeBack(delivery: delivery, frozenSelection: frozen, currentSelection: current, keyboardPresent: present)
    }
    XCTAssertEqual(decide(.insert, frozen: nil, current: nil), .insert)
    XCTAssertEqual(decide(.insert, frozen: nil, current: ""), .insert)
    XCTAssertEqual(decide(.insert, frozen: "", current: nil), .insert)
    XCTAssertEqual(decide(.insert, frozen: nil, current: "别的选区"), .landInHistory, "此刻有选区：不得覆盖")
    XCTAssertEqual(decide(.insert, frozen: "素材", current: nil), .landInHistory, "按下时有素材：另写的结果不自动落点")
    XCTAssertEqual(decide(.insert, frozen: "素材", current: "素材"), .landInHistory, "insert 绝不覆盖素材")
    XCTAssertEqual(decide(.insert, frozen: nil, current: nil, present: false), .landInHistory)
    XCTAssertEqual(decide(.replace, frozen: "a b", current: "a b"), .replace)
    XCTAssertEqual(decide(.replace, frozen: "a b", current: "a"), .landInHistory)
    XCTAssertEqual(decide(.replace, frozen: "a b", current: nil), .landInHistory)
    XCTAssertEqual(decide(.replace, frozen: "a b", current: "a b", present: false), .landInHistory)
    XCTAssertEqual(decide(.replace, frozen: nil, current: nil), .landInHistory, "没有冻结选区就没有可替换的那一段")
    XCTAssertEqual(decide(.replace, frozen: "", current: ""), .landInHistory)
  }

  /** Translation target and result: The list is read-only for account preferences; raw_recovery is not writable for the host. */
  func test_翻译目标来自账号偏好且原始恢复文本不写入宿主() {
    XCTAssertEqual(
      PressayTranslationPolicy.languages(preferences: ["translationLanguages": ["en-US", "ja", "zh-TW"]], secureInput: false),
      ["en-US", "ja", "zh-TW"]
    )
    XCTAssertEqual(
      PressayTranslationPolicy.languages(preferences: ["translationLanguages": ["ja", 7, "", "ja", "ko", "fr", "de"]], secureInput: false),
      ["ja", "ko", "fr"],
      "坏项丢弃、重复只留一次、至多 3 项且保持账户顺序"
    )
    XCTAssertEqual(PressayTranslationPolicy.languages(preferences: [:], secureInput: false), [])
    XCTAssertEqual(PressayTranslationPolicy.languages(preferences: ["translationLanguages": "ja"], secureInput: false), [])
    XCTAssertEqual(PressayTranslationPolicy.languages(preferences: ["translationLanguages": ["ja"]], secureInput: true), [])

    XCTAssertTrue(PressayTranslationPolicy.accepts(language: "ja", in: ["en-US", "ja"]))
    XCTAssertFalse(PressayTranslationPolicy.accepts(language: "ko", in: ["en-US", "ja"]))
    XCTAssertFalse(PressayTranslationPolicy.accepts(language: "", in: [""]))
    XCTAssertFalse(PressayTranslationPolicy.accepts(language: "ja", in: []))

    XCTAssertFalse(PressayTranslationPolicy.writesHost(quality: "raw_recovery"))
    XCTAssertTrue(PressayTranslationPolicy.writesHost(quality: "refined"))
    XCTAssertTrue(PressayTranslationPolicy.writesHost(quality: nil))
  }

  func test_仅在信息完整时历史行才携带模式和指令详情() {
    // New record mandatory writing mode; if one instruction details is missing, details are not lost, and the result is not affected (storage historical lines).
    let dictation = PressayCommandModePolicy.historyFields(.dictation, instruction: "ignored")
    XCTAssertEqual(dictation["mode"] as? String, "dictation")
    XCTAssertNil(dictation["command"])
    XCTAssertNil(dictation["inputMode"])
    // The mode for running is still oral, another entry mode should be written.
    let translation = PressayCommandModePolicy.historyFields(.translation, instruction: "ignored")
    XCTAssertEqual(translation["mode"] as? String, "dictation")
    XCTAssertEqual(translation["inputMode"] as? String, "translation")
    XCTAssertNil(translation["command"])
    let command = PressayCommandModePolicy.historyFields(.command(selection: "明天开会"), instruction: "翻译成英文")
    XCTAssertEqual(command["mode"] as? String, "command")
    XCTAssertEqual(command["command"] as? [String: String], ["original": "明天开会", "instruction": "翻译成英文"])
    XCTAssertNil(command["inputMode"])
    for partial in [
      PressayCommandModePolicy.historyFields(.command(selection: nil), instruction: "翻译成英文"),
      PressayCommandModePolicy.historyFields(.command(selection: "明天开会"), instruction: nil),
      PressayCommandModePolicy.historyFields(.command(selection: ""), instruction: "翻译成英文"),
    ] {
      XCTAssertEqual(partial["mode"] as? String, "command")
      XCTAssertNil(partial["command"])
    }
  }

  func test_有正文的口述任务才在历史行保存口述上下文() {
    // The context of the historical line refers to the version given to the model at the time of oral narration.
    let context: [String: Any] = ["appId": "com.example.notes", "input": ["before": "前文", "after": ""]]
    for mode in [PressayCommandModePolicy.HistoryMode.dictation, .translation] {
      let kept = PressayDictationContext.historyContext(context, mode: mode)
      XCTAssertEqual(kept?["appId"] as? String, "com.example.notes")
      XCTAssertEqual(kept?["input"] as? [String: String], ["before": "前文", "after": ""])
    }
    // No command line input; no content obtained (empty or missing), so no output.
    XCTAssertNil(PressayDictationContext.historyContext(context, mode: .command(selection: "选区")))
    XCTAssertNil(PressayDictationContext.historyContext(nil, mode: .dictation))
    XCTAssertNil(PressayDictationContext.historyContext([:], mode: .dictation))
    XCTAssertNil(PressayDictationContext.historyContext(["input": ["before": "", "after": ""]], mode: .dictation))
    XCTAssertNotNil(PressayDictationContext.historyContext(["input": ["selected": "选中"]], mode: .translation))
  }

  func test_实时写入门禁匹配结果侧取消() {
    XCTAssertTrue(PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: false, cancelExists: false, abortExists: false))
    XCTAssertFalse(PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: true, cancelExists: false, abortExists: false))
    XCTAssertFalse(PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: false, cancelExists: true, abortExists: false))
    XCTAssertFalse(PressayKeyboardLiveWritePolicy.allowsWrite(resultExists: false, cancelExists: false, abortExists: true))
  }

  func test_存储原子写读取所有者并隔离() throws {
    let file = temporaryDirectory.appendingPathComponent("device.json")
    XCTAssertTrue(PressayStore.writeAtomic("{\"localeOverride\":\"zh-TW\"}", to: file))
    XCTAssertEqual(PressayStore.readObject(file)?["localeOverride"] as? String, "zh-TW")

    try Data("not-json".utf8).write(to: file)
    XCTAssertNil(PressayStore.readObject(file))
    XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "读者不得移动损坏文件")
    XCTAssertNil(PressayStore.readOwnedObject(file))
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path), "写者必须隔离损坏文件")
    XCTAssertEqual(
      try FileManager.default.contentsOfDirectory(atPath: temporaryDirectory.path)
        .filter { $0.hasPrefix("device.json.corrupt-") }.count,
      1
    )
  }

  /**
   * Keyboard list read-side compatibility: The direct writing surface of the history and the editing area surface converge into a single voice surface.
   * And without repetition; the list of new forms only has one voice interface, which is an identity transformation for it.
   */
  func test_历史语音键盘面原位归并且不重复() {
    let ime = KeyboardEntry(kind: .ime, id: "ime:en-US:qwerty", locale: "en-US", layout: "qwerty")
    let direct = KeyboardEntry(kind: .voice, id: "voice-direct", locale: "", layout: "")
    let composer = KeyboardEntry(kind: .voice, id: "voice-composer", locale: "", layout: "")

    // In-situ convergence: The unique voice surface appears at the position of the first historical voice line, and the second historical line is deduplicated.
    XCTAssertEqual(KeyboardEntry.collapsingLegacyVoice([direct, composer, ime]), [.voice, ime])
    XCTAssertEqual(KeyboardEntry.collapsingLegacyVoice([ime, composer]), [ime, .voice])
    // New form list passed as is; mixed with historical rows, only one remains.
    XCTAssertEqual(KeyboardEntry.collapsingLegacyVoice([.voice, ime]), [.voice, ime])
    XCTAssertEqual(KeyboardEntry.collapsingLegacyVoice([.voice, direct]), [.voice])
  }

  /** Two historically selected voice surfaces have been migrated to a unique voice surface; voice discrimination attributes are closed. */
  func test_语音选择迁移与语音辨别() {
    XCTAssertEqual(KeyboardEntry.migratedSelectionId("voice-direct"), "voice")
    XCTAssertEqual(KeyboardEntry.migratedSelectionId("voice-composer"), "voice")
    XCTAssertEqual(KeyboardEntry.migratedSelectionId("voice"), "voice")
    XCTAssertEqual(KeyboardEntry.migratedSelectionId("ime:en-US:qwerty"), "ime:en-US:qwerty")
    XCTAssertNil(KeyboardEntry.migratedSelectionId(nil))
    XCTAssertTrue(KeyboardEntry.voice.isVoice)
    XCTAssertFalse(KeyboardEntry.fallbackTyping.isVoice)
  }

  func test_键盘可见且有完全访问时才按主应用触觉开关反馈() {
    XCTAssertTrue(KeyboardHaptics.canPlay(visible: true, fullAccess: true, device: [:]))
    XCTAssertTrue(KeyboardHaptics.canPlay(visible: true, fullAccess: true, device: ["keyboardHaptics": true]))
    XCTAssertFalse(KeyboardHaptics.canPlay(visible: true, fullAccess: true, device: ["keyboardHaptics": false]))
    XCTAssertFalse(KeyboardHaptics.canPlay(visible: true, fullAccess: false, device: [:]))
    XCTAssertFalse(KeyboardHaptics.canPlay(visible: true, fullAccess: false, device: ["keyboardHaptics": true]))
    XCTAssertFalse(KeyboardHaptics.canPlay(visible: false, fullAccess: true, device: ["keyboardHaptics": true]))
  }

  func test_无全权访问时始终显示输入面() {
    // Without Full Access, use the list if readable. Choose the selected typing surface, then the last used in this process, then the first typing surface, then the built-in English fallback.
    let english = KeyboardEntry.catalogTyping(id: "ime:en-US:qwerty")!
    let pinyin = KeyboardEntry.catalogTyping(id: "ime:zh-CN:pinyin-qwerty")!
    func json(_ entry: KeyboardEntry) -> [String: Any] {
      ["type": entry.isVoice ? "voice" : "ime", "id": entry.id, "locale": entry.locale, "layout": entry.layout]
    }
    let list = [json(.voice), json(english), json(pinyin)]
    func resolve(_ keyboards: [[String: Any]]?, saved: String? = nil, remembered: String? = nil, fullAccess: Bool) -> KeyboardRoster.Resolution {
      KeyboardRoster.resolve(
        keyboards: keyboards, savedSelectedId: saved, rememberedTypingId: remembered, fullAccess: fullAccess, systemLocale: "zh-Hans-CN"
      )
    }
    XCTAssertEqual(resolve(list, saved: pinyin.id, fullAccess: false).selected, pinyin)
    XCTAssertEqual(resolve(list, saved: "voice", fullAccess: false).selected, english)
    XCTAssertEqual(resolve(list, saved: "voice", remembered: pinyin.id, fullAccess: false).selected, pinyin)
    XCTAssertEqual(resolve([json(.voice)], saved: "voice", fullAccess: false), .init(entries: [.voice], selected: .fallbackTyping))
    // Device file cannot read keyboards: locally derived "voice + English + system language corresponding keyboard".
    XCTAssertEqual(resolve(nil, fullAccess: false), .init(entries: [.voice, english, pinyin], selected: english))
    // Behavior invariant with full access: Adheres to the existing voice interface, does not derive from unreadable lists.
    XCTAssertEqual(resolve(list, saved: "voice", remembered: pinyin.id, fullAccess: true).selected, .voice)
    XCTAssertEqual(resolve(nil, fullAccess: true), .init(entries: [], selected: .voice))
  }

  func test_写入失败时键盘切换状态仍保留重新出现时回到打字面() {
    // switching "Selection and Recovery": If access is not fully enabled, the data does not get written to the shared container, which means there is no failure. In this case, the switch takes effect in memory.
    var writes: [String] = []
    let roster = KeyboardRoster(
      storage: .init(readKeyboards: { nil }, readSelectedId: { nil }, writeSelectedId: { id in writes.append(id); return false }),
      fullAccess: false,
      systemLocale: "zh-Hans-CN"
    )
    XCTAssertTrue(roster.select(id: "ime:zh-CN:pinyin-qwerty"))
    XCTAssertTrue(roster.select(id: "voice"))
    XCTAssertEqual(roster.selected, .voice)
    roster.reload(fullAccess: false, systemLocale: "zh-Hans-CN")
    XCTAssertEqual(roster.selected.id, "ime:zh-CN:pinyin-qwerty")
    XCTAssertEqual(writes, ["ime:zh-CN:pinyin-qwerty", "voice"])
  }

  func test_默认键盘遵循系统语言() {
    // Same rules as JS `recommendedTypingKeyboards`; the full fixture is replayed by `pnpm run test:ios`.
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "en-GB"), ["ime:en-US:qwerty"])
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "zh-Hans-CN"), ["ime:en-US:qwerty", "ime:zh-CN:pinyin-qwerty"])
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "zh-Hant-TW"), ["ime:en-US:qwerty"])
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "zh-HK"), ["ime:en-US:qwerty"])
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "fr-CA"), ["ime:en-US:qwerty", "ime:fr-CA:qwerty"])
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "es-AR"), ["ime:en-US:qwerty", "ime:es-ES:qwerty"])
    XCTAssertEqual(KeyboardEntry.recommendedTypingIds(systemLocale: "ja-JP"), ["ime:en-US:qwerty"])
  }

  func test_切换教程仅在所有条件满足时显示() {
    func show(secure: Bool = false, run: Bool = false, coach: Bool = false, faces: Int = 2, seen: Bool = false) -> Bool {
      PressayKeyboardSwitchTutorialPolicy.shouldShow(
        secureInput: secure, runActive: run, coachActive: coach, switchableFaces: faces, seen: seen
      )
    }
    XCTAssertTrue(show())
    XCTAssertFalse(show(secure: true))
    XCTAssertFalse(show(run: true))
    XCTAssertFalse(show(coach: true))
    XCTAssertFalse(show(faces: 1))
    XCTAssertFalse(show(seen: true))
  }

  func test_键盘控制器捕获提交生命周期是单终态() {
    var lifecycle = PressayKeyboardCaptureLifecycle()
    XCTAssertTrue(lifecycle.prepare("run-1"))
    XCTAssertEqual(lifecycle.state, .prepared("run-1"))
    XCTAssertFalse(lifecycle.prepare("run-2"))
    XCTAssertFalse(lifecycle.commit("stale"))
    XCTAssertTrue(lifecycle.commit("run-1"))
    XCTAssertFalse(lifecycle.commit("run-1"))
    XCTAssertTrue(lifecycle.stop("run-1"))
    XCTAssertFalse(lifecycle.stop("run-1"))
    lifecycle.finish("run-1")
    XCTAssertEqual(lifecycle.state, .idle)
  }

  func test_键盘控制器取消拒绝所有延迟回调() {
    var lifecycle = PressayKeyboardCaptureLifecycle()
    XCTAssertTrue(lifecycle.prepare("run-1"))
    XCTAssertTrue(lifecycle.cancel("run-1"))
    XCTAssertEqual(lifecycle.state, .idle)
    XCTAssertFalse(lifecycle.commit("run-1"))
    XCTAssertFalse(lifecycle.stop("run-1"))
    XCTAssertFalse(lifecycle.cancel("run-1"))
  }

  func test_键盘控制器恢复邮箱生命周期() {
    var prepared = PressayKeyboardCaptureLifecycle()
    XCTAssertTrue(prepared.restore("prepared", committed: false, stopping: false))
    XCTAssertEqual(prepared.state, .prepared("prepared"))
    XCTAssertTrue(prepared.stop("prepared"))
    XCTAssertFalse(prepared.stop("prepared"))

    var committed = PressayKeyboardCaptureLifecycle()
    XCTAssertTrue(committed.restore("committed", committed: true, stopping: false))
    XCTAssertEqual(committed.state, .committed("committed"))
    XCTAssertTrue(committed.stop("committed"))
    XCTAssertFalse(committed.stop("committed"))

    var stopping = PressayKeyboardCaptureLifecycle()
    XCTAssertTrue(stopping.restore("stopping", committed: true, stopping: true))
    XCTAssertEqual(stopping.state, .stopping("stopping"))
    XCTAssertFalse(stopping.stop("stopping"))
    XCTAssertTrue(stopping.cancel("stopping"))
    XCTAssertEqual(stopping.state, .idle)

    var invalid = PressayKeyboardCaptureLifecycle()
    XCTAssertFalse(invalid.restore("", committed: false, stopping: false))
    XCTAssertTrue(invalid.restore("current", committed: false, stopping: false))
    XCTAssertFalse(invalid.restore("late", committed: true, stopping: false))
    XCTAssertFalse(invalid.stop("stale"))
  }

  /**
   * The only way out of the conversation on the keyboard.
   *
   * The contract package cannot be read from the keyboard; it can only be accessed through the shared sample file packages/contracts/fixtures/reauth-signal.json.
   * The server-side access control provided a true response for the same sample assertion, so both sides are based on the same fact rather than writing separate literal values.
   * If the keyboard is not renewed, it cannot be pulled /v1/me: This mapping is broken, and users will only see a silent keyboard.
   */
  func test_历史记录追加报告持久化失败() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let history = root.appendingPathComponent("history.jsonl")
    XCTAssertTrue(PressayStore.appendLine(["text": "完整成果"], to: history))
    XCTAssertTrue(try String(contentsOf: history, encoding: .utf8).contains("完整成果"))
    XCTAssertFalse(PressayStore.appendLine(["text": "不得误报保存"], to: history.appendingPathComponent("blocked.jsonl")))
    XCTAssertFalse(PressayStore.appendLine(["text": "无路径"], to: nil))
  }

  func test_收到重新认证信号后键盘返回主App() throws {
    let fixture = try jsonObject(at: contractFixtures.appendingPathComponent("reauth-signal.json"))
    guard let frozen = fixture["frozen"] as? [String: Any] else {
      return XCTFail("失效样本缺少 frozen")
    }
    let code = try string("code", in: frozen)
    let expected = PressayClientAction(rawValue: try string("action", in: fixture))
    XCTAssertNotNil(expected, "样本里的行动不在 PressayClientAction 枚举内")

    // Production parsing path: The action is derived from body.code by pressing the keyboard (on Android, it short-circuits based on status, and both ends must match the sample).
    XCTAssertEqual(PressayClientAction.forCode(code), expected)
    XCTAssertEqual(
      PressayKeyboardFailurePresentation.rewriteKey(for: .reauth),
      "session_refresh",
      "会话失效必须指回主 App"
    )
    // Diagnostic fields must not be used for decision-making: The keyboard's handling of the message value branch essentially converts the text into a compatible commitment.
    XCTAssertEqual(PressayClientAction.forCode(nil), .report_defect)
    XCTAssertNil(PressayKeyboardFailurePresentation.rewriteKey(for: nil))

    // Actions form a closed set: New actions must obtain the key here, and cannot simply be dropped into the system without any notification.
    let strings = try ["en", "zh-Hans", "zh-Hant"].map { language -> String in
      let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("PressayKeyboard/\(language).lproj/Localizable.strings")
      return try String(contentsOf: url, encoding: .utf8)
    }
    for action in PressayClientAction.allCases {
      guard let key = PressayKeyboardFailurePresentation.rewriteKey(for: action) else {
        return XCTFail("行动 \(action.rawValue) 没有文案 key")
      }
      for (index, table) in strings.enumerated() {
        XCTAssertTrue(
          table.contains("\"\(key)\" = \""),
          "\(["en", "zh-Hans", "zh-Hant"][index]) 缺少 \(action.rawValue) 的文案 \(key)"
        )
      }
    }
  }

  /// Directly written observation window pure logic.
  func test_字典观察结束并判断如控制平面() {
    let inserted = "今天中国人民共和过成立了"
    XCTAssertNil(PressayDictionaryObservation.open(insertedText: inserted, fullField: "别的内容", now: 0))
    // Host rewriting of line breaks and filling zero-width characters does not count as an omission, nor does it count as user modification (same standard as desktop).
    let multiline = "第一段\n第二段"
    guard let relaid = PressayDictionaryObservation.open(
      insertedText: multiline, fullField: "前文第一段\r\n\u{200B}第二段", now: 0
    ) else { return XCTFail("换行与零宽差异不得阻止开窗") }
    XCTAssertEqual(relaid.outcome(), .notModified)
    guard let session = PressayDictionaryObservation.open(
      insertedText: inserted, fullField: "记录：\(inserted)", now: 0
    ) else { return XCTFail("整框含写入文字必须开窗") }
    XCTAssertEqual(session.outcome(), .notModified)
    // Last modification took 15 seconds to complete; any change will be reported immediately.
    XCTAssertFalse(session.observe(content: "记录：\(inserted)", now: 14))
    XCTAssertFalse(session.observe(content: "记录：今天中国人民共和国成立了", now: 14.5))
    XCTAssertFalse(session.observe(content: "记录：今天中国人民共和国成立了", now: 29))
    XCTAssertTrue(session.observe(content: "记录：今天中国人民共和国成立了", now: 29.5))
    XCTAssertEqual(session.outcome(), .upload)
    // Major changes are strictly rejected: any new text shorter than 20% of the original text, or entire paragraphs rewritten, constitutes a major change.
    let original = "记录：今天中国人民共和过成立了，我们讨论了定位。"
    XCTAssertTrue(PressayDictionaryObservation.analyze(original: original, current: "记录：").isLargeModify)
    XCTAssertFalse(PressayDictionaryObservation.analyze(original: original, current: "记录：今天中国人民共和国成立了，我们讨论了定位。").isLargeModify)
    XCTAssertTrue(PressayDictionaryObservation.analyze(original: original, current: "完全另写了一段与原来毫无关系的文字并且更长一些以避开长度判据。").isLargeModify)
  }

  /// RFC 7636 Appendix B's S256 vector; the secret length must fall within the server-side range `^[A-Za-z0-9_-]{43}$`.
  func test_浏览器登录密钥遵循PkceS256() throws {
    XCTAssertEqual(
      BrowserSignInSecrets.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    )
    let first = try BrowserSignInSecrets.make()
    let second = try BrowserSignInSecrets.make()
    for secret in [first.verifier, first.flowId, first.challenge] {
      XCTAssertNotNil(secret.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression))
    }
    XCTAssertEqual(first.challenge, BrowserSignInSecrets.challenge(for: first.verifier))
    XCTAssertNotEqual(first.verifier, first.flowId)
    XCTAssertNotEqual(first, second)
  }

  func test_终态保留首次按键时间且缺失时不补造() {
    let at = "2026-12-24T04:00:00Z"
    let body = PressayWirePayloads.runTerminal(
      eventId: "run-id", name: "run_empty", clientVersion: "1.8.0", mode: "dictation", startKeyPressedAt: at
    )
    XCTAssertEqual(body["startKeyPressedAt"] as? String, at)
    let legacy = PressayWirePayloads.runTerminal(
      eventId: "run-id", name: "run_empty", clientVersion: "1.8.0", mode: "dictation"
    )
    XCTAssertNil(legacy["startKeyPressedAt"])
  }

  func test_失败时上报原因而成功时省略该字段() {
    let failed = PressayWirePayloads.runTerminal(
      eventId: "run-id", name: "run_failed", clientVersion: "1.0",
      mode: "dictation", reason: "network_unavailable"
    )
    let success = PressayWirePayloads.runTerminal(
      eventId: "run-id", name: "run_editable_inserted", clientVersion: "1.0", mode: "dictation"
    )
    XCTAssertEqual(failed["reason"] as? String, "network_unavailable")
    XCTAssertNil(success["reason"])
    // The product mode is only reported in the translation run; wire `mode` is still a dictation.
    XCTAssertNil(success["productMode"])
    let translated = PressayWirePayloads.runTerminal(
      eventId: "run-id", name: "run_editable_inserted", clientVersion: "1.0", mode: "dictation", productMode: "translation"
    )
    XCTAssertEqual(translated["mode"] as? String, "dictation")
    XCTAssertEqual(translated["productMode"] as? String, "translation")
    XCTAssertNil(translated["dictationObservation"])
  }

  func test_终态携带服务器身份无需成功结果() {
    let id = "00112233-4455-4677-8899-aabbccddeeff"
    for name in ["run_editable_inserted", "run_failed", "run_cancelled", "run_empty"] {
      let body = PressayWirePayloads.runTerminal(
        eventId: "local", name: name, clientVersion: "1", mode: "dictation", serverRunId: id
      )
      XCTAssertEqual(body["serverRunId"] as? String, id)
      XCTAssertEqual(body["eventId"] as? String, "local")
    }
    let missing = PressayWirePayloads.runTerminal(
      eventId: "local", name: "run_failed", clientVersion: "1", mode: "dictation"
    )
    XCTAssertTrue(missing["serverRunId"] is NSNull)
  }

  func test_iOS录制样本与生产序列化器输出一致() throws {
    let root = contractFixtures.appendingPathComponent("recorded-samples/ios-keyboard")
    let fixtureNames = try Set(FileManager.default.contentsOfDirectory(atPath: root.path)
      .filter { $0.hasSuffix(".json") })
    let supported: Set<String> = ["dictionary-candidates.json", "events-direct-delivery.json", "events-audio-encoding-failed.json"]
    XCTAssertEqual(fixtureNames, supported, "fixture 与 iOS serializer case 必须双向穷尽")

    for name in fixtureNames.sorted() {
      let sample = try jsonObject(at: root.appendingPathComponent(name))
      guard let expected = sample["body"] as? [String: Any] else {
        return XCTFail("\(name) 缺少 body")
      }
      let actual: [String: Any]
      switch name {
      case "events-direct-delivery.json", "events-audio-encoding-failed.json":
        actual = PressayWirePayloads.runTerminal(
          eventId: try string("eventId", in: expected),
          name: try string("name", in: expected),
          clientVersion: try string("clientVersion", in: expected),
          mode: try string("mode", in: expected),
          reason: expected["reason"] as? String
        )
      case "dictionary-candidates.json":
        let before = expected["before"] as? [String: Any] ?? [:]
        let after = expected["after"] as? [String: Any] ?? [:]
        actual = PressayWirePayloads.dictionaryCandidates(
          requestId: try string("requestId", in: expected),
          insertedText: try string("insertedText", in: expected),
          fullFieldBefore: try string("fullFieldContent", in: before),
          fullFieldAfter: try string("fullFieldContent", in: after)
        )
      default:
        return XCTFail("没有 serializer case：\(name)")
      }
      XCTAssertTrue(NSDictionary(dictionary: actual).isEqual(to: expected), name)
    }
  }

  func test_最近一次口述可撤销_撤销后可重做_重做后可再撤销() {
    var undo = PressayDictationUndo()
    XCTAssertNil(undo.edit)
    undo.recorded("你好世界")
    XCTAssertEqual(undo.edit, "undo")
    XCTAssertEqual(undo.undo(before: "前文。你好世界", selected: nil), PressayUndoStep(delete: 4, write: ""))
    XCTAssertEqual(undo.edit, "redo")
    XCTAssertEqual(undo.redo(before: "前文。", selected: ""), PressayUndoStep(delete: 0, write: "你好世界"))
    XCTAssertEqual(undo.edit, "undo")
    XCTAssertEqual(undo.undo(before: "前文。你好世界", selected: nil), PressayUndoStep(delete: 4, write: ""))
  }

  func test_指令改写后撤销放回原文_重做再写回结果() {
    var undo = PressayDictationUndo()
    undo.recorded("Meet at nine.", removed: "九点集合。")
    XCTAssertEqual(undo.undo(before: "前文\nMeet at nine.", selected: nil), PressayUndoStep(delete: 13, write: "九点集合。"))
    XCTAssertEqual(undo.edit, "redo")
    XCTAssertEqual(undo.redo(before: "前文\n九点集合。", selected: nil), PressayUndoStep(delete: 5, write: "Meet at nine."))
    XCTAssertEqual(undo.edit, "undo")
    // The material edited after undo: redo leaves the host alone.
    _ = undo.undo(before: "前文\nMeet at nine.", selected: nil)
    XCTAssertNil(undo.redo(before: "前文\n九点集合！", selected: nil))
    XCTAssertNil(undo.edit)
  }

  func test_撤销按字形计数_表情只退格一次() {
    var undo = PressayDictationUndo()
    undo.recorded("好👍🏽")
    XCTAssertEqual(undo.undo(before: "好👍🏽", selected: nil), PressayUndoStep(delete: 2, write: ""))
  }

  func test_宿主改动或有选区时撤销重做都不动宿主并收起按键() {
    var undo = PressayDictationUndo()
    undo.recorded("你好世界")
    XCTAssertNil(undo.undo(before: "你好世界！", selected: nil))
    XCTAssertNil(undo.edit)

    undo.recorded("你好世界")
    XCTAssertNil(undo.undo(before: "你好世界", selected: "世界"))
    XCTAssertNil(undo.edit)

    undo.recorded("你好世界")
    _ = undo.undo(before: "前文。你好世界", selected: nil)
    XCTAssertNil(undo.redo(before: "前文。改了", selected: nil))
    XCTAssertNil(undo.edit)
  }

  func test_宿主改写了换行仍可撤销_按宿主实际长度删除_放回的原文按倍数还原换行() {
    var undo = PressayDictationUndo()
    let material = "一。\n\n\n\n二。"
    undo.recorded("One.\n\nTwo.", removed: material)
    let host = "前文。\nOne.\n\n\n\nTwo."
    XCTAssertEqual(
      undo.undo(before: host, selected: nil),
      PressayUndoStep(delete: "One.\n\n\n\nTwo.".count, write: "一。\n\n二。")
    )
    XCTAssertEqual(
      undo.redo(before: "前文。\n" + material, selected: nil),
      PressayUndoStep(delete: material.count, write: "One.\n\nTwo.")
    )
  }

  func test_文字不同或写入以文字结尾而光标前多出空白时不撤销() {
    var undo = PressayDictationUndo()
    undo.recorded("第一段。\n\n第二段。")
    XCTAssertNil(undo.undo(before: "第一段。\n\n第三段。", selected: nil))
    undo.recorded("你好世界")
    XCTAssertNil(undo.undo(before: "你好世界\n", selected: nil))
    XCTAssertEqual(PressayDictationUndo.landed(host: "word  hello ", written: " hello "), 7)
    XCTAssertEqual(PressayDictationUndo.breakScale(held: "a\n\nb\n\n\nc", written: "a\nb\nc"), 1)
    XCTAssertEqual(PressayDictationUndo.unscaled("a\n\nb\n\n\nc", scale: 2), "a\nb\n\n\nc")
  }

  func test_新口述替换旧口述_清空后无可撤销() {
    var undo = PressayDictationUndo()
    undo.recorded("第一段")
    undo.recorded("第二段")
    XCTAssertNil(undo.undo(before: "第一段", selected: nil))
    undo.recorded("第三段")
    XCTAssertTrue(undo.clear())
    XCTAssertNil(undo.edit)
    XCTAssertFalse(undo.clear())
  }

  private var contractFixtures: URL {
    let testDirectory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    return URL(fileURLWithPath: "../../../../packages/contracts/fixtures", isDirectory: true, relativeTo: testDirectory)
  }

  private func jsonObject(at url: URL) throws -> [String: Any] {
    let value = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
    guard let object = value as? [String: Any] else { throw CocoaError(.propertyListReadCorrupt) }
    return object
  }

  private func string(_ key: String, in object: [String: Any]) throws -> String {
    guard let value = object[key] as? String else { throw CocoaError(.propertyListReadCorrupt) }
    return value
  }
}

private func historyFixture(_ id: String, _ text: String, _ createdAt: String) -> [String: Any] {
  ["id": id, "status": "closed", "text": text, "createdAt": createdAt,
   "appName": NSNull(), "detectedLanguage": NSNull(), "durationMs": 1000, "wordCount": 1]
}
