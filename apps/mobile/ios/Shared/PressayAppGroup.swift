import Foundation
import notify

/**
 * Unique read-only entry for App Group identifier (shared by the host app and keyboard extension).
 *
 * Values come from the build phase: `Config/Pressay.xcconfig` defines `DF_APP_GROUP`, for each target.
 * Info.plist is provided in `DFAppGroup` format, and entitlements are requested using the same variable. There are three instances of this in the code.
 * Therefore, no `group.` literals appear in the code anymore—they were previously scattered across 5 source files, replaced by developers
 * The account requires 16 manual changes, and these modifications can only be kept in the Git working directory. Each commit must involve manual selection of the changes.
 *
 * FatalError: The App Group is the only communication interface between the host app and the keyboard. Silently return.
 * `.standard` will cause both processes to write their local preferences separately, resulting in a situation where "the request is sent but no one receives it".
 * That kind of failure is much harder to diagnose than a sudden crash, and it can only be caused by a missing key in the build configuration.
 *
 * The following two `fatalError`s are for those who manage the build configuration. They never appear on the screen: they are only used when a key is missed in the build configuration.
 * Triggering, and that kind of construction fails on the development machine even before being installed on any user's phone. Intentionally not localized.
 * Placing them in a three-language script table will only cause the "User-Visible Copy" table to be mixed with diagnostic entries that will never be translated.
 */
enum PressayAppGroup {
  static let identifier: String = {
    guard let value = Bundle.main.object(forInfoDictionaryKey: "DFAppGroup") as? String,
          !value.isEmpty, value != "$(DF_APP_GROUP)" else {
      fatalError("Info.plist 缺少 DFAppGroup；检查 Config/Pressay.xcconfig 是否已接入本 target")
    }
    return value
  }()

  static var defaults: UserDefaults {
    guard let defaults = UserDefaults(suiteName: identifier) else {
      fatalError("无法打开 App Group \(identifier)；检查 entitlements 是否申请了同一个组")
    }
    return defaults
  }

  static var containerURL: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier)
  }
}

/**
 * Volume during listening: The status value of each audio block recorded by the host app is sent to Darwin notifications, and when received by the keyboard, it is transmitted to the interface.
 * It is just an interface signal: not saved to disk, not placed in the run directory, and does not carry the main text.
 * The low state value of 32 bits represents the bit type of the volume Float, while the high 32 bits are an incremental serial number. This ensures that two consecutive frames with the same volume are also considered as a new notification.
 */
enum PressayLevelSignal {
  static let name = "ai.pressay.keyboard.level"

  /** Same formula as Android (PressayVoiceClient.pcmLevel, surface runtime): Root mean square converted to decibels, (dBFS + 40) / 40 ranges from 0–1. */
  static func level(meanSquare: Double) -> Float {
    guard meanSquare > 0 else { return 0 }
    let decibels = 20 * log10(meanSquare.squareRoot())
    return Float(min(1, max(0, (decibels + 40) / 40)))
  }

  private static let lock = NSLock()
  private static var postToken: Int32?
  private static var sequence: UInt32 = 0

  static func post(_ level: Float) {
    lock.lock()
    defer { lock.unlock() }
    if postToken == nil {
      var token: Int32 = 0
      guard notify_register_check(name, &token) == UInt32(NOTIFY_STATUS_OK) else { return }
      postToken = token
    }
    guard let token = postToken else { return }
    sequence &+= 1
    notify_set_state(token, UInt64(sequence) << 32 | UInt64(level.bitPattern))
    notify_post(name)
  }

  /** The callback is called on the given queue, and the latest volume value is obtained; the returned token is passed to `stopObserving`. */
  static func observe(on queue: DispatchQueue, _ handler: @escaping (Float) -> Void) -> Int32? {
    var token: Int32 = 0
    let status = notify_register_dispatch(name, &token, queue) { token in
      var state: UInt64 = 0
      guard notify_get_state(token, &state) == UInt32(NOTIFY_STATUS_OK) else { return }
      handler(Float(bitPattern: UInt32(truncatingIfNeeded: state)))
    }
    return status == UInt32(NOTIFY_STATUS_OK) ? token : nil
  }

  static func stopObserving(_ token: Int32) {
    notify_cancel(token)
  }
}
