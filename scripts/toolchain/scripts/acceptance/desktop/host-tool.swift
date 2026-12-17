// Host tool for the macOS desktop acceptance runner: synthetic modifier and key events at the HID
// tap, and pasteboard fingerprints. It holds no accessibility trust of its own, so target text is
// read back through scripting and selections are made with arrow keys.
//
//   host-tool tap <mod> [holdSeconds]        press and release one modifier
//   host-tool combo <mod> <mod|kNN> [hold]   hold a modifier, tap a second modifier or key code
//   host-tool key <keyCode> [mods…]          tap a key with modifiers held
//   host-tool release                        release every modifier and key still reported down
//   host-tool state                          print the session modifier flags and keys down
//   host-tool pasteboard                     print "<index> <type> <bytes> <sha256 prefix>" per item
//   host-tool pasteboard-file <path>         put a file reference on the pasteboard
//   host-tool pasteboard-image <path>        put an image on the pasteboard
//   host-tool pasteboard-rich <html file>   put rich text (RTF plus plain text) on the pasteboard
//   host-tool repeat <keyCode> <count> [mods…]  tap a key several times with modifiers held
//   host-tool seq <step>…                    raw steps in order: d:<mod|kNN> press, u:<mod|kNN> release, w:<ms> wait
//   host-tool click <x> <y>                  left click at a point in global display coordinates
//   host-tool mic-users                      process ids that are capturing audio input right now
//   host-tool input-source [id]              print the selected keyboard input source, or select an enabled one
import AppKit
import Carbon
import CoreAudio
import CryptoKit

let source = CGEventSource(stateID: .hidSystemState)
let modifiers: [String: (CGKeyCode, UInt64)] = [
  "ropt": (61, CGEventFlags.maskAlternate.rawValue | 0x40),
  "lopt": (58, CGEventFlags.maskAlternate.rawValue | 0x20),
  "rshift": (60, CGEventFlags.maskShift.rawValue | 0x04),
  "lshift": (56, CGEventFlags.maskShift.rawValue | 0x02),
  "lctrl": (59, CGEventFlags.maskControl.rawValue | 0x01),
  "rctrl": (62, CGEventFlags.maskControl.rawValue | 0x2000),
  "lcmd": (55, CGEventFlags.maskCommand.rawValue | 0x08),
  "rcmd": (54, CGEventFlags.maskCommand.rawValue | 0x10),
  "fn": (63, CGEventFlags.maskSecondaryFn.rawValue),
]
var held: UInt64 = 0

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(2)
}

func modifier(_ name: String, _ down: Bool) {
  guard let (code, flag) = modifiers[name] else { fail("unknown modifier \(name)") }
  if down { held |= flag } else { held &= ~flag }
  let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)!
  event.type = .flagsChanged
  event.flags = CGEventFlags(rawValue: held)
  event.post(tap: .cghidEventTap)
}

func key(_ code: CGKeyCode, _ down: Bool) {
  let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)!
  event.flags = CGEventFlags(rawValue: held)
  event.post(tap: .cghidEventTap)
}

func nap(_ seconds: Double) { usleep(useconds_t(seconds * 1_000_000)) }

let arguments = CommandLine.arguments
switch arguments.count > 1 ? arguments[1] : "" {
case "tap":
  let hold = arguments.count > 3 ? Double(arguments[3]) ?? 0.08 : 0.08
  modifier(arguments[2], true)
  nap(hold)
  modifier(arguments[2], false)
case "combo":
  let hold = arguments.count > 4 ? Double(arguments[4]) ?? 0.08 : 0.08
  modifier(arguments[2], true)
  nap(0.05)
  if modifiers[arguments[3]] != nil {
    modifier(arguments[3], true)
    nap(hold)
    modifier(arguments[3], false)
  } else {
    guard let code = CGKeyCode(arguments[3].dropFirst()) else { fail("bad key \(arguments[3])") }
    key(code, true)
    nap(hold)
    key(code, false)
  }
  nap(0.05)
  modifier(arguments[2], false)
case "key":
  guard let code = CGKeyCode(arguments[2]) else { fail("bad key code") }
  for name in arguments.dropFirst(3) { modifier(name, true) }
  nap(0.03)
  key(code, true)
  nap(0.05)
  key(code, false)
  nap(0.03)
  for name in arguments.dropFirst(3).reversed() { modifier(name, false) }
case "pasteboard-rich":
  guard let data = FileManager.default.contents(atPath: arguments[2]),
    let rich = NSAttributedString(html: data, documentAttributes: nil)
  else { fail("cannot read rich text") }
  NSPasteboard.general.clearContents()
  NSPasteboard.general.writeObjects([rich])
case "repeat":
  guard let code = CGKeyCode(arguments[2]), let count = Int(arguments[3]) else { fail("bad repeat") }
  for name in arguments.dropFirst(4) { modifier(name, true) }
  nap(0.03)
  for _ in 0..<count {
    key(code, true)
    nap(0.012)
    key(code, false)
    nap(0.012)
  }
  nap(0.03)
  for name in arguments.dropFirst(4).reversed() { modifier(name, false) }
case "seq":
  for step in arguments.dropFirst(2) {
    let parts = step.split(separator: ":", maxSplits: 1).map(String.init)
    guard parts.count == 2 else { fail("bad step \(step)") }
    if parts[0] == "w" {
      guard let milliseconds = Double(parts[1]) else { fail("bad wait \(step)") }
      nap(milliseconds / 1000)
      continue
    }
    guard parts[0] == "d" || parts[0] == "u" else { fail("bad step \(step)") }
    if modifiers[parts[1]] != nil {
      modifier(parts[1], parts[0] == "d")
    } else {
      guard let code = CGKeyCode(parts[1].dropFirst()) else { fail("bad key \(parts[1])") }
      key(code, parts[0] == "d")
    }
  }
case "release":
  for (_, entry) in modifiers {
    let event = CGEvent(keyboardEventSource: source, virtualKey: entry.0, keyDown: false)!
    event.type = .flagsChanged
    event.flags = []
    event.post(tap: .cghidEventTap)
  }
  for code in 0..<128 where CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(code)) {
    key(CGKeyCode(code), false)
  }
case "state":
  let flags = CGEventSource.flagsState(.combinedSessionState).rawValue
  var down: [Int] = []
  for code in 0..<128 where CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(code)) {
    down.append(code)
  }
  print("flags=0x\(String(flags, radix: 16)) keysDown=\(down)")
case "pasteboard":
  for (index, item) in (NSPasteboard.general.pasteboardItems ?? []).enumerated() {
    for type in item.types {
      let data = item.data(forType: type) ?? Data()
      let digest = SHA256.hash(data: data).prefix(8).map { String(format: "%02x", $0) }.joined()
      print("\(index) \(type.rawValue) \(data.count) \(digest)")
    }
  }
case "pasteboard-file":
  let url = URL(fileURLWithPath: arguments[2])
  NSPasteboard.general.clearContents()
  NSPasteboard.general.declareTypes([.fileURL, .string], owner: nil)
  NSPasteboard.general.setString(url.absoluteString, forType: .fileURL)
  NSPasteboard.general.setString(url.path, forType: .string)
case "pasteboard-image":
  guard let image = NSImage(contentsOfFile: arguments[2]) else { fail("cannot read image") }
  NSPasteboard.general.clearContents()
  NSPasteboard.general.writeObjects([image])
case "mic-users":
  let system = AudioObjectID(kAudioObjectSystemObject)
  var list = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyProcessObjectList, mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr else {
    fail("cannot list audio processes")
  }
  var processes = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  AudioObjectGetPropertyData(system, &list, 0, nil, &size, &processes)
  for process in processes {
    var running: UInt32 = 0
    var length = UInt32(MemoryLayout<UInt32>.size)
    var input = AudioObjectPropertyAddress(
      mSelector: kAudioProcessPropertyIsRunningInput, mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(process, &input, 0, nil, &length, &running) == noErr,
      running != 0
    else { continue }
    var pid: pid_t = 0
    length = UInt32(MemoryLayout<pid_t>.size)
    var pidAddress = AudioObjectPropertyAddress(
      mSelector: kAudioProcessPropertyPID, mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
    if AudioObjectGetPropertyData(process, &pidAddress, 0, nil, &length, &pid) == noErr {
      print(pid)
    }
  }
case "click":
  guard arguments.count > 3, let x = Double(arguments[2]), let y = Double(arguments[3]) else {
    fail("usage: host-tool click <x> <y>")
  }
  let point = CGPoint(x: x, y: y)
  for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!
      .post(tap: .cghidEventTap)
    nap(0.05)
  }
case "input-source":
  if arguments.count > 2 {
    let filter = [kTISPropertyInputSourceID as String: arguments[2]] as CFDictionary
    guard let list = TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource],
      let target = list.first
    else { fail("input source \(arguments[2]) is not enabled") }
    let status = TISSelectInputSource(target)
    if status != noErr { fail("could not select \(arguments[2]): \(status)") }
    nap(0.3)
  }
  let current = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
  if let pointer = TISGetInputSourceProperty(current, kTISPropertyInputSourceID) {
    print(Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String)
  }
default:
  fail("usage: host-tool tap|combo|key|repeat|release|state|pasteboard|pasteboard-file|pasteboard-image|pasteboard-rich|repeat|click|mic-users|input-source")
}
