import AppKit
import AVFoundation
import Foundation

// The recording directory is supported by application data; the directory itself is set up with backup exclusion markers through Foundation.
// Do not use tmutil for backup services, and do not start event listening or AppKit sessions.
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--exclude-backup" {
  do {
    var directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
    let attributes = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
    guard attributes.isDirectory == true && attributes.isSymbolicLink != true else {
      throw CocoaError(.fileWriteInvalidFileName)
    }
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    directory.removeCachedResourceValue(forKey: .isExcludedFromBackupKey)
    guard try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true else {
      throw CocoaError(.fileWriteUnknown)
    }
    exit(0)
  } catch {
    FileHandle.standardError.write(Data("recording backup exclusion failed\n".utf8))
    exit(1)
  }
}

if CommandLine.arguments.contains("--mute-during-dictation") {
  exit(DictationOutputMute.run())
}

if CommandLine.arguments.contains("--self-test-keyboard") {
  let result = KeyMonitor.shared.selfTestKeyboardPolicy()
  let payload: [String: Any] = ["type": "self-test", "name": "keyboard", "result": result]
  let data = try! JSONSerialization.data(withJSONObject: payload, options: [])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0A]))
  exit((result["passed"] as? Bool) == true ? 0 : 1)
}

/// pressay-mac-helper
///
/// All macOS capabilities that Electron cannot access are included in this one executable file: global keyboard shortcuts, accessibility permissions.
/// Input injection, focus context. The main process communicates with it using JSONL via stdin/stdout.
///
/// Standalone usage for easy troubleshooting:
///   echo '{"id":"1","cmd":"permissions"}' | ./pressay-mac-helper

private func readCommands() {
  CommandReader.run(FileHandle.standardInput) { line in
    guard
      let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
      let command = object["cmd"] as? String
    else { return }
    let id = object["id"] as? String ?? ""
    // Clock samples must not queue behind slow accessibility or clipboard reads.
    if command == "capture-clock" {
      KeyMonitor.shared.emitCaptureClock(id: id)
      return
    }
    if command == "cancel-insert" { InsertionCancellations.shared.record(id) }
    DispatchQueue.main.async { dispatch(command: command, id: id, object: object) }
  }
  // Main process exits, and the helper follows to close down.
  DispatchQueue.main.async {
    HostInputFocusObserver.shared.stop()
    TextInjector.materializeBeforeExit()
    NSApp.terminate(nil)
  }
}

private func dispatch(command: String, id: String, object: [String: Any]) {
  switch command {
  case "permissions":
    HelperProtocol.emitResult(id: id, data: permissionSnapshot())

  case "request-accessibility":
    // Passing true will cause the system to automatically pop up the "Open System Settings" dialog box, without the need for us to enter the URL scheme.
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
    let trusted = AXIsProcessTrustedWithOptions(options as CFDictionary)
    HelperProtocol.emitResult(id: id, data: ["accessibility": trusted])

  case "request-microphone":
    AVCaptureDevice.requestAccess(for: .audio) { granted in
      HelperProtocol.emitResult(id: id, data: ["microphone": granted ? "granted" : "denied"])
    }

  case "open-privacy-settings":
    let pane = object["pane"] as? String ?? "Privacy_Accessibility"
    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") {
      NSWorkspace.shared.open(url)
    }
    HelperProtocol.emitResult(id: id, data: [:])

  case "watch-keys":
    let started = KeyMonitor.shared.start()
    HelperProtocol.emitResult(id: id, data: ["running": started])

  case "stop-keys":
    KeyMonitor.shared.stop()
    HelperProtocol.emitResult(id: id, data: ["running": false])

  case "reset-keys":
    KeyMonitor.shared.resetPressedKeys()
    HelperProtocol.emitResult(id: id, data: [:])

  case "configure-key-monitor":
    // The keys involved in binding represent the entire range of data that can be reported during standby periods.
    let bindings = object["capturedBindings"] as? [[String]] ?? []
    KeyMonitor.shared.setBindings(bindings)
    HelperProtocol.emitResult(id: id, data: [:])

  case "set-key-capture-mode":
    // Recording mode: The user actively requests to capture a new binding, during which all bindable keys are released.
    let enabled = object["enabled"] as? Bool ?? false
    KeyMonitor.shared.setCaptureMode(enabled)
    HelperProtocol.emitResult(id: id, data: ["enabled": enabled])

  case "check-key-binding":
    // macOS does not have a publicly available API for detecting global shortcut usage; known system combinations are rejected by the shared contract.
    HelperProtocol.emitResult(id: id, data: ["checked": false, "available": true])

  case "cancel-insert":
    TextInjector.cancelInsertion(requestId: id)
    InsertionCancellations.shared.retire(id)

  case "insert-text":
    let text = object["text"] as? String ?? ""
    let expectedTargetId = object["expectedTargetId"] as? String
    guard AXIsProcessTrusted() else {
      HelperProtocol.emitResult(
        id: id, data: ["inserted": false, "reason": "accessibility_denied"])
      return
    }
    let deadlineMs = object["deadlineMs"] as? Double
    let requiresEmptySelection = object["requireEmptySelection"] as? Bool == true
    let expectedSelection = object["expectedSelection"] as? String
    let expectedAppPid = object["expectedAppPid"] as? Int32
    func targetMatches() -> Bool {
      if let expectedAppPid, NSWorkspace.shared.frontmostApplication?.processIdentifier != expectedAppPid {
        return false
      }
      guard expectedTargetId == nil || expectedTargetId == FocusContext.focusedTargetIdentity() else {
        return false
      }
      guard requiresEmptySelection || expectedSelection != nil else { return true }
      let selection = SelectionReader.snapshot()
      let selectedText = selection["selectedText"] as? String
      let matches = requiresEmptySelection
        ? selection["reason"] as? String == "empty" && selectedText == nil
        : expectedSelection.flatMap { expected in selectedText?.utf16.elementsEqual(expected.utf16) } == true
      return matches && expectedTargetId == FocusContext.focusedTargetIdentity()
    }
    guard targetMatches() else {
      HelperProtocol.emitResult(id: id, data: ["inserted": false, "reason": "target_changed"])
      return
    }
    // The result is returned after the target reads the text or waits for a timeout; during the waiting period, the main thread continues to serve the callbacks.
    TextInjector.insert(
      requestId: id, text: text, captureObservationTarget: object["captureObservationTarget"] as? Bool == true,
      deadlineMs: deadlineMs, targetMatches: targetMatches
    ) { outcome, timing in
      var data = timing.wireFields
      switch outcome {
      case .inserted:
        data["inserted"] = true
      case .copied:
        data["inserted"] = false
        data["reason"] = "paste_not_consumed"
        data["clipboardCopied"] = true
      case .failed(let reason):
        data["inserted"] = false
        data["reason"] = reason
      }
      HelperProtocol.emitResult(id: id, data: data)
    }

  case "context":
    HelperProtocol.emitResult(id: id, data: FocusContext.snapshot())

  case "selection":
    // Called only once in `T_press`; not readable for empty objects.
    HelperProtocol.emitResult(id: id, data: SelectionReader.snapshot())

  case "dictation-context":
    HelperProtocol.emitResult(id: id, data: DictationContextReader.snapshot(
      phase: object["phase"] as? String ?? "input", expected: object["expectedTargetId"] as? String ?? ""))

  case "field-context":
    // Open and poll the direct-delivery observation window. Return readable=false when the content is unavailable.
    HelperProtocol.emitResult(id: id, data: FieldReader.snapshot(
      expectedTargetId: object["expectedTargetId"] as? String ?? ""))

  case "set-return-observation":
    let enabled = object["enabled"] as? Bool ?? false
    KeyMonitor.shared.setReturnObservation(enabled)
    HelperProtocol.emitResult(id: id, data: ["observing": enabled])

  case "anchor-bounds":
    let pid = (object["pid"] as? Int).map { pid_t($0) }
    let excludePid = (object["excludePid"] as? Int).map { pid_t($0) }
    HelperProtocol.emitResult(id: id, data: WindowAnchor.query(pid: pid, excludePid: excludePid))

  case "settings-window-bounds":
    let ownerPid = (object["guideOwnerPid"] as? Int).flatMap { pid_t(exactly: $0) }
    HelperProtocol.emitResult(id: id, data: WindowAnchor.systemSettings(guideOwnerPid: ownerPid))

  case "watch-system-bar":
    // The bottom edge of the bottom surface depends on the Dock being drawn on a different screen; the usable area cannot be inferred.
    // Return to the current value immediately, and trigger the `system-bar` event only when the conclusion is flipped.
    let display = CGRect(
      x: object["x"] as? Double ?? 0,
      y: object["y"] as? Double ?? 0,
      width: object["width"] as? Double ?? 0,
      height: object["height"] as? Double ?? 0)
    HelperProtocol.emitResult(id: id, data: SystemBar.watch(display: display))

  case "ping":
    HelperProtocol.emitResult(id: id, data: ["pong": true])

  default:
    HelperProtocol.emitFailure(id: id, message: "unknown_command:\(command)")
  }
}

private func permissionSnapshot() -> [String: Any] {
  HostInputFocusObserver.shared.refresh()
  let microphone: String
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized: microphone = "granted"
  case .denied: microphone = "denied"
  case .restricted: microphone = "restricted"
  default: microphone = "not-determined"
  }
  return [
    "accessibility": AXIsProcessTrusted(),
    "microphone": microphone,
    "keyMonitorRunning": KeyMonitor.shared.isRunning,
  ]
}

// Both AppKit's events and timers are tied to the main RunLoop, so stdin must be read from a background thread.
// `.accessory` Prevent the helper from appearing in the Dock and with Cmd+Tab.
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
Thread.detachNewThread(readCommands)
HelperProtocol.emit(["type": "hello", "pid": ProcessInfo.processInfo.processIdentifier])
HostInputFocusObserver.shared.start()
application.run()
