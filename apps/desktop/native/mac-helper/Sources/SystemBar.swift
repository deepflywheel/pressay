import AppKit
import ApplicationServices
import Foundation

/// Is the system bar (Dock) currently drawn at the bottom of a screen?
///
/// Take the bottom edge of the bottom surface as the reference, and what matters is the actual coordinates of the upper edge of the Dock, not just whether it is present or not.
/// The `visibleFrame` in AppKit cannot be replaced: when the system automatically hides the Dock, it completely exposes the entire Dock area.
/// The lower edge of the available area is the physical bottom edge, so the "present" and "absent" will calculate the same number.
/// When hovering to bring up the Dock, the surface remains stationary, which is the reason why the boolean-only version is ineffective.
///
/// The criterion is where the Dock is currently displayed, not which mode it is in: automatically hidden, full-screen override, or hover-activated.
/// So, three causes that converge into one fact, answered all at once—better than "reading preference + scanning the entire screen"
/// Short and accurate. The conclusion remains unchanged when the pointer skips the bottom edge and the Dock does not rise, so it also fails to bring the cursor into position.
///
/// Reading the external rectangle in the Dock with accessibility features is an explicit exception to the rule of "anchor point hot path does not touch AX".
/// That discipline prevents the system from being delayed by the message loop used by the target. The Dock, being a system process, has a latency of 0.076 milliseconds in actual measurements.
/// p95: 0.095ms, which is an order of magnitude cheaper than the full-screen window list snapshot (median 0.56ms, worst 32ms).
/// It's also cheap enough to be able to trigger animations. If the message times out, it will still be explicitly blocked, and if it breaks, it will only return a conservative answer.
enum SystemBar {
  /// The animation is triggered in approximately 300ms; this duration allows the upper edge to converge before it becomes visible to the human eye.
  private static let sampleInterval: TimeInterval = 0.033
  private static let messagingTimeout: Float = 0.2
  /// The pointer moves this way, and the quick collection starts: The activation of the system bar can only be triggered by a pointer close to the bottom edge.
  private static let hotBandHeight: CGFloat = 200
  /// After the last geometric transformation, it has taken so long to continue the fast sampling that the latter half of the animation should not fall off abruptly.
  private static let hotTail: TimeInterval = 0.5
  /// The cold zone still updates every so many frames: changing the Dock size, entering and exiting full screen without passing through the bottom pointer.
  private static let coldSampleEvery = 15

  private static var watchId = 0
  private static var watchedDisplay: CGRect?
  private static var lastState: Occupancy?
  private static var timer: Timer?
  private static var tick = 0
  private static var lastChangeAt = Date.distantPast

  /// The system bar is currently occupying the space at the bottom of this screen.
  ///
  /// `top` Cannot be simplified into a boolean: When automatically hidden, the system expands the entire Dock strip, leaving only the lower edge of the usable area.
  /// It's the physical bottom edge. Just knowing that it's there doesn't tell us where it is—that is, no changes made in version 0.9 had any effect.
  /// Reason. The upper edge can only be measured by the native layer and then handed over.
  enum Occupancy: Equatable {
    /// Not on the bottom edge of this screen: physical bottom edge of the surface.
    case absent
    /// Present and measure the upper limit.
    case present(top: Double)
    /// Present but unable to measure geometrically (accessibility not authorized): The caller returns to the available area of the system; the entrance should be a bit higher.
    case presentUnknown

    var payload: [String: Any] {
      switch self {
      case .absent: return ["occupied": false]
      case .present(let top): return ["occupied": true, "top": top]
      case .presentUnknown: return ["occupied": true]
      }
    }
  }

  /// Subscribe to the system bar facts on this screen and immediately display the current value; `display` is the DIP coordinate of Electron.
  static func watch(display: CGRect, id: Int) -> [String: Any] {
    watchId = id
    watchedDisplay = display
    let state = occupancy(display)
    lastState = state
    startTimer()
    return state.payload
  }

  private static func startTimer() {
    guard timer == nil else { return }
    let timer = Timer(timeInterval: sampleInterval, repeats: true) { _ in sample() }
    // Common pattern: Menu tracking or window dragging also continues sampling, which is exactly when the Dock is most frequently called upon.
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  /// Report only when the conclusion changes; under steady-state conditions, this channel is completely quiet.
  private static func sample() {
    guard let display = watchedDisplay else { return }
    tick &+= 1
    guard isHot(display) || tick % coldSampleEvery == 0 else { return }
    let state = occupancy(display)
    guard state != lastState else { return }
    lastState = state
    lastChangeAt = Date()
    var payload = state.payload
    payload["type"] = "system-bar"
    payload["watchId"] = watchId
    HelperProtocol.emit(payload)
  }

  /**
   * Should we really measure the geometry this time?
   *
   * Approximately 0.4% of the time for a single core (the timer itself accounts for only 0.15%), and the invocation can only occur when the pointer is close to the bottom.
   * The cold zone holds the position according to `coldSampleEvery` without changing at the bottom (changing the Dock size, entering and exiting the full screen).
   *
   * The pointer here only determines the **speed of sampling**, while the location of drops is determined by the geometric dimensions of the system column from beginning to end:
   * When the pointer skips the bottom edge and the system bar does not rise, the conclusion remains unchanged, with no movement on the surface.
   */
  private static func isHot(_ display: CGRect) -> Bool {
    if Date().timeIntervalSince(lastChangeAt) < hotTail { return true }
    guard let pointer = CGEvent(source: nil)?.location else { return true }
    return pointer.y >= display.maxY - hotBandHeight
      && pointer.y <= display.maxY
      && pointer.x >= display.minX
      && pointer.x <= display.maxX
  }

  private static func occupancy(_ display: CGRect) -> Occupancy {
    // If not readable, handle as present: The surface remains visible and clickable above the system bar, but inverting it would permanently hide the entry in the Dock.
    guard let bar = dockFrame() else { return .presentUnknown }
    // When collapsed, the Dock is positioned outside the lower edge of the screen (or completely collapses into a zero rectangle); neither of these states indicates that it is present.
    guard bar.width > 1, bar.height > 1 else { return .absent }
    guard bar.intersects(display.insetBy(dx: 1, dy: 1)) else { return .absent }
    return .present(top: bar.origin.y)
  }

  /**
   * Cache the AX handle of the Dock process until it becomes invalid.
   *
   * The cost of not caching is substantial: `runningApplications(withBundleIdentifier:)` needs to enumerate the entire machine
   * Running application, sampling every 33ms. Measured result shows that the performance improvement from 0.2% on single-core to 1.5%.
   * After the Dock crashes and restarts, the old handles will start reporting errors, and only then will they be re-parse once.
   */
  private static var cachedDock: AXUIElement?

  private static func dockElement() -> AXUIElement? {
    if let cachedDock { return cachedDock }
    guard
      let dock = NSRunningApplication
        .runningApplications(withBundleIdentifier: "com.apple.dock").first
    else { return nil }
    let application = AXUIElementCreateApplication(dock.processIdentifier)
    AXUIElementSetMessagingTimeout(application, messagingTimeout)
    cachedDock = application
    return application
  }

  /// The external rectangular area of Dock, with the top-left origin, uses the same coordinate system as the DIP layout of Electron.
  private static func dockFrame() -> CGRect? {
    guard let application = dockElement() else { return nil }
    var children: CFTypeRef?
    guard
      AXUIElementCopyAttributeValue(application, kAXChildrenAttribute as CFString, &children)
      == .success,
      let list = (children as? [AXUIElement])?.first
    else {
      // Handle failure (Dock restart): Discard the cache and re-parse the next time.
      cachedDock = nil
      return nil
    }

    var position: CFTypeRef?
    var size: CFTypeRef?
    guard
      AXUIElementCopyAttributeValue(list, kAXPositionAttribute as CFString, &position) == .success,
      AXUIElementCopyAttributeValue(list, kAXSizeAttribute as CFString, &size) == .success
    else { return nil }

    var origin = CGPoint.zero
    var extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &origin)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    return CGRect(origin: origin, size: extent)
  }
}
