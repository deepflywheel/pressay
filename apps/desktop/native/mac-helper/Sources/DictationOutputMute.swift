import AudioToolbox
import CoreAudio
import Darwin

enum DictationOutputMute {
  private struct Change<T: Equatable & ExpressibleByIntegerLiteral> {
    let device: AudioDeviceID
    let selector: AudioObjectPropertySelector
    let previous: T
    let muted: T

    func restore() -> Bool {
      guard let current: T = read(device, selector) else { return false }
      // A manual adjustment during recording takes precedence over restoration.
      return current != muted || write(device, selector, previous)
    }
  }

  static func run() -> Int32 {
    var seen = Set<AudioDeviceID>()
    var restore: [() -> Bool] = []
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
      guard let device: AudioDeviceID = read(
        AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice,
        scope: kAudioObjectPropertyScopeGlobal
      ), device != kAudioObjectUnknown, seen.insert(device).inserted else { continue }

      let mute = kAudioDevicePropertyMute
      if let value: UInt32 = read(device, mute) {
        if value != 0 { continue }
        if write(device, mute, UInt32(1)) {
          restore.append(Change(device: device, selector: mute, previous: value, muted: 1).restore)
          continue
        }
      }

      // Some output devices offer volume control but no mute control.
      let volume = kAudioHardwareServiceDeviceProperty_VirtualMainVolume
      if let value: Float32 = read(device, volume), value > 0, write(device, volume, Float32(0)) {
        restore.append(Change(device: device, selector: volume, previous: value, muted: 0).restore)
      }
    }
    var failed = false
    for change in restore.reversed() where !change() { failed = true }
    return failed ? 1 : 0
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
