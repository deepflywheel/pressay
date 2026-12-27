import Carbon.HIToolbox
import CoreGraphics

@main
enum CommandChordProbe {
  static func main() {
    // Only Fn on its own (optionally with Caps Lock) can defer delivery.
    precondition(CommandChord.hasOnlyFn(.maskSecondaryFn))
    precondition(CommandChord.hasOnlyFn([.maskSecondaryFn, .maskAlphaShift]))
    precondition(!CommandChord.hasOnlyFn([]))
    for other: CGEventFlags in [.maskCommand, .maskShift, .maskAlternate, .maskControl] {
      precondition(!CommandChord.hasOnlyFn(other))
      precondition(!CommandChord.hasOnlyFn([.maskSecondaryFn, other]))
    }

    // A stateful receiver relies on flagsChanged and the physical side bit.
    for baseline: CGEventFlags in [[], .maskAlphaShift] {
      let chord = CommandChord(key: CGKeyCode(kVK_ANSI_V))!
      var events: [CGEvent] = []
      precondition(chord.postIfIdle(modifiers: baseline) { events.append($0) })
      precondition(events.map(\.type) == [.flagsChanged, .keyDown, .keyUp, .flagsChanged])
      precondition(events.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [55, 9, 9, 55])
      let pressed = CGEventFlags(rawValue: baseline.rawValue | 0x0010_0008)
      precondition(events.map(\.flags) == [pressed, pressed, pressed, baseline])
      precondition(CommandChord.eventTag != 0)
      precondition(events.allSatisfy { $0.getIntegerValueField(.eventSourceUserData) == CommandChord.eventTag })
    }

    for held: CGEventFlags in [.maskCommand, .maskShift, .maskAlternate, .maskControl, .maskSecondaryFn] {
      let chord = CommandChord(key: CGKeyCode(kVK_ANSI_V))!
      precondition(!chord.postIfIdle(modifiers: held) { _ in fatalError("Unexpected partial chord") })
    }
  }
}
