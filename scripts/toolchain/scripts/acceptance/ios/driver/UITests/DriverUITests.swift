import XCTest
import Network

/// Long-running driver: listens on device port 8100, one JSON command per line, one JSON reply per
/// line. The Mac reaches it through an iproxy forward. Coordinates are normalised (0–1) to the
/// window of the application a command names.
final class DriverUITests: XCTestCase {
  override func setUp() { continueAfterFailure = true }

  func testServe() throws {
    let listener = try NWListener(using: .tcp, on: 8100)
    listener.newConnectionHandler = { [weak self] connection in
      connection.start(queue: .global())
      self?.receive(connection, buffer: Data())
    }
    listener.start(queue: .global())
    // Serve until the runner is terminated from outside.
    while true { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) ; drain() }
  }

  private var pending: [(NWConnection, [String: Any])] = []
  private let lock = NSLock()

  private func receive(_ connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
      guard let self else { return }
      var buffer = buffer
      if let data { buffer.append(data) }
      while let newline = buffer.firstIndex(of: 0x0A) {
        let line = buffer.subdata(in: buffer.startIndex..<newline)
        buffer.removeSubrange(buffer.startIndex...newline)
        if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
          self.lock.lock(); self.pending.append((connection, object)); self.lock.unlock()
        }
      }
      if done || error != nil { connection.cancel(); return }
      self.receive(connection, buffer: buffer)
    }
  }

  /// XCUITest calls must run on the test main thread.
  private func drain() {
    lock.lock(); let batch = pending; pending.removeAll(); lock.unlock()
    for (connection, command) in batch {
      let reply = handle(command)
      var data = (try? JSONSerialization.data(withJSONObject: reply)) ?? Data("{}".utf8)
      data.append(0x0A)
      connection.send(content: data, completion: .contentProcessed { _ in })
    }
  }

  private func app(_ command: [String: Any]) -> XCUIApplication {
    XCUIApplication(bundleIdentifier: command["app"] as? String ?? "com.apple.mobilenotes")
  }

  private func handle(_ command: [String: Any]) -> [String: Any] {
    let op = command["op"] as? String ?? ""
    let target = app(command)
    switch op {
    case "ping": return ["ok": true]
    case "activate": target.activate(); return ["ok": true, "state": target.state.rawValue]
    case "terminate": target.terminate(); return ["ok": true, "state": target.state.rawValue]
    case "state": return ["ok": true, "state": target.state.rawValue]
    case "home": XCUIDevice.shared.press(.home); return ["ok": true]
    case "tap":
      // Tap by accessibility label: buttons first, then any element.
      let label = command["label"] as? String ?? ""
      let predicate = NSPredicate(format: "label == %@", label)
      for query in [target.buttons.matching(predicate), target.descendants(matching: .any).matching(predicate)] {
        let element = query.firstMatch
        if element.waitForExistence(timeout: (command["timeout"] as? Double) ?? 3) {
          element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
          return ["ok": true]
        }
      }
      return ["ok": false, "error": "not found: \(label)"]
    case "exists":
      let label = command["label"] as? String ?? ""
      let found = target.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
        .waitForExistence(timeout: (command["timeout"] as? Double) ?? 1)
      return ["ok": true, "exists": found]
    case "tapxy", "press":
      // Normalised coordinates relative to the target application window.
      let point = target.coordinate(withNormalizedOffset: CGVector(dx: command["x"] as? Double ?? 0.5, dy: command["y"] as? Double ?? 0.5))
      if op == "press" { point.press(forDuration: command["seconds"] as? Double ?? 1) } else { point.tap() }
      return ["ok": true]
    case "doubletap":
      target.coordinate(withNormalizedOffset: CGVector(dx: command["x"] as? Double ?? 0.5, dy: command["y"] as? Double ?? 0.5)).doubleTap()
      return ["ok": true]
    case "drag":
      let from = target.coordinate(withNormalizedOffset: CGVector(dx: command["x"] as? Double ?? 0.5, dy: command["y"] as? Double ?? 0.5))
      let to = target.coordinate(withNormalizedOffset: CGVector(dx: command["x2"] as? Double ?? 0.5, dy: command["y2"] as? Double ?? 0.5))
      from.press(forDuration: command["hold"] as? Double ?? 0.05, thenDragTo: to, withVelocity: .init(command["velocity"] as? Double ?? 800), thenHoldForDuration: command["holdEnd"] as? Double ?? 0)
      return ["ok": true]
    case "dragshot":
      // Same as drag, with a screenshot taken from a background thread `after` seconds into the
      // gesture, to capture panels that exist only while a finger is down.
      let from = target.coordinate(withNormalizedOffset: CGVector(dx: command["x"] as? Double ?? 0.5, dy: command["y"] as? Double ?? 0.5))
      let to = target.coordinate(withNormalizedOffset: CGVector(dx: command["x2"] as? Double ?? 0.5, dy: command["y2"] as? Double ?? 0.5))
      var png = Data(); let sem = DispatchSemaphore(value: 0)
      DispatchQueue.global().asyncAfter(deadline: .now() + (command["after"] as? Double ?? 1.5)) { png = XCUIScreen.main.screenshot().pngRepresentation; sem.signal() }
      from.press(forDuration: command["hold"] as? Double ?? 0.05, thenDragTo: to, withVelocity: .init(command["velocity"] as? Double ?? 800), thenHoldForDuration: command["holdEnd"] as? Double ?? 0)
      _ = sem.wait(timeout: .now() + 5)
      return ["ok": true, "png": png.base64EncodedString()]
    case "text":
      // Read the body: value of the first text view or text field.
      for query in [target.textViews, target.textFields] {
        let element = query.firstMatch
        if element.exists { return ["ok": true, "value": (element.value as? String) ?? ""] }
      }
      return ["ok": false, "error": "no text element"]
    case "labels":
      // List button labels (bounded); used to confirm which keyboard surface is showing.
      let buttons = target.buttons.allElementsBoundByIndex.prefix(command["max"] as? Int ?? 40)
      return ["ok": true, "labels": buttons.map { $0.label }]
    case "type":
      // Type into the current focus; optionally tap a field by label first.
      if let label = command["label"] as? String {
        let field = target.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR placeholderValue == %@", label, label)).firstMatch
        guard field.waitForExistence(timeout: 3) else { return ["ok": false, "error": "not found: \(label)"] }
        field.tap()
      }
      target.typeText(command["value"] as? String ?? "")
      return ["ok": true]
    case "settext":
      // Tap a field (by label or placeholder), clear it, then type. Without a keyboard nothing is
      // typed, because typing with no keyboard crashes the runner.
      let label = command["label"] as? String ?? ""
      let field = target.descendants(matching: .any).matching(NSPredicate(format: "(elementType == 49 OR elementType == 50 OR elementType == 52 OR elementType == 45) AND (label == %@ OR placeholderValue == %@)", label, label)).firstMatch
      guard field.waitForExistence(timeout: 3) else { return ["ok": false, "error": "not found: \(label)"] }
      field.tap()
      Thread.sleep(forTimeInterval: (command["settle"] as? Double) ?? 2.0)
      guard XCUIApplication(bundleIdentifier: "com.apple.springboard").exists, target.keyboards.firstMatch.waitForExistence(timeout: 3) || (field.value(forKey: "hasKeyboardFocus") as? Bool ?? false) else { return ["ok": false, "error": "no keyboard"] }
      let old = (field.value as? String) ?? ""
      if !old.isEmpty && old != field.placeholderValue { field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count)) }
      for ch in (command["value"] as? String ?? "") { field.typeText(String(ch)); Thread.sleep(forTimeInterval: 0.08) }
      return ["ok": true, "value": (field.value as? String) ?? ""]
    case "lockbtn":
      XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton")); return ["ok": true]
    case "find":
      // List elements matching a predicate (type, label, value, frame); keep the predicate narrow.
      let predicate = NSPredicate(format: command["predicate"] as? String ?? "label != ''")
      let els = target.descendants(matching: .any).matching(predicate).allElementsBoundByIndex.prefix(command["max"] as? Int ?? 20)
      return ["ok": true, "els": els.map { e in ["t": e.elementType.rawValue, "l": e.label, "v": (e.value as? String) ?? "", "f": [e.frame.minX, e.frame.minY, e.frame.width, e.frame.height], "en": e.isEnabled, "sel": e.isSelected] as [String: Any] }]
    case "shot":
      // Full-screen screenshot as base64 PNG.
      let png = XCUIScreen.main.screenshot().pngRepresentation
      return ["ok": true, "png": png.base64EncodedString()]
    case "tree":
      return ["ok": true, "tree": String(target.debugDescription.prefix(command["max"] as? Int ?? 20000))]
    default: return ["ok": false, "error": "unknown op \(op)"]
    }
  }
}
