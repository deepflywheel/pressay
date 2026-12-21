import AudioToolbox
import CoreAudio
import Darwin
import Dispatch

final class DictationOutputMute {
  // Core Audio delivers changes asynchronously, without identifying the writer.
  // Serialize notifications, polling and EOF on the same queue.
  struct Output {
    private enum State { case pending, muting, muted, released }

    let refresh: (_ isDefault: Bool) -> Void
    let finish: () -> Bool

    init() {
      refresh = { _ in }
      finish = { true }
    }

    init?<Value: Equatable>(
      muted: Value, read: @escaping () -> Value?, write: @escaping (Value) -> Bool,
      observe: (@escaping () -> Void) -> (() -> Void)?
    ) {
      guard let previous = read() else { return nil }
      var state: State = previous == muted ? .released : .pending
      var receivedEcho = false
      let unsubscribe = state == .released ? nil : observe {
        // Only one notification can belong to our write. Further notifications
        // count even if the user already toggled back before we could read.
        guard (state == .muting || state == .muted), !receivedEcho else {
          state = .released
          return
        }
        receivedEcho = true
        guard let value = read() else { return }
        if value == muted { state = .muted }
        else if state == .muted || value != previous { state = .released }
      }

      refresh = { isDefault in
        guard state != .released, let value = read() else { return }
        switch state {
        case .pending:
          guard value == previous else { state = .released; return }
          guard isDefault else { return }
          state = .muting
          if !write(muted) {
            state = .pending
          } else if state == .muting, read() == muted {
            state = .muted
          }
        case .muting:
          if value == muted { state = .muted }
          else if value != previous { state = .released }
        case .muted:
          if value != muted { state = .released }
        case .released:
          break
        }
      }

      // HAL writes can return before a device applies the change. Give an
      // in-flight write a bounded chance to settle, including on immediate EOF.
      func settled(after oldValue: Value?) -> Value? {
        for _ in 0..<20 {
          if let value = read(), value != oldValue { return value }
          usleep(5_000)
        }
        return read()
      }

      finish = {
        defer { unsubscribe?() }
        guard state == .muting || state == .muted else { return true }
        guard let value = settled(after: state == .muting ? previous : nil) else { return false }
        guard value == muted else { return true }
        guard write(previous), let restored = settled(after: muted) else { return false }
        return restored != muted
      }
    }
  }

  private var outputs: [AudioDeviceID: Output] = [:]

  func refresh(_ device: AudioDeviceID?, makeOutput: (AudioDeviceID) -> Output?) {
    if let device, device != kAudioObjectUnknown, outputs[device] == nil {
      outputs[device] = makeOutput(device)
    }
    // Keep checking inactive devices too. Never reclaim a manual change on a switch back.
    for (id, output) in outputs { output.refresh(id == device) }
  }

  func finish() -> Int32 {
    var failed = false
    for output in outputs.values where !output.finish() { failed = true }
    outputs.removeAll()
    return failed ? 1 : 0
  }

  static func run() -> Int32 {
    let queue = DispatchQueue(label: "pressay.output-mute")
    let session = DictationOutputMute()
    var pipe = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
    var delay: Int32 = 0
    while true {
      let status = poll(&pipe, 1, delay)
      if status > 0 { break }
      if status < 0 {
        if errno == EINTR { continue }
        break
      }
      delay = 250
      queue.sync {
        let device: AudioDeviceID? = read(
          AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice,
          scope: kAudioObjectPropertyScopeGlobal
        )
        session.refresh(device) { output($0, queue: queue) }
      }
    }
    return queue.sync { session.finish() }
  }

  private static func output(_ device: AudioDeviceID, queue: DispatchQueue) -> Output? {
    let mute = kAudioDevicePropertyMute
    var property = address(mute, kAudioDevicePropertyScopeOutput)
    if AudioObjectHasProperty(device, &property) {
      // A read-only mute still takes precedence over the volume fallback.
      guard let value: UInt32 = read(device, mute) else { return nil }
      if value != 0 { return Output() }
      var writable = DarwinBoolean(false)
      guard AudioObjectIsPropertySettable(device, &property, &writable) == noErr else { return nil }
      if writable.boolValue {
        return output(device, mute, muted: UInt32(1), queue: queue)
      }
    }
    return output(
      device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, muted: Float32(0), queue: queue)
  }

  private static func output<Value: Equatable & ExpressibleByIntegerLiteral>(
    _ device: AudioDeviceID, _ selector: AudioObjectPropertySelector,
    muted: Value, queue: DispatchQueue
  ) -> Output? {
    Output(
      muted: muted,
      read: { read(device, selector) },
      write: { write(device, selector, $0) },
      observe: { changed in
        var property = address(selector, kAudioDevicePropertyScopeOutput)
        let listener: AudioObjectPropertyListenerBlock = { _, _ in changed() }
        guard AudioObjectAddPropertyListenerBlock(device, &property, queue, listener) == noErr
        else { return nil }
        return { _ = AudioObjectRemovePropertyListenerBlock(device, &property, queue, listener) }
      }
    )
  }

  private static func address(
    _ selector: AudioObjectPropertySelector,
    _ scope: AudioObjectPropertyScope
  ) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
      mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
  }

  private static func read<T: ExpressibleByIntegerLiteral>(
    _ device: AudioObjectID,
    _ selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope = kAudioDevicePropertyScopeOutput
  ) -> T? {
    var property = address(selector, scope)
    var size = UInt32(MemoryLayout<T>.size)
    var value: T = 0
    let status = withUnsafeMutableBytes(of: &value) { buffer in
      AudioObjectGetPropertyData(device, &property, 0, nil, &size, buffer.baseAddress!)
    }
    return status == noErr ? value : nil
  }

  private static func write<T>(
    _ device: AudioObjectID, _ selector: AudioObjectPropertySelector, _ newValue: T
  ) -> Bool {
    var property = address(selector, kAudioDevicePropertyScopeOutput)
    var value = newValue
    return withUnsafeBytes(of: &value) { buffer in
      AudioObjectSetPropertyData(device, &property, 0, nil, UInt32(buffer.count), buffer.baseAddress!)
    } == noErr
  }
}
