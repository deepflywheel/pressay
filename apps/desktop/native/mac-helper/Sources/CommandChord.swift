import Carbon.HIToolbox
import CoreGraphics
import IOKit.hidsystem

/// Some targets track modifier transitions independently of the flags on ordinary keys.
struct CommandChord {
  static let eventTag: Int64 = 0x5052_5359 // PRSY
  private let commandDown: CGEvent
  private let keyDown: CGEvent
  private let keyUp: CGEvent
  private let commandUp: CGEvent

  init?(key: CGKeyCode) {
    guard let source = CGEventSource(stateID: .combinedSessionState) else { return nil }
    source.userData = Self.eventTag
    let command = CGKeyCode(kVK_Command)
    // Allocate the entire chord before posting anything, including both releases.
    guard
      let commandDown = CGEvent(keyboardEventSource: source, virtualKey: command, keyDown: true),
      let keyDown = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
      let keyUp = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false),
      let commandUp = CGEvent(keyboardEventSource: source, virtualKey: command, keyDown: false)
    else { return nil }
    self.commandDown = commandDown
    self.keyDown = keyDown
    self.keyUp = keyUp
    self.commandUp = commandUp
  }

  func postIfIdle(
    modifiers: CGEventFlags = CGEventSource.flagsState(.hidSystemState),
    post: (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }
  ) -> Bool {
    // Never release a user's modifier or turn a paste into a different shortcut.
    guard modifiers.intersection([.maskCommand, .maskControl, .maskAlternate, .maskShift, .maskSecondaryFn]).isEmpty
    else { return false }
    let baseline = modifiers.intersection(.maskAlphaShift)
    let leftCommand = CGEventFlags(rawValue: UInt64(NX_DEVICELCMDKEYMASK))
    let pressed: CGEventFlags = [baseline, .maskCommand, leftCommand]
    commandDown.type = .flagsChanged
    commandDown.flags = pressed
    keyDown.flags = pressed
    keyUp.flags = pressed
    commandUp.type = .flagsChanged
    commandUp.flags = baseline

    post(commandDown)
    post(keyDown)
    post(keyUp)
    post(commandUp)
    return true
  }
}
