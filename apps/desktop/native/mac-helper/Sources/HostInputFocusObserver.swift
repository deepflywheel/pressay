import AppKit
import ApplicationServices
import Foundation

/**
 * Host- editable text focus observer.
 *
 * "focused-element / focused-window" is the main signal; the independent passive "pointer tap" provides coordinate hit backtracking.
 * Two signals are unified into four states: read-only, editable, secure, focus, and parent-child relationships. No text is read.
 * Selection, window title, or URL. All AX calls are executed on the Helper main RunLoop.
 */
final class HostInputFocusObserver {
  static let shared = HostInputFocusObserver()
  private static let pointerHitDelay: TimeInterval = 0.02
  private static let settledFocusDelay: TimeInterval = 0.16

  private var activationToken: NSObjectProtocol?
  private var observer: AXObserver?
  private var applicationElement: AXUIElement?
  private var registeredNotifications: [CFString] = []
  private var observedPid: pid_t?
  private var pointerEvidence: EditableFocusEvidence?
  private var lastFocused: Bool?
  private var refreshSequence = 0
  private var pointerSequence = 0
  private var notificationSequence = 0
  /// Handle focus refresh requests received during the intermediate text retrieval period, and perform another check after reading the data.
  private var refreshDeferredByPaste = false

  private init() {}

  func start() {
    guard activationToken == nil else {
      refresh()
      return
    }
    activationToken = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.bindFrontmostApplication()
    }
    syncPointerMonitor()
    bindFrontmostApplication()
  }

  func stop() {
    if let activationToken {
      NSWorkspace.shared.notificationCenter.removeObserver(activationToken)
    }
    activationToken = nil
    pointerSequence &+= 1
    HostPointerMonitor.shared.stop()
    unbind()
    publish(false)
  }

  /** When permission polling is synchronized to the Helper, it re-converges, overriding the ongoing authorization and revocation processes. */
  func refresh() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { [weak self] in self?.refresh() }
      return
    }
    syncPointerMonitor()
    guard AXIsProcessTrusted() else {
      unbind()
      publish(false)
      return
    }
    guard let frontmost = NSWorkspace.shared.frontmostApplication else {
      unbind()
      publish(false)
      return
    }
    if observedPid != frontmost.processIdentifier {
      bindFrontmostApplication()
    }
  }

  /** The passive pointer tap hot path only copies coordinates; the actual hit test returns asynchronously to the main RunLoop. */
  func hostPointerDown(at position: CGPoint) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.pointerSequence &+= 1
      let sequence = self.pointerSequence
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.pointerHitDelay) { [weak self] in
        guard let self, self.pointerSequence == sequence else { return }
        self.resolvePointerDown(at: position, sequence: sequence)
      }
    }
  }

  /** Tab is used only as a focus navigation signal; it does not read regular input keys or characters. */
  func hostFocusNavigation() {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.pointerSequence &+= 1
      self.pointerEvidence = nil
      self.scheduleSettledFocusRefresh()
    }
  }

  fileprivate func refreshFocusedElement() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { [weak self] in self?.refreshFocusedElement() }
      return
    }
    // During the intermediate processing of target data, no AX queries are sent to it (TextInjector.isAwaitingRead): Only recorded, to be processed after reading the data.
    if TextInjector.isAwaitingRead {
      refreshDeferredByPaste = true
      return
    }
    guard AXIsProcessTrusted() else {
      pointerEvidence = nil
      publish(false)
      return
    }
    guard
      let observedPid,
      let frontmost = NSWorkspace.shared.frontmostApplication,
      frontmost.processIdentifier == observedPid
    else {
      bindFrontmostApplication()
      return
    }
    applyFocusedEvidence(FocusContext.focusedEvidence())
  }

  /** Focus notifications within the same RunLoop batch are only triggered once for cross-process AX queries. */
  fileprivate func hostFocusNotification() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { [weak self] in self?.hostFocusNotification() }
      return
    }
    notificationSequence &+= 1
    let sequence = notificationSequence
    DispatchQueue.main.async { [weak self] in
      guard let self, self.notificationSequence == sequence else { return }
      self.refreshFocusedElement()
    }
  }

  /** After the final paste, focus refresh is delayed during the waiting period. */
  func resumeAfterPaste() {
    guard refreshDeferredByPaste else { return }
    refreshDeferredByPaste = false
    refreshFocusedElement()
  }

  private func resolvePointerDown(at position: CGPoint, sequence: Int) {
    if TextInjector.isAwaitingRead {
      refreshDeferredByPaste = true
      return
    }
    guard AXIsProcessTrusted() else {
      pointerEvidence = nil
      publish(false)
      return
    }
    if
      observedPid != NSWorkspace.shared.frontmostApplication?.processIdentifier
      || observedPid == nil
    {
      bindFrontmostApplication()
    }
    guard let observedPid else {
      pointerEvidence = nil
      publish(false)
      return
    }

    refreshSequence &+= 1
    let evidence = FocusContext.hitTestEvidence(
      at: position,
      expectedPid: observedPid
    )
    pointerEvidence = evidence == .editable ? .editable : nil
    publish(evidence == .editable)

    let remainingDelay = Self.settledFocusDelay - Self.pointerHitDelay
    let refresh = refreshSequence
    DispatchQueue.main.asyncAfter(deadline: .now() + remainingDelay) { [weak self] in
      guard
        let self,
        self.pointerSequence == sequence,
        self.refreshSequence == refresh
      else { return }
      self.refreshFocusedElement()
    }
  }

  private func applyFocusedEvidence(_ evidence: EditableFocusEvidence) {
    switch evidence {
    case .editable:
      publish(true)
    case .secure, .nonEditable:
      pointerEvidence = nil
      publish(false)
    case .unknown:
      // Hosts like Waterfox and Lark only report the outer Web container as the focus; coordinates are hit during the same interaction.
      // The evidence from the editor remains valid until the next click, focus navigation, or application switch.
      publish(pointerEvidence == .editable)
    }
  }

  private func bindFrontmostApplication() {
    unbind()
    guard
      AXIsProcessTrusted(),
      let frontmost = NSWorkspace.shared.frontmostApplication,
      !isPressay(frontmost.bundleIdentifier)
    else {
      publish(false)
      return
    }

    let pid = frontmost.processIdentifier
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, 0.25)
    applicationElement = application
    observedPid = pid

    // The unsubscribed applications still retain the binding, with coordinate hit backtracking responsible; not due to observer
    // If the registration fails, the entire detection capability is deemed invalid.
    var createdObserver: AXObserver?
    if
      AXObserverCreate(pid, hostInputFocusCallback, &createdObserver) == .success,
      let createdObserver
    {
      for notification in [
        kAXFocusedUIElementChangedNotification as CFString,
        kAXFocusedWindowChangedNotification as CFString,
      ] {
        if
          AXObserverAddNotification(
            createdObserver,
            application,
            notification,
            nil
          ) == .success
        {
          registeredNotifications.append(notification)
        }
      }
      if !registeredNotifications.isEmpty {
        observer = createdObserver
        CFRunLoopAddSource(
          CFRunLoopGetMain(),
          AXObserverGetRunLoopSource(createdObserver),
          .commonModes
        )
      }
    }
    scheduleSettledFocusRefresh()
  }

  private func scheduleSettledFocusRefresh() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { [weak self] in self?.scheduleSettledFocusRefresh() }
      return
    }
    refreshSequence &+= 1
    let sequence = refreshSequence
    refreshFocusedElement()
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.settledFocusDelay) { [weak self] in
      guard let self, self.refreshSequence == sequence else { return }
      self.refreshFocusedElement()
    }
  }

  private func syncPointerMonitor() {
    if AXIsProcessTrusted() {
      HostPointerMonitor.shared.start()
    } else {
      HostPointerMonitor.shared.stop()
    }
  }

  private func unbind() {
    refreshSequence &+= 1
    notificationSequence &+= 1
    pointerEvidence = nil
    if let observer, let applicationElement {
      for notification in registeredNotifications {
        AXObserverRemoveNotification(observer, applicationElement, notification)
      }
      CFRunLoopRemoveSource(
        CFRunLoopGetMain(),
        AXObserverGetRunLoopSource(observer),
        .commonModes
      )
    }
    observer = nil
    applicationElement = nil
    registeredNotifications.removeAll()
    observedPid = nil
  }

  private func publish(_ focused: Bool) {
    guard lastFocused != focused else { return }
    lastFocused = focused
    HelperProtocol.emit([
      "type": "host-input-focus",
      "hostInputFocused": focused,
    ])
  }

  private func isPressay(_ bundleIdentifier: String?) -> Bool {
    bundleIdentifier?.hasPrefix("ai.pressay.desktop") == true
  }
}

private func hostInputFocusCallback(
  _ observer: AXObserver,
  _ element: AXUIElement,
  _ notification: CFString,
  _ refcon: UnsafeMutableRawPointer?
) {
  HostInputFocusObserver.shared.hostFocusNotification()
}
