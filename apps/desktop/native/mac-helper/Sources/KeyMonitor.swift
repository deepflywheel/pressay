import AppKit
import Foundation

/// Global button monitoring.
///
/// The `globalShortcut` of Electron cannot register modifier keys like Fn, and it cannot detect "press / release" events.
/// Time difference, and Pressay's hold-to-speak interaction is precisely based on these two events.
/// So here, we directly use CGEventTap to monitor keyDown/keyUp/flagsChanged events.
///
/// ## Three invariants
///
/// **1. tap exclusive thread.** The callback for the event tap is located in the critical path of the system's keyboard, hanging on this path.
/// Thread, its worst latency is the worst lag of the entire system input. 0.4.1 Place it together with AX calls in the same main
/// On runloop, the default message timeout for AX is in seconds—when the target application freezes, the entire system stops responding.
/// On macOS, tap can be disabled silently after a timeout. The watchdog function is triggered after two seconds to handle situations that shouldn't occur. The watchdog function is not for fixing issues, but rather for dealing with accidents that might happen.
/// Currently, tap runs on its own thread and runloop, and immediately returns after determining whether it is currently bound.
/// The host pointer is observed by an independent listen-only tap, and does not enter this active filter that may swallow shortcut keys.
///
/// **2. Preserve the host selection.** Delay ordinary key-downs that could start a shortcut until
/// the next input resolves the prefix. Pass inert modifiers through without changing their flags.
///
/// **3. Only report the binding key.** The pending additional key is only set as an opaque sentry to prevent false triggering; only the user
/// Report the key names that are allowed to be bound temporarily only when the shortcut recording is started, and retract them immediately after the recording ends.
final class KeyMonitor {
  static let shared = KeyMonitor()
  private static let otherKeySentinel = "__PressayOtherKey__"

  private var eventTap: CFMachPort?
  private var runLoopSource: CFRunLoopSource?
  private var tapRunLoop: CFRunLoop?
  private var thread: Thread?
  private var watchdog: Timer?
  /// The intention of whether the main process should monitor is different from whether the tap is installed.
  /// Tap is assembled asynchronously on a dedicated thread, and stop may potentially run before install; without this intention bit,
  /// That installation will permanently install a tap that no one wants in the system.
  private var wantsRunning = false

  /// Keys involved in the current binding; only they and Escape will be reported with the actual key names during standby periods.
  private var boundKeys: Set<String> = []
  /// The general side keys have been expanded by the main process; each complete physical candidate is retained for precise matching during the hot path.
  private var capturedBindings: [Set<String>] = []
  /// During shortcut key recording, all bindable keys are temporarily reported; it resumes when the recording ends.
  private var captureMode = false
  /// When the direct observation window is open, Return/KeypadEnter reports the actual key names; otherwise, they act as opaque sentinels.
  private var observeReturn = false

  /// Current key name collection. Broadcasted upwards only when changing to avoid flooding during long presses.
  private var pressedKeys: Set<String> = []
  /// The unbound key is only retained in the helper; only one opaque sentinel is reported across processes.
  private var otherPressedKeyCodes: Set<Int64> = []
  /// Recorded physical keys pressed and the first press time (in systemUptime seconds), used to eliminate residual keys based on duration.
  /// The register is cleared only on keyUp; once keyUp does not reach tap, the key remains "pressed" forever, and every subsequent binding is rejected.
  private var heldSince: [Int64: TimeInterval] = [:]
  /// The last event swallowed up during the formation of the complete shortcut, and its release must also be swallowed up.
  private var swallowedKeyCodes: Set<Int64> = []
  private var pendingPrefix: [(code: Int64, event: CGEvent)] = []
  /// After the just-swallowed Fn is released, macOS will send out a pair of 🌐 (179) keys; they are part of the same press and are waiting to be swallowed together.
  private var globeFollowUpPending = false
  private var lastBroadcast: Set<String> = []
  /// Button snapshot and exit for elimination diagnostics; self-test replaced with collector, assertion reporting order without writing to stdout.
  private var emitMessage: ([String: Any]) -> Void = HelperProtocol.emit

  /// A small amount of configuration that is read/written across threads is protected by a single lock; the read-only state during hot paths can be ignored due to low lock contention.
  private let lock = NSLock()

  private init() {}

  var isRunning: Bool { eventTap != nil }

  /// Update the reporting allowlist when the binding changes; other keys (including irrelevant modifier keys) only form opaque sentinels.
  func setBindings(_ bindings: [[String]]) {
    let physicalBindings = bindings.map { Set($0.flatMap { physicalSides(of: $0) }) }
    let expanded = Set(physicalBindings.flatMap { $0 })
    lock.lock()
    capturedBindings = physicalBindings
    boundKeys = expanded
    lock.unlock()
    resetPressedKeys()
  }

  private func physicalSides(of key: String) -> [String] {
    switch key {
    case "Command": return ["LeftCommand", "RightCommand"]
    case "Shift": return ["LeftShift", "RightShift"]
    case "Control": return ["LeftControl", "RightControl"]
    case "Option": return ["LeftOption", "RightOption"]
    default: return [key]
    }
  }

  /// Observation Window: Makes Enter visible only when the window is open, and reverts to the sentinel mode when the window closes.
  func setReturnObservation(_ enabled: Bool) {
    lock.lock()
    observeReturn = enabled
    lock.unlock()
  }

  private func isReturnKey(_ name: String) -> Bool {
    name == "Return" || name == "KeypadEnter"
  }

  /// Recording mode: The user actively requests to capture a new binding, during which all available keys are reported.
  func setCaptureMode(_ enabled: Bool) {
    lock.lock()
    captureMode = enabled
    lock.unlock()
    resetPressedKeys()
  }

  /**
    The return value must be equal to the subsequent value of `isRunning`.

    Once the two are disconnected, the self-healing condition of the main process—"having permission but not monitoring"—will never be met.
    When the tap actually fails, the user's shortcut key input has no response, while the permission snapshot still reports everything to be normal.
    No path will be able to fix it back. So we will wait until the tap is actually installed before returning.
   */
  func start() -> Bool {
    if eventTap != nil { return true }
    // Accessibility has been granted both the ability to listen to events and send events. No longer use only those that cover a subset of listeners.
    // Input Monitoring preflight: Add a redundant threshold; whether the tap can be installed is the actual running condition.
    guard AXIsProcessTrusted() else { return false }

    lock.lock()
    wantsRunning = true
    lock.unlock()

    let installed = DispatchSemaphore(value: 0)
    // A dedicated thread with its own run loop forwards key events only,
    // Therefore, the worst-case time consumption is controllable, preventing the system from experiencing input lag across the entire system.
    let worker = Thread { [weak self] in
      guard let self else {
        installed.signal()
        return
      }
      self.tapRunLoop = CFRunLoopGetCurrent()
      let ok = self.installTap()
      installed.signal()
      guard ok else {
        HelperProtocol.emit(["type": "key-monitor", "state": "tap-create-failed"])
        return
      }
      // During assembly, the stop has already been made: remove it immediately, and never leave any unnecessary components in the system.
      if !self.isWanted() {
        self.teardownTap()
        return
      }
      HelperProtocol.emit(["type": "key-monitor", "state": "started"])
      CFRunLoopRun()
    }
    worker.name = "ai.pressay.helper.keytap"
    worker.qualityOfService = .userInteractive
    thread = worker
    worker.start()

    // The tap is a local call, which normally completes within milliseconds; a timeout only indicates that there is an abnormality in the system.
    // Return an "not started" message to the main process with a retry path, indicating no monitoring.
    if installed.wait(timeout: .now() + 2) == .timedOut || eventTap == nil {
      stop()
      return false
    }

    startWatchdog()
    return true
  }

  private func isWanted() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return wantsRunning
  }

  /// Remove the tap itself. Stop the entire process, and the worker thread only proceeds here when it detects that the intention has been revoked.
  private func teardownTap() {
    if let tap = eventTap {
      CGEvent.tapEnable(tap: tap, enable: false)
      if let source = runLoopSource, let loop = tapRunLoop {
        CFRunLoopRemoveSource(loop, source, .commonModes)
      }
      CFMachPortInvalidate(tap)
    }
    eventTap = nil
    runLoopSource = nil
  }

  private func installTap() -> Bool {
    lock.lock()
    // Pressay's global combination cannot continue to trigger the target application; all valid bindings require a filtered complete combination.
    // Last event. The individual Fn is also a complete physical candidate with only one key, and does not require a second strategy bit.
    let needsSwallow = !capturedBindings.isEmpty
    lock.unlock()

    let mask =
      (1 << CGEventType.keyDown.rawValue)
        | (1 << CGEventType.keyUp.rawValue)
        | (1 << CGEventType.flagsChanged.rawValue)

    guard
      let tap = CGEvent.tapCreate(
        // Must be intercepted at the HID layer; the session layer is already behind macOS's Fn/Globe system actions.
        // Even if the callback returns nil, the input method has already been switched.
        tap: .cghidEventTap,
        place: .headInsertEventTap,
        // Passive listening is only returned when there are no bindings; the complete shortcut keys must be isolated for normal operation.
        options: needsSwallow ? .defaultTap : .listenOnly,
        eventsOfInterest: CGEventMask(mask),
        callback: { proxy, type, event, _ in
          // Post directly downstream of this tap, before the event that disqualified the prefix.
          if KeyMonitor.shared.handle(type: type, event: event, replay: { $0.tapPostEvent(proxy) }) { return nil }
          return Unmanaged.passUnretained(event)
        },
        userInfo: nil
      )
    else { return false }

    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    eventTap = tap
    runLoopSource = source
    return true
  }

  func stop() {
    lock.lock()
    wantsRunning = false
    lock.unlock()

    watchdog?.invalidate()
    watchdog = nil
    teardownTap()
    if let loop = tapRunLoop { CFRunLoopStop(loop) }
    tapRunLoop = nil
    thread = nil
    resetPressedKeys()
    HelperProtocol.emit(["type": "key-monitor", "state": "stopped"])
  }

  /// After system sleep, user switching, and unlocking, tap may miss keyUp, causing the button state to remain stuck.
  /// The main process calls it in the resume / unlock event of powerMonitor.
  func resetPressedKeys() {
    lock.lock()
    let hadKeys = !pressedKeys.isEmpty || !otherPressedKeyCodes.isEmpty
    pressedKeys.removeAll()
    otherPressedKeyCodes.removeAll()
    heldSince.removeAll()
    swallowedKeyCodes.removeAll()
    pendingPrefix.removeAll()
    globeFollowUpPending = false
    lock.unlock()
    if hadKeys { broadcast() }
  }

  private func startWatchdog() {
    // Fallback rather than repair: The real guarantee is that the callback is fast enough to never trigger timeout disables.
    watchdog = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
      guard let tap = self?.eventTap else { return }
      if !CGEvent.tapIsEnabled(tap: tap) {
        CGEvent.tapEnable(tap: tap, enable: true)
        self?.resetPressedKeys()
        HelperProtocol.emit(["type": "key-monitor", "state": "re-enabled"])
      }
    }
  }

  /// Returning true indicates that this event belongs to Pressay and the system should be prevented from continuing processing.
  ///
  /// This function is executed on the critical path of the entire system keyboard: it only performs collection reading/writing, single judgment, or asynchronous delivery.
  /// Both serialization and IPC are handled by the asynchronous write queue of `HelperProtocol.emit`, and no other operations are allowed to wait here.
  private func handle(type: CGEventType, event: CGEvent, replay: (CGEvent) -> Void) -> Bool {
    switch type {
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
      if let tap = eventTap { CGEvent.tapEnable(tap: tap, enable: true) }
      resetPressedKeys()
      HelperProtocol.emit(["type": "key-monitor", "state": "re-enabled"])
      return false

    // Our own chord must reach the target without triggering or changing shortcut capture.
    case _ where event.getIntegerValueField(.eventSourceUserData) == CommandChord.eventTag:
      return false

    case .flagsChanged:
      let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
      guard let modifier = modifierState(keyCode: keyCode, flags: event.flags) else {
        return false
      }
      if modifier.isDown { dropStaleKeys(beforePressOf: keyCode) }
      let wasSwallowed = removeSwallowedOnRelease(keyCode: keyCode, isDown: modifier.isDown)
      if keyCode == Self.fnKeyCode { noteFnTransition(isDown: modifier.isDown, releaseSwallowed: wasSwallowed) }
      recordKey(name: modifier.name, keyCode: keyCode, isDown: modifier.isDown)
      _ = resolvePrefix(event, keyCode: keyCode, isDown: modifier.isDown, replay: replay)
      broadcast()
      let newlySwallowed = modifier.isDown && swallowIfComplete(keyCode: keyCode)
      return wasSwallowed || newlySwallowed

    case .keyDown, .keyUp:
      let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
      let isDown = type == .keyDown
      if keyCode == Self.globeKeyCode, swallowGlobeFollowUp(isDown: isDown) { return true }
      let name = KeyCodeTable.name(for: keyCode)
      if isDown { dropStaleKeys(beforePressOf: keyCode) }
      let wasSwallowed = removeSwallowedOnRelease(keyCode: keyCode, isDown: isDown)
      recordKey(name: name, keyCode: keyCode, isDown: isDown)
      let held = resolvePrefix(event, keyCode: keyCode, isDown: isDown, replay: replay)
      broadcast()
      let newlySwallowed = isDown && swallowIfComplete(keyCode: keyCode)
      let swallowed = held || wasSwallowed || newlySwallowed
      if
        isDown,
        keyCode == 48,
        event.getIntegerValueField(.keyboardEventAutorepeat) == 0,
        !swallowed
      {
        HostInputFocusObserver.shared.hostFocusNavigation()
      }
      return swallowed

    default:
      return false
    }
  }

  /// Single press/release of modifier keys without any system or application actions.
  ///
  /// These keys do not swallow even when used as binding formation events: swallowing flagsChanged at the session tap layer will cause
  /// The modifier state of WindowServer has been lost; the subsequent keyDown events no longer carry the corresponding flag.
  /// When `⌘` is bound individually, `⌘C` will degenerate into a bare `C`. Allowing them to exist is harmless (an inert event).
  /// Whether a combination constitutes a “Pressay” entity is determined by the JS-side engine based on its level of pollution. Fn is not included in this category.
  /// The Fn key is bound to system emojis/screenwriter switching, and it must be suppressed to be exclusive.
  private static let inertModifierKeyCodes: Set<Int64> = [54, 55, 56, 58, 59, 60, 61, 62]

  private static let fnKeyCode: Int64 = 63
  private static let globeKeyCode: Int64 = 179

  /// Fn triggers a new press each time it is pressed; only when it is released before the next 🌐 does the previous press take effect.
  private func noteFnTransition(isDown: Bool, releaseSwallowed: Bool) {
    lock.lock()
    globeFollowUpPending = !isDown && releaseSwallowed
    lock.unlock()
  }

  /// macOS re-sends the trigger of 🌐 (179) at the same moment as the Fn key is released, causing the system to switch the input method or display an emoji.
  /// The pair of keys pressed by Fn are considered as one press, and are swallowed without counting as other keys; when Fn is not swallowed, it passes through normally.
  private func swallowGlobeFollowUp(isDown: Bool) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard isDown else { return swallowedKeyCodes.remove(Self.globeKeyCode) != nil }
    guard globeFollowUpPending else { return false }
    globeFollowUpPending = false
    swallowedKeyCodes.insert(Self.globeKeyCode)
    return true
  }

  /// A key such as Space can replace selected text before Fn arrives. Keep only the original
  /// key-down for each live prefix key. Auto-repeat commits ordinary typing, never a later shortcut.
  private func resolvePrefix(
    _ event: CGEvent, keyCode: Int64, isDown: Bool, replay: (CGEvent) -> Void
  ) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if isDown && swallowedKeyCodes.contains(keyCode) { return true }
    if !captureMode && otherPressedKeyCodes.isEmpty && isDown {
      if capturedBindings.contains(pressedKeys) {
        for item in pendingPrefix { swallowedKeyCodes.insert(item.code) }
        pendingPrefix.removeAll()
        return false
      }
      if capturedBindings.contains(where: { pressedKeys.isStrictSubset(of: $0) }) {
        if event.type == .flagsChanged { return false }
        if event.getIntegerValueField(.keyboardEventAutorepeat) == 0,
           !pendingPrefix.contains(where: { $0.code == keyCode }),
           let saved = event.copy() {
          pendingPrefix.append((keyCode, saved))
          return true
        }
      }
    }
    // A replayed key that is still physically down must veto later shortcut matches until release.
    for item in pendingPrefix {
      if heldSince[item.code] != nil, let name = Self.physicalName(for: item.code) {
        pressedKeys.remove(name)
        otherPressedKeyCodes.insert(item.code)
      }
      replay(item.event)
    }
    pendingPrefix.removeAll()
    return false
  }

  /// The prefix is already resolved. The final non-inert event belongs to Pressay.
  private func swallowIfComplete(keyCode: Int64) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard !captureMode, otherPressedKeyCodes.isEmpty else { return false }
    guard capturedBindings.contains(pressedKeys) else { return false }
    guard !Self.inertModifierKeyCodes.contains(keyCode) else { return false }
    swallowedKeyCodes.insert(keyCode)
    return true
  }

  private func removeSwallowedOnRelease(keyCode: Int64, isDown: Bool) -> Bool {
    guard !isDown else { return false }
    lock.lock()
    defer { lock.unlock() }
    return swallowedKeyCodes.remove(keyCode) != nil
  }

  /// Keys that are held for more than this duration and are not bound to any action are considered lost as keyUp (monitored by shortcuts).
  private static let staleKeyAge: TimeInterval = 10

  /// When a new press occurs, remove any residual data first, then record this press: only compare the recorded press time, without querying the system's button status.
  /// The synthesized and remote injection keys are unreliable in the system key table (tested on November 6, 2026; after using computer-use synthesized typing, the system keeps reporting an A when pressing these keys).
  /// System queries also cannot trigger the tap callback. The modifier keys and keys within the bindings are not removed; it is better to retain them rather than cutting off the actual pressing state.
  @discardableResult
  private func dropStaleKeys(
    beforePressOf keyCode: Int64,
    now: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) -> (named: Int, other: Int) {
    var named = 0
    var other = 0
    lock.lock()
    // Automatic repetition is not a new press.
    if heldSince[keyCode] == nil {
      for (code, since) in heldSince where now - since >= Self.staleKeyAge && Self.modifierNames[code] == nil {
        let name = KeyCodeTable.name(for: code)
        if let name, boundKeys.contains(name) { continue }
        heldSince.removeValue(forKey: code)
        swallowedKeyCodes.remove(code)
        if otherPressedKeyCodes.remove(code) != nil { other += 1 }
        if let name, pressedKeys.remove(name) != nil { named += 1 }
      }
    }
    lock.unlock()
    guard named + other > 0 else { return (0, 0) }
    // Only two categories are removed: Key names that are not bound cannot leave the Helper.
    emitMessage([
      "type": "key-monitor",
      "state": "stale-keys-pruned",
      "namedCount": named,
      "otherCount": other,
    ])
    // The main process engine only returns to standby after unbinding a key and not during the "fully release" phase. First, report the actual state after elimination.
    // This time, it is determined by pressing a new sequence; otherwise, the oral key after being eliminated will still be rejected.
    broadcast()
    return (named, other)
  }

  private static func physicalName(for keyCode: Int64) -> String? {
    modifierNames[keyCode] ?? KeyCodeTable.name(for: keyCode)
  }

  private static let modifierNames: [Int64: String] = [
    63: "Fn", 54: "RightCommand", 55: "LeftCommand", 56: "LeftShift", 60: "RightShift",
    59: "LeftControl", 62: "RightControl", 58: "LeftOption", 61: "RightOption",
  ]

  /// The modifier key is only changed by its own flagsChanged event; returns the physical key name and current direction.
  private func modifierState(
    keyCode: Int64,
    flags: CGEventFlags
  ) -> (name: String, isDown: Bool)? {
    switch keyCode {
    case 63:
      return ("Fn", flags.contains(.maskSecondaryFn))
    case 54:
      return ("RightCommand", flags.rawValue & 0x00000010 != 0)
    case 55:
      return ("LeftCommand", flags.rawValue & 0x00000008 != 0)
    case 56:
      return ("LeftShift", flags.rawValue & 0x00000002 != 0)
    case 60:
      return ("RightShift", flags.rawValue & 0x00000004 != 0)
    case 59:
      return ("LeftControl", flags.rawValue & 0x00000001 != 0)
    case 62:
      return ("RightControl", flags.rawValue & 0x00002000 != 0)
    case 58:
      return ("LeftOption", flags.rawValue & 0x00000020 != 0)
    case 61:
      return ("RightOption", flags.rawValue & 0x00000040 != 0)
    default:
      return nil
    }
  }

  private func setKey(_ name: String, _ isDown: Bool) {
    lock.lock()
    if isDown { pressedKeys.insert(name) } else { pressedKeys.remove(name) }
    lock.unlock()
  }

  private func recordKey(
    name: String?,
    keyCode: Int64,
    isDown: Bool,
    at time: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) {
    lock.lock()
    if !isDown {
      // Release those that belong to physical keys, not currently in the reporting policy; observing switches and repeated events may result in records on both sides.
      if let name { pressedKeys.remove(name) }
      otherPressedKeyCodes.remove(keyCode)
      heldSince.removeValue(forKey: keyCode)
      lock.unlock()
      return
    }
    // Automatically repeat the first press time without refreshing: The remaining check is calculated based on the actual hold duration.
    if heldSince[keyCode] == nil { heldSince[keyCode] = time }
    if let name, captureMode || boundKeys.contains(name) || name == "Escape" || (observeReturn && isReturnKey(name)) {
      pressedKeys.insert(name)
    } else {
      otherPressedKeyCodes.insert(keyCode)
    }
    lock.unlock()
  }

  func selfTestKeyboardPolicy() -> [String: Any] {
    resetPressedKeys()
    // Inertial modifier key binding must be released: Ignoring flagsChanged will cause subsequent combinations (⌘C) to lose the modifier flag.
    setBindings([["LeftCommand"]])
    setKey("LeftCommand", true)
    let bareCommandPassedThrough = !swallowIfComplete(keyCode: 55)
    setKey("LeftCommand", false)

    // Dev: The modifier state of the naked Option/Shift keys must be retained, and the pressing and releasing of the Space key must be intercepted simultaneously.
    setBindings([["RightOption"], ["RightOption", "RightShift"], ["RightOption", "Space"]])
    recordKey(name: "RightOption", keyCode: 61, isDown: true)
    let bareOptionPassedThrough = !swallowIfComplete(keyCode: 61)
    recordKey(name: "RightShift", keyCode: 60, isDown: true)
    let rightOptionTranslationMatches = broadcastSnapshot() == Set(["RightOption", "RightShift"])
      && !swallowIfComplete(keyCode: 60)
    recordKey(name: "RightShift", keyCode: 60, isDown: false)
    recordKey(name: "Space", keyCode: 49, isDown: true)
    let rightOptionSpaceSwallowed = swallowIfComplete(keyCode: 49)
      && removeSwallowedOnRelease(keyCode: 49, isDown: false)
    recordKey(name: "Space", keyCode: 49, isDown: false)
    recordKey(name: "A", keyCode: 0, isDown: true)
    let rightOptionTypingPassedThrough = !swallowIfComplete(keyCode: 0)
      && broadcastSnapshot().contains(Self.otherKeySentinel)
    recordKey(name: "A", keyCode: 0, isDown: false)
    recordKey(name: "RightOption", keyCode: 61, isDown: false)
    recordKey(name: "LeftOption", keyCode: 58, isDown: true)
    let leftOptionNotBound = broadcastSnapshot() == Set([Self.otherKeySentinel])
      && !swallowIfComplete(keyCode: 58)
    resetPressedKeys()

    setBindings([["Fn"]])
    setKey("Fn", true)
    let standaloneFnSwallowed = swallowIfComplete(keyCode: 63)

    // Real device sequence: Fn pressed and suppressed → Fn released and suppressed → At the same moment, press/support 🌐 again.
    noteFnTransition(isDown: false, releaseSwallowed: removeSwallowedOnRelease(keyCode: 63, isDown: false))
    setKey("Fn", false)
    let globeFollowUpSwallowed =
      swallowGlobeFollowUp(isDown: true) && swallowGlobeFollowUp(isDown: false)
    // One press consumes a pair: no new entries are accepted. The next pair 🌐 must pass through unaltered.
    let secondGlobePassesThrough =
      !swallowGlobeFollowUp(isDown: true) && !swallowGlobeFollowUp(isDown: false)
    // When Fn is not fully bound (not swallowed), the system's 🌐 actions remain unchanged.
    setBindings([["Fn", "Space"]])
    noteFnTransition(isDown: true, releaseSwallowed: false)
    noteFnTransition(isDown: false, releaseSwallowed: removeSwallowedOnRelease(keyCode: 63, isDown: false))
    let unswallowedFnGlobePassesThrough =
      !swallowGlobeFollowUp(isDown: true) && !swallowGlobeFollowUp(isDown: false)
    setBindings([["Fn"]])
    setKey("Fn", true)

    lock.lock()
    otherPressedKeyCodes.insert(0)
    lock.unlock()
    let withOther = broadcastSnapshot()
    let extraKeyRejects = !swallowIfComplete(keyCode: 0)

    lock.lock()
    otherPressedKeyCodes.removeAll()
    pressedKeys.insert("Escape")
    lock.unlock()
    let withEscape = broadcastSnapshot()
    lock.lock()
    pressedKeys.removeAll()
    otherPressedKeyCodes.removeAll()
    swallowedKeyCodes.removeAll()
    lock.unlock()

    // Press Enter to immediately close the dictionary observation; release and repeat the event may occur after the switch.
    // Cover both cases where the device is turned on during observation, and those where the combination is not masked by clearing all buttons.
    func releaseAcrossObservationChange(name: String, keyCode: Int64) -> Bool {
      for observedAtPress in [false, true] {
        for repeatsAfterChange in [false, true] {
          setBindings([["LeftCommand"]])
          setReturnObservation(observedAtPress)
          recordKey(name: name, keyCode: keyCode, isDown: true)
          recordKey(name: "A", keyCode: 0, isDown: true)
          setReturnObservation(!observedAtPress)
          if repeatsAfterChange { recordKey(name: name, keyCode: keyCode, isDown: true) }
          recordKey(name: name, keyCode: keyCode, isDown: false)
          let otherKeyStillHeld = broadcastSnapshot() == Set([Self.otherKeySentinel])
          recordKey(name: "A", keyCode: 0, isDown: false)
          let released = broadcastSnapshot().isEmpty
          recordKey(name: "LeftCommand", keyCode: 55, isDown: true)
          let shortcutMatches = broadcastSnapshot() == Set(["LeftCommand"])
          recordKey(name: "LeftCommand", keyCode: 55, isDown: false)
          let shortcutReleased = broadcastSnapshot().isEmpty
          setReturnObservation(false)
          resetPressedKeys()
          if !otherKeyStillHeld || !released || !shortcutMatches || !shortcutReleased { return false }
        }
      }
      return true
    }
    let returnReleaseAcrossObservationChanges = releaseAcrossObservationChange(name: "Return", keyCode: 36)
    let keypadEnterReleaseAcrossObservationChanges = releaseAcrossObservationChange(name: "KeypadEnter", keyCode: 76)

    // 2026-11-04 Test results: The keyUp event of A is not sent to tap. Subsequent key presses are rejected as multiple key combinations.
    // Remove the unbound key that is held for more than 10 seconds before the next press, and the key will be restored immediately after speaking.
    // Eliminate the diagnostic and snapshot functions; the self-test stdout can only produce one line of results. This section should be moved to an empty collector.
    emitMessage = { _ in }
    setBindings([["RightOption"]])
    recordKey(name: "A", keyCode: 0, isDown: true, at: 10)
    let staleOtherPruned = dropStaleKeys(beforePressOf: 61, now: 20.5) == (0, 1)
    recordKey(name: "RightOption", keyCode: 61, isDown: true, at: 20.5)
    let staleOtherNoLongerVetoes = broadcastSnapshot() == Set(["RightOption"])
    resetPressedKeys()

    // A key that is not pressed within 10 seconds will still be rejected for binding; an automatic repetition does not indicate a new press and will not trigger removal.
    recordKey(name: "A", keyCode: 0, isDown: true, at: 10)
    let recentOtherKept = dropStaleKeys(beforePressOf: 61, now: 19.5) == (0, 0)
    let repeatDoesNotDrop = dropStaleKeys(beforePressOf: 0, now: 30) == (0, 0)
    recordKey(name: "RightOption", keyCode: 61, isDown: true, at: 19.5)
    let heldOtherStillVetoes = recentOtherKept && repeatDoesNotDrop
      && broadcastSnapshot() == Set(["RightOption", Self.otherKeySentinel])
    resetPressedKeys()

    // Named residual (Esc) is also removed.
    setBindings([["Fn"], ["Fn", "Space"]])
    recordKey(name: "Escape", keyCode: 53, isDown: true, at: 10)
    let staleNamedPruned = dropStaleKeys(beforePressOf: 63, now: 20) == (1, 0)
    resetPressedKeys()

    // The keys within the binding and modifier keys will not be removed no matter how long they are held: holding down the modifier keys will not be interrupted by long presses.
    recordKey(name: "Space", keyCode: 49, isDown: true, at: 10)
    let boundKeyKept = dropStaleKeys(beforePressOf: 63, now: 100) == (0, 0)
      && broadcastSnapshot() == Set(["Space"])
    resetPressedKeys()
    recordKey(name: "LeftShift", keyCode: 56, isDown: true, at: 10)
    recordKey(name: "RightCommand", keyCode: 54, isDown: true, at: 10)
    let modifiersKept = dropStaleKeys(beforePressOf: 63, now: 100) == (0, 0)
      && broadcastSnapshot() == Set([Self.otherKeySentinel])
    resetPressedKeys()

    // The main process engine will exit the "wait for all to release" veto state only after the necessary snapshots are removed.
    // (Observed in the November 5, 2026 dev build: without the supplemental report, the first dictation keystroke after pruning was still dropped.)
    var sent: [String] = []
    emitMessage = { message in
      let detail = (message["pressed"] as? [String])?.joined(separator: "+") ?? message["state"] as? String ?? ""
      sent.append("\(message["type"] as? String ?? ""):\(detail)")
    }
    setBindings([["RightOption"]])
    recordKey(name: "A", keyCode: 0, isDown: true, at: 10)
    broadcast()
    dropStaleKeys(beforePressOf: 61, now: 20)
    recordKey(name: "RightOption", keyCode: 61, isDown: true, at: 20)
    broadcast()
    resetPressedKeys()
    emitMessage = HelperProtocol.emit
    let releaseReportedAfterPrune = sent == [
      "keys:\(Self.otherKeySentinel)", "key-monitor:stale-keys-pruned", "keys:", "keys:RightOption", "keys:",
    ]

    let reversePrefix = testReversePrefix()
    let stalePruning = staleOtherPruned && staleOtherNoLongerVetoes && heldOtherStillVetoes
      && staleNamedPruned && boundKeyKept && modifiersKept && releaseReportedAfterPrune

    let passed =
      bareCommandPassedThrough && bareOptionPassedThrough && rightOptionTranslationMatches &&
      rightOptionSpaceSwallowed && rightOptionTypingPassedThrough && leftOptionNotBound &&
      standaloneFnSwallowed &&
      globeFollowUpSwallowed &&
      secondGlobePassesThrough &&
      unswallowedFnGlobePassesThrough &&
      extraKeyRejects &&
      withOther.contains(Self.otherKeySentinel) &&
      !withOther.contains("A") &&
      withEscape.contains("Escape") &&
      returnReleaseAcrossObservationChanges &&
      keypadEnterReleaseAcrossObservationChanges &&
      stalePruning && reversePrefix
    return [
      "reversePrefix": reversePrefix,
      "bareOptionPassedThrough": bareOptionPassedThrough,
      "rightOptionTranslationMatches": rightOptionTranslationMatches,
      "rightOptionSpaceSwallowed": rightOptionSpaceSwallowed,
      "rightOptionTypingPassedThrough": rightOptionTypingPassedThrough,
      "leftOptionNotBound": leftOptionNotBound,
      "passed": passed,
      "bareCommandPassedThrough": bareCommandPassedThrough,
      "standaloneFnSwallowed": standaloneFnSwallowed,
      "globeFollowUpSwallowed": globeFollowUpSwallowed,
      "secondGlobePassesThrough": secondGlobePassesThrough,
      "unswallowedFnGlobePassesThrough": unswallowedFnGlobePassesThrough,
      "extraKeyRejects": extraKeyRejects,
      "extraKeyOpaque": withOther.contains(Self.otherKeySentinel) && !withOther.contains("A"),
      "escapeVisible": withEscape.contains("Escape"),
      "returnReleaseAcrossObservationChanges": returnReleaseAcrossObservationChanges,
      "keypadEnterReleaseAcrossObservationChanges": keypadEnterReleaseAcrossObservationChanges,
      "staleOtherKeyPruned": staleOtherPruned && staleOtherNoLongerVetoes,
      "heldOtherKeyStillVetoes": heldOtherStillVetoes,
      "staleNamedKeyPruned": staleNamedPruned,
      "boundKeyNeverPruned": boundKeyKept,
      "modifiersNeverPruned": modifiersKept,
      "releaseReportedAfterPrune": releaseReportedAfterPrune,
    ]
  }

  private func testReversePrefix() -> Bool {
    emitMessage = { _ in }
    defer { resetPressedKeys(); emitMessage = HelperProtocol.emit }
    setBindings([["Fn"], ["Fn", "Space"]])
    var replayed: [Int64] = []
    func send(_ code: CGKeyCode, _ down: Bool, repeatKey: Bool = false) -> Bool {
      guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { return false }
      event.flags = code == 63 && down ? .maskSecondaryFn : []
      event.type = code == 63 ? .flagsChanged : (down ? .keyDown : .keyUp)
      event.setIntegerValueField(.keyboardEventAutorepeat, value: repeatKey ? 1 : 0)
      return handle(type: event.type, event: event) {
        replayed.append($0.getIntegerValueField(.keyboardEventKeycode))
      }
    }
    guard send(49, true), send(63, true), send(63, false), send(49, false), replayed.isEmpty else { return false }
    guard send(49, true), !send(49, false), replayed == [49] else { return false }
    guard send(49, true), !send(0, true), !send(0, false), !send(49, false), replayed == [49, 49] else { return false }
    guard send(49, true), !send(49, true, repeatKey: true), !send(63, true),
          !send(63, false), !send(49, false), replayed == [49, 49, 49] else { return false }
    return broadcastSnapshot().isEmpty
  }

  // Keep each sample boundary ordered with the key snapshots on the helper output queue.
  func emitCaptureClock(id: String) {
    lock.lock()
    defer { lock.unlock() }
    HelperProtocol.emitResult(id: id, data: [
      "atTicks": ProcessInfo.processInfo.systemUptime * 1000,
      "clockId": "darwin-system-uptime",
    ])
  }

  private func broadcastSnapshot() -> Set<String> {
    lock.lock()
    defer { lock.unlock() }
    var current = pressedKeys
    if !otherPressedKeyCodes.isEmpty { current.insert(Self.otherKeySentinel) }
    return current
  }

  /// Snapshot, comparison, and enqueue are completed within the same lock: both tap thread and reset will broadcast.
  /// Separating locks will cause the subsequently calculated snapshot to be enqueued first, resulting in the order seen by the main process being opposite to the actual state.
  private func broadcast() {
    lock.lock()
    defer { lock.unlock() }
    var current = pressedKeys
    if !otherPressedKeyCodes.isEmpty { current.insert(Self.otherKeySentinel) }
    guard current != lastBroadcast else { return }
    lastBroadcast = current
    emitMessage([
      "type": "keys",
      "pressed": current.sorted(),
      "at": ProcessInfo.processInfo.systemUptime * 1000,
      "clockId": "darwin-system-uptime",
    ])
  }
}

/// Only keys allowed to be bound by Pressay are included. Narrowing the range prevents mapping all user key presses to readable key names.
/// On the other hand, provide a clear range of values for the "Shortcut Conflict Detection" parameter.
///
/// This table is the counterpart of `SHORTCUT_KEY_SCHEMA`, and both sides must be aligned one by one: one more key name is generated here.
/// Users can record a shortcut that fails the ZOD verification, but the failure point is located several layers away in the settings save.
enum KeyCodeTable {
  private static let table: [Int64: String] = [
    49: "Space", 36: "Return", 48: "Tab", 53: "Escape",
    // On macOS, the key for deleting is written as "delete", which corresponds to the Backspace key on other platforms; 117 is the right delete key.
    51: "Delete", 117: "ForwardDelete",
    123: "Left", 124: "Right", 125: "Down", 126: "Up",
    115: "Home", 119: "End", 116: "PageUp", 121: "PageDown",
    122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6",
    98: "F7", 100: "F8", 101: "F9", 109: "F10", 103: "F11", 111: "F12",
    105: "F13", 107: "F14", 113: "F15", 106: "F16", 64: "F17",
    79: "F18", 80: "F19", 90: "F20",
    0: "A", 11: "B", 8: "C", 2: "D", 14: "E", 3: "F", 5: "G", 4: "H",
    34: "I", 38: "J", 40: "K", 37: "L", 46: "M", 45: "N", 31: "O", 35: "P",
    12: "Q", 15: "R", 1: "S", 17: "T", 32: "U", 9: "V", 13: "W", 7: "X",
    16: "Y", 6: "Z",
    29: "0", 18: "1", 19: "2", 20: "3", 21: "4",
    23: "5", 22: "6", 26: "7", 28: "8", 25: "9",
    27: "Minus", 24: "Equal", 33: "LeftBracket", 30: "RightBracket",
    42: "Backslash", 41: "Semicolon", 39: "Quote", 43: "Comma",
    47: "Period", 44: "Slash", 50: "Grave",
    82: "Keypad0", 83: "Keypad1", 84: "Keypad2", 85: "Keypad3", 86: "Keypad4",
    87: "Keypad5", 88: "Keypad6", 89: "Keypad7", 91: "Keypad8", 92: "Keypad9",
    65: "KeypadDecimal", 69: "KeypadPlus", 78: "KeypadMinus",
    67: "KeypadMultiply", 75: "KeypadDivide", 81: "KeypadEquals",
    76: "KeypadEnter", 71: "KeypadClear",
  ]

  static func name(for keyCode: Int64) -> String? { table[keyCode] }
}
