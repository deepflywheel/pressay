import Foundation

/**
 * The single run input lifecycle of KeyboardViewController.
 *
 * The controller only writes start/commit/stop/cancel mailbox after a successful transfer here; double-touching,
 * Late callback or old requestId prevents sending a second final state to the host.
 */
struct PressayKeyboardCaptureLifecycle {
  enum State: Equatable {
    case idle
    case prepared(String)
    case committed(String)
    case stopping(String)
  }

  private(set) var state: State = .idle

  mutating func prepare(_ requestId: String) -> Bool {
    guard !requestId.isEmpty, state == .idle else { return false }
    state = .prepared(requestId)
    return true
  }

  mutating func restore(_ requestId: String, committed: Bool, stopping: Bool) -> Bool {
    guard !requestId.isEmpty, state == .idle else { return false }
    if stopping {
      state = .stopping(requestId)
    } else if committed {
      state = .committed(requestId)
    } else {
      state = .prepared(requestId)
    }
    return true
  }

  mutating func commit(_ requestId: String) -> Bool {
    guard state == .prepared(requestId) else { return false }
    state = .committed(requestId)
    return true
  }

  mutating func stop(_ requestId: String) -> Bool {
    guard state == .prepared(requestId) || state == .committed(requestId) else { return false }
    state = .stopping(requestId)
    return true
  }

  mutating func cancel(_ requestId: String) -> Bool {
    guard state == .prepared(requestId)
      || state == .committed(requestId)
      || state == .stopping(requestId) else { return false }
    state = .idle
    return true
  }

  mutating func finish(_ requestId: String?) {
    guard let requestId else { state = .idle; return }
    if state == .prepared(requestId)
      || state == .committed(requestId)
      || state == .stopping(requestId) {
      state = .idle
    }
  }
}
