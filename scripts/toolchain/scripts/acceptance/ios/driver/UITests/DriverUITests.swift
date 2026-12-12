import XCTest
import Network
import UIKit
import ObjectiveC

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

  private func point(_ target: XCUIApplication, _ command: [String: Any], _ x: String, _ y: String) -> XCUICoordinate {
    target.coordinate(withNormalizedOffset: CGVector(dx: command[x] as? Double ?? 0.5, dy: command[y] as? Double ?? 0.5))
  }

  /// Walks one snapshot in memory, in screen order: elements of the listed types (all types when none
  /// are listed) that carry a label or a value and lie at or below `minY` (0–1 of the window height).
  private func collect(_ root: XCUIElementSnapshot, _ command: [String: Any]) -> [[String: Any]] {
    let types = Set(((command["types"] as? [Int]) ?? []).map { UInt($0) })
    let minY = root.frame.height * CGFloat(command["minY"] as? Double ?? 0)
    let limit = command["max"] as? Int ?? 200
    var found: [[String: Any]] = []
    var stack: [XCUIElementSnapshot] = [root]
    while let node = stack.popLast(), found.count < limit {
      stack.append(contentsOf: node.children.reversed())
      let value = (node.value as? String) ?? ""
      guard types.isEmpty || types.contains(node.elementType.rawValue) else { continue }
      guard !(node.label.isEmpty && value.isEmpty), node.frame.midY >= minY else { continue }
      found.append(["t": node.elementType.rawValue, "l": node.label, "v": value, "p": node.placeholderValue ?? "", "f": [node.frame.minX, node.frame.minY, node.frame.width, node.frame.height], "en": node.isEnabled, "sel": node.isSelected])
    }
    return found
  }

  /// One finger: down at `from`, held `press` seconds, moved to `to` over `slide` seconds, held
  /// `holdEnd` more and lifted, through XCTest's event synthesiser, which returns at once. Returns a
  /// function that tells whether the gesture has ended, or nil when the private classes are missing.
  private func synthesizeTouch(_ target: XCUIApplication, from: CGPoint, to: CGPoint, press: Double, slide: Double, holdEnd: Double) -> (() -> Bool)? {
    func method<T>(_ object: AnyObject, _ name: String, _ type: T.Type) -> T? {
      guard let found = class_getInstanceMethod(object_getClass(object), NSSelectorFromString(name)) else { return nil }
      return unsafeBitCast(method_getImplementation(found), to: type)
    }
    typealias InitPath = @convention(c) (AnyObject, Selector, CGPoint, Double) -> AnyObject
    typealias Move = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void
    typealias Lift = @convention(c) (AnyObject, Selector, Double) -> Void
    typealias InitRecord = @convention(c) (AnyObject, Selector, NSString, Int) -> AnyObject
    typealias Add = @convention(c) (AnyObject, Selector, AnyObject) -> Void
    typealias Completion = @convention(block) (Bool, NSError?) -> Void
    typealias Synthesize = @convention(c) (AnyObject, Selector, AnyObject, Completion) -> Void
    guard let pathClass = NSClassFromString("XCPointerEventPath") as? NSObject.Type,
          let recordClass = NSClassFromString("XCSynthesizedEventRecord") as? NSObject.Type,
          let synthesizer = eventSynthesizer() else { return nil }
    let blankPath = pathClass.perform(NSSelectorFromString("alloc")).takeUnretainedValue()
    guard let initPath = method(blankPath, "initForTouchAtPoint:offset:", InitPath.self) else { return nil }
    let path = initPath(blankPath, NSSelectorFromString("initForTouchAtPoint:offset:"), from, 0)
    guard let move = method(path, "moveToPoint:atOffset:", Move.self),
          let lift = method(path, "liftUpAtOffset:", Lift.self) else { return nil }
    move(path, NSSelectorFromString("moveToPoint:atOffset:"), from, press)
    if slide > 0 { move(path, NSSelectorFromString("moveToPoint:atOffset:"), to, press + slide) }
    lift(path, NSSelectorFromString("liftUpAtOffset:"), press + slide + holdEnd)
    let orientation = interfaceOrientation(target)
    let blankRecord = recordClass.perform(NSSelectorFromString("alloc")).takeUnretainedValue()
    guard let initRecord = method(blankRecord, "initWithName:interfaceOrientation:", InitRecord.self) else { return nil }
    let record = initRecord(blankRecord, NSSelectorFromString("initWithName:interfaceOrientation:"), "hold" as NSString, orientation)
    guard let add = method(record, "addPointerEventPath:", Add.self),
          let synthesize = method(synthesizer, "synthesizeEvent:completion:", Synthesize.self) else { return nil }
    add(record, NSSelectorFromString("addPointerEventPath:"), path)
    let state = NSLock(); var done = false
    // A stored block: the synthesiser keeps it past the call, which a closure literal must not do.
    let completion: Completion = { _, _ in state.lock(); done = true; state.unlock() }
    synthesize(synthesizer, NSSelectorFromString("synthesizeEvent:completion:"), record, completion)
    return { state.lock(); defer { state.unlock() }; return done }
  }

  private func eventSynthesizer() -> AnyObject? {
    let device = XCUIDevice.shared
    let selector = NSSelectorFromString("eventSynthesizer")
    guard device.responds(to: selector) else { return nil }
    return device.perform(selector)?.takeUnretainedValue()
  }

  /// UIInterfaceOrientation of the application, which the synthesiser needs to place the points.
  private func interfaceOrientation(_ target: XCUIApplication) -> Int {
    typealias Getter = @convention(c) (AnyObject, Selector) -> Int
    let selector = NSSelectorFromString("interfaceOrientation")
    if let found = class_getInstanceMethod(object_getClass(target), selector) {
      let value = unsafeBitCast(method_getImplementation(found), to: Getter.self)(target, selector)
      if (1...4).contains(value) { return value }
    }
    return 1
  }

  private func handle(_ command: [String: Any]) -> [String: Any] {
    let op = command["op"] as? String ?? ""
    let target = app(command)
    switch op {
    case "ping": return ["ok": true]
    case "synthinfo":
      let synthesizer = eventSynthesizer()
      return ["ok": true, "synthesizer": synthesizer.map { String(describing: type(of: $0)) } ?? "",
              "synthesize": synthesizer.map { class_getInstanceMethod(object_getClass($0), NSSelectorFromString("synthesizeEvent:completion:")) != nil } ?? false,
              "path": NSClassFromString("XCPointerEventPath") != nil, "record": NSClassFromString("XCSynthesizedEventRecord") != nil,
              "orientation": interfaceOrientation(target)]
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
    case "scan":
      // One snapshot of the application, walked in memory: a single round trip however many
      // elements there are. `window` is the application frame the element frames are relative to.
      guard let root = try? target.snapshot() else { return ["ok": false, "error": "no snapshot"] }
      return ["ok": true, "window": [root.frame.width, root.frame.height], "els": collect(root, command)]
    case "hold":
      // Press at a point and keep the finger down for `seconds`; with x2/y2, then drag there and keep
      // it down `holdEnd` more seconds before lifting. `after` seconds into the gesture the driver
      // reads what is on screen (the same list as scan, and a screenshot with `shot`): panels that
      // exist only while a finger is down. The touch is synthesised asynchronously so that the read
      // runs on this thread: XCUITest snapshots and screenshots from another thread raise
      // "Current context must not be nil" and end the runner.
      let seconds = command["seconds"] as? Double ?? 1
      let after = command["after"] as? Double ?? seconds * 0.8
      let from = point(target, command, "x", "y").screenPoint
      let sliding = command["x2"] != nil || command["y2"] != nil
      let to = sliding ? point(target, command, "x2", "y2").screenPoint : from
      let velocity = max(command["velocity"] as? Double ?? 500, 1)
      let holdEnd = sliding ? command["holdEnd"] as? Double ?? 1 : 0
      let slide = sliding ? Double(hypot(to.x - from.x, to.y - from.y)) / velocity : 0
      guard let finished = synthesizeTouch(target, from: from, to: to, press: seconds, slide: slide, holdEnd: holdEnd) else {
        return ["ok": false, "error": "event synthesis is unavailable in this XCTest"]
      }
      let readAt = Date().addingTimeInterval(after)
      while Date() < readAt { RunLoop.current.run(until: min(readAt, Date().addingTimeInterval(0.02))) }
      var seen: [[String: Any]] = []; var window: [CGFloat] = []; var png = Data()
      if command["shot"] as? Bool ?? false { png = XCUIScreen.main.screenshot().pngRepresentation }
      if command["read"] as? Bool ?? true, let root = try? target.snapshot() {
        window = [root.frame.width, root.frame.height]
        seen = collect(root, command)
      }
      let deadline = Date().addingTimeInterval(seconds + slide + holdEnd + 10)
      while !finished(), Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
      return ["ok": finished(), "window": window, "els": seen, "png": png.base64EncodedString()]
    case "key":
      // A hardware-keyboard key with modifiers, sent `count` times: arrow keys and shortcuts such as
      // select all and paste. `key` is a name from the table or the character itself.
      let names = ["left": XCUIKeyboardKey.leftArrow.rawValue, "right": XCUIKeyboardKey.rightArrow.rawValue, "up": XCUIKeyboardKey.upArrow.rawValue, "down": XCUIKeyboardKey.downArrow.rawValue, "delete": XCUIKeyboardKey.delete.rawValue]
      var flags: XCUIElement.KeyModifierFlags = []
      for name in (command["modifiers"] as? [String]) ?? [] {
        if name == "command" { flags.insert(.command) } else if name == "shift" { flags.insert(.shift) } else if name == "option" { flags.insert(.option) }
      }
      let key = command["key"] as? String ?? ""
      for _ in 0..<(command["count"] as? Int ?? 1) { target.typeKey(names[key] ?? key, modifierFlags: flags) }
      return ["ok": true]
    case "pasteboard":
      // Text of the general pasteboard. Only the application in front may read it, so the runner
      // comes to the front, reads, and hands the screen back to `app`. The read blocks while iOS asks
      // whether to allow the paste, so it runs on a background thread and the prompt is answered here.
      let runner = XCUIApplication(bundleIdentifier: Bundle.main.bundleIdentifier ?? "")
      runner.activate()
      Thread.sleep(forTimeInterval: 1.0)
      var text: String? = nil
      let sem = DispatchSemaphore(value: 0)
      DispatchQueue.global().async { text = UIPasteboard.general.string; sem.signal() }
      let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons[command["allow"] as? String ?? "允许粘贴"]
      if allow.waitForExistence(timeout: 2) { allow.tap() }
      let finished = sem.wait(timeout: .now() + 5) == .success
      if command["app"] != nil { target.activate() }
      guard finished else { return ["ok": false, "error": "pasteboard read did not return"] }
      return ["ok": true, "value": text ?? ""]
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
