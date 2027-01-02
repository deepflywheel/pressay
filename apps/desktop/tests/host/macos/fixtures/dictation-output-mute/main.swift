// Exercise the production state machine without opening any system audio device.
final class Device<Value: Equatable> {
  var value: Value
  let muted: Value
  var failRead = false
  var failWrite = false
  var writes: [Value] = []
  var listener: (() -> Void)?
  var delayWrites = false
  private var pending: Value?
  private var delay = 0

  init(_ value: Value, muted: Value) {
    self.value = value
    self.muted = muted
  }

  func output() -> DictationOutputMute.Output? {
    DictationOutputMute.Output(
      muted: muted,
      read: {
        if self.failRead { return nil }
        if let pending = self.pending {
          if self.delay == 0 {
            self.value = pending
            self.pending = nil
          } else {
            self.delay -= 1
          }
        }
        return self.value
      },
      write: { next in
        self.writes.append(next)
        if self.failWrite { return false }
        if self.delayWrites {
          self.pending = next
          self.delay = 2
        } else {
          self.value = next
        }
        return true
      },
      observe: { notify in
        self.listener = notify
        return { self.listener = nil }
      }
    )
  }
}

let session = DictationOutputMute()
let speakers = Device(UInt32(0), muted: 1)
let headset = Device(Float32(0.6), muted: 0)

func useSpeakers() { session.refresh(1) { _ in speakers.output() } }
func useHeadset() { session.refresh(2) { _ in headset.output() } }

let scenario = CommandLine.arguments[1]
switch scenario {
case "shared":
  let outputs = [Device(UInt32(0), muted: 1), Device(UInt32(0), muted: 1)]
  for action in CommandLine.arguments.dropFirst(2) {
    let index = Int(String(action.last!))!
    let device = outputs[index]
    switch action.dropLast() {
    case "visit":
      let count = device.writes.count
      session.refresh(UInt32(index + 1)) { _ in device.output() }
      if device.writes.count > count, !device.failWrite { device.listener?() }
    case "mute", "unmute":
      device.value = action.hasPrefix("mute") ? 1 : 0
      device.listener?()
    case "fail": device.failWrite = true
    case "recover": device.failWrite = false
    default: fatalError("Unknown action")
    }
  }
  print(session.finish() == 0 ? "ok" : "failed")
  for output in outputs {
    precondition(output.listener == nil)
    print(output.value, output.writes.count)
  }
case "toggle":
  useSpeakers()
  speakers.listener?()
  speakers.value = 0
  speakers.value = 1
  // Both notifications arrive after the second toggle, before the next poll.
  speakers.listener?()
  speakers.listener?()
  precondition(session.finish() == 0)
  precondition(speakers.value == 1 && speakers.writes == [1])
case "volume":
  useHeadset()
  headset.listener?()
  useSpeakers()
  headset.value = 0.4
  headset.listener?()
  headset.value = 0
  headset.listener?()
  useHeadset()
  precondition(session.finish() == 0)
  precondition(headset.value == 0 && headset.writes == [0])
  precondition(speakers.writes == [1, 0])
case "polling":
  useSpeakers()
  speakers.value = 0
  useHeadset()
  speakers.value = 1
  useSpeakers()
  precondition(session.finish() == 0)
  precondition(speakers.writes == [1] && headset.writes == [0, 0.6])
case "retry":
  speakers.failRead = true
  useSpeakers()
  precondition(speakers.writes.isEmpty)
  speakers.failRead = false
  speakers.failWrite = true
  useSpeakers()
  speakers.failWrite = false
  useHeadset()
  precondition(speakers.writes == [1])
  useSpeakers()
  useSpeakers()
  precondition(speakers.value == 1 && speakers.writes == [1, 1])
  precondition(session.finish() == 0)
  precondition(speakers.writes == [1, 1, 0] && headset.writes == [0, 0.6])
case "changed-before-retry":
  headset.failWrite = true
  useHeadset()
  headset.value = 0.3
  headset.failWrite = false
  useHeadset()
  precondition(session.finish() == 0)
  precondition(headset.value == 0.3 && headset.writes == [0])
case "original":
  speakers.value = 1
  headset.value = 0
  useSpeakers()
  useHeadset()
  speakers.value = 0
  useSpeakers()
  precondition(session.finish() == 0)
  precondition(speakers.writes.isEmpty && headset.writes.isEmpty)
case "transient-echo":
  useSpeakers()
  speakers.failRead = true
  speakers.listener?()
  speakers.failRead = false
  precondition(session.finish() == 0 && speakers.writes == [1, 0])
case "delayed-echo":
  useHeadset()
  useHeadset()
  headset.listener?()
  precondition(session.finish() == 0)
  precondition(headset.writes == [0, 0.6] && headset.value == 0.6)
case "immediate-stop":
  headset.delayWrites = true
  useHeadset()
  precondition(session.finish() == 0)
  precondition(headset.writes == [0, 0.6] && headset.value == 0.6)
case "restore-failure":
  useSpeakers()
  useHeadset()
  speakers.failWrite = true
  precondition(session.finish() == 1)
  precondition(headset.writes == [0, 0.6] && speakers.writes == [1, 0])
default:
  fatalError("Unknown scenario")
}
precondition(speakers.listener == nil && headset.listener == nil)
print(scenario)
