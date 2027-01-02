import CoreGraphics
import Foundation

// Feed the actual event-tap handler without installing a tap or posting events.
struct Step: Decodable {
  let key: UInt16
  let down: Bool
  let at: Int
  let repeated: Bool
}
let cases = try JSONDecoder().decode([[Step]].self, from: FileHandle.standardInput.readDataToEndOfFile())
var results: [[[String: Any]]] = []
for steps in cases {
  var snapshots: [[String: Any]] = []
  var time = 0
  let monitor = KeyMonitor { payload in
    if let keys = payload["pressed"] { snapshots.append(["keys": keys, "at": time]) }
  }
  monitor.setBindings([["Fn"], ["Fn", "LeftShift"], ["Fn", "Space"]])
  for step in steps {
    time = step.at
    let event = CGEvent(keyboardEventSource: nil, virtualKey: step.key, keyDown: step.down)!
    event.type = step.key == 63 || step.key == 56 ? .flagsChanged : (step.down ? .keyDown : .keyUp)
    event.flags = step.down ? (step.key == 63 ? .maskSecondaryFn : CGEventFlags(rawValue: 2)) : []
    event.setIntegerValueField(.keyboardEventAutorepeat, value: step.repeated ? 1 : 0)
    _ = monitor.handle(type: event.type, event: event, replay: { _ in })
  }
  results.append(snapshots)
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: results))
