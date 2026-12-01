// Initial test line: Play the test sentence from the speaker with a predetermined offset, simultaneously press the synthesis shortcut key, and record the moment of speaking in milliseconds.
// Used for acceptance of D18; does not read or save microphone audio.
//
// Compilation: swiftc -O onset-rig.swift -o "$TMPDIR/onset-rig"
// Usage: onset-rig <tap|hold> < milliseconds from the opposite side of the opening > wav > starting millisecond of the voice in the file > fn|rcmd
//   tap: Press for 100 ms, release after playback ends for 400 ms, then press again to end; hold: Hold down until playback ends for 400 ms, then release.
// JSON output, with inputStartMs being the moment when the first process starts to process audio input:
import AVFoundation
import CoreAudio
import CoreGraphics
import Foundation

setvbuf(stdout, nil, _IONBF, 0)
guard CommandLine.arguments.count >= 5 else {
  print("{\"error\":\"usage\"}"); exit(1)
}
guard CGPreflightPostEventAccess() else { print("{\"error\":\"no-post-access\"}"); exit(2) }
let mode = CommandLine.arguments[1]
let delay = Double(CommandLine.arguments[2])! / 1000
let player = try! AVAudioPlayer(contentsOf: URL(fileURLWithPath: CommandLine.arguments[3]))
let onset = Double(CommandLine.arguments[4])! / 1000
let key = CommandLine.arguments.count > 5 ? CommandLine.arguments[5] : "fn"
player.prepareToPlay()

func now() -> Double { CACurrentMediaTime() }

// Pre-generation of events to avoid mixing creation overhead with timing.
let source = CGEventSource(stateID: .combinedSessionState)
func makeEvent(_ down: Bool) -> CGEvent {
  let code: CGKeyCode = key == "rcmd" ? 54 : 63
  let flags: CGEventFlags = key == "rcmd"
    ? CGEventFlags(rawValue: CGEventFlags.maskCommand.rawValue | 0x10)
    : .maskSecondaryFn
  let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)!
  event.type = .flagsChanged
  event.flags = down ? flags : []
  return event
}
var events = [makeEvent(true), makeEvent(false), makeEvent(true), makeEvent(false)]
func post() { events.removeFirst().post(tap: .cghidEventTap) }

@Sendable func property(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32 {
  var address = AudioObjectPropertyAddress(
    mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var value: UInt32 = 0
  var size = UInt32(MemoryLayout<UInt32>.size)
  AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
  return value
}
/** Running audio input process (macOS 14+). */
@Sendable func inputPids() -> [pid_t] {
  var address = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyProcessObjectList,
    mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size)
  var ids = [AudioObjectID](repeating: 0, count: Int(size) / 4)
  AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids)
  return ids
    .filter { property($0, kAudioProcessPropertyIsRunningInput) != 0 }
    .map { pid_t(bitPattern: property($0, kAudioProcessPropertyPID)) }
}

if !inputPids().isEmpty { print("{\"error\":\"input-busy-before\"}"); exit(4) }

let pressAt = now() + 0.5
var inputStart: Double?
var inputStop: Double?
var inputPid: pid_t = 0
Thread {
  while true {
    let pids = inputPids()
    let at = now()
    if inputStart == nil, let first = pids.first { inputStart = at; inputPid = first }
    if inputStart != nil, inputStop == nil, pids.isEmpty { inputStop = at }
    usleep(1000)
  }
}.start()

// Align the voice opening to the press of + delay.
let deviceNow = player.deviceCurrentTime
let wallNow = now()
let playAt = deviceNow + (pressAt + delay - onset - wallNow)
guard playAt > deviceNow + 0.01 else { print("{\"error\":\"too-early\"}"); exit(5) }
player.play(atTime: playAt)

while now() < pressAt {}
let pressed = now()
post()
let audioEnd = pressAt + delay - onset + player.duration
if mode == "tap" {
  while now() < pressed + 0.1 {}
  post()
  while now() < audioEnd + 0.4 {}
  let second = now()
  post()
  while now() < second + 0.1 {}
  post()
} else {
  while now() < audioEnd + 0.4 {}
  post()
}
let released = now()
Thread.sleep(forTimeInterval: 1.0)
func ms(_ value: Double?) -> String { value.map { String(format: "%.1f", ($0 - pressed) * 1000) } ?? "null" }
print("{\"mode\":\"\(mode)\",\"delayMs\":\(Int(delay * 1000)),\"inputStartMs\":\(ms(inputStart)),"
  + "\"inputStopMs\":\(ms(inputStop)),\"stopMs\":\(ms(released)),\"pid\":\(inputPid)}")
exit(0)
