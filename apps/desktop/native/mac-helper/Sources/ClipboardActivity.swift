import Foundation

/// App Nap is suppressed only during clipboard operations; after completion, system scheduling rights are returned, without preventing the system from sleeping idle.
final class ClipboardActivity {
  private var token: NSObjectProtocol? = ProcessInfo.processInfo.beginActivity(
    options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Complete user-requested clipboard delivery")

  func finish() {
    guard let token else { return }
    self.token = nil
    ProcessInfo.processInfo.endActivity(token)
  }

  deinit { finish() }
}
