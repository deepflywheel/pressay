import AppKit
import ApplicationServices
import Foundation

/**
 * Observe the passive event tap when the host pointer is pressed.
 *
 * It is separate from KeyMonitor, which requires swallowing the Pressay shortcut: `.listenOnly` is guaranteed by system capabilities.
 * This tap cannot be modified or discarded. The callback only copies the CGPoint and delivers it to the Helper's main RunLoop.
 * AX hit test, evidence adjudication, and IPC do not execute on the full system input path.
 */
final class HostPointerMonitor {
  static let shared = HostPointerMonitor()

  private var eventTap: CFMachPort?
  private var runLoopSource: CFRunLoopSource?
  private var tapRunLoop: CFRunLoop?
  private var thread: Thread?
  private var wantsRunning = false
  private let lock = NSLock()

  private init() {}

  var isRunning: Bool {
    lock.lock()
    defer { lock.unlock() }
    return eventTap != nil
  }

  func start() {
    guard AXIsProcessTrusted() else {
      stop()
      return
    }
    lock.lock()
    if wantsRunning {
      lock.unlock()
      return
    }
    wantsRunning = true
    lock.unlock()

    let worker = Thread { [weak self] in
      guard let self else { return }
      let loop = CFRunLoopGetCurrent()
      self.lock.lock()
      self.tapRunLoop = loop
      self.lock.unlock()
      guard self.installTap() else {
        self.lock.lock()
        self.wantsRunning = false
        self.tapRunLoop = nil
        self.thread = nil
        self.lock.unlock()
        return
      }
      guard self.isWanted() else {
        self.teardownTap()
        self.lock.lock()
        self.tapRunLoop = nil
        self.thread = nil
        self.lock.unlock()
        return
      }
      CFRunLoopRun()
      self.teardownTap()
      self.lock.lock()
      self.tapRunLoop = nil
      self.thread = nil
      self.lock.unlock()
    }
    worker.name = "ai.pressay.helper.pointertap"
    worker.qualityOfService = .userInteractive
    lock.lock()
    thread = worker
    lock.unlock()
    worker.start()
  }

  func stop() {
    lock.lock()
    wantsRunning = false
    let loop = tapRunLoop
    lock.unlock()
    guard let loop else { return }
    CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) { [weak self] in
      self?.teardownTap()
      CFRunLoopStop(loop)
    }
    CFRunLoopWakeUp(loop)
  }

  private func isWanted() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return wantsRunning
  }

  private func installTap() -> Bool {
    let mask =
      (1 << CGEventType.leftMouseDown.rawValue)
        | (1 << CGEventType.rightMouseDown.rawValue)
        | (1 << CGEventType.otherMouseDown.rawValue)
    guard
      let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .tailAppendEventTap,
        options: .listenOnly,
        eventsOfInterest: CGEventMask(mask),
        callback: { _, type, event, _ in
          HostPointerMonitor.shared.handle(type: type, event: event)
          return Unmanaged.passUnretained(event)
        },
        userInfo: nil
      )
    else { return false }

    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    lock.lock()
    eventTap = tap
    runLoopSource = source
    lock.unlock()
    return true
  }

  private func teardownTap() {
    lock.lock()
    let tap = eventTap
    let source = runLoopSource
    let loop = tapRunLoop
    eventTap = nil
    runLoopSource = nil
    lock.unlock()
    if let tap {
      CGEvent.tapEnable(tap: tap, enable: false)
      CFMachPortInvalidate(tap)
    }
    if let source, let loop {
      CFRunLoopRemoveSource(loop, source, .commonModes)
    }
  }

  private func handle(type: CGEventType, event: CGEvent) {
    switch type {
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
      lock.lock()
      let tap = eventTap
      lock.unlock()
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
      HostInputFocusObserver.shared.hostPointerDown(at: event.location)
    default:
      break
    }
  }
}
