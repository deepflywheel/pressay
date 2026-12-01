import AppKit
import CoreGraphics
import Foundation

/// Surface-anchored window position fact (The anchor is the delivery target, not the cursor).
///
/// Obtaining window geometry only through CGWindowList, without auxiliary functions:
/// AX call may be delayed by the target application, and this query is processed on the 500ms polling hot path.
/// CGWindowList is a read-only snapshot of the system synthesizer, and it is not blocked by any target application.
/// The coordinate system is consistent with the DIP layout of Electron: the origin is in the upper left corner of the main display, y-axis is downward, and the unit of measurement is points.
enum WindowAnchor {
  /// `pid` The target is frozen upon giving; by default, it checks the foreground application, `excludePid` is used to execute Pressay
  /// Exclude anchor points—the surface must remain stationary when the user clicks on the capsule or Hub.
  static func query(pid requestedPid: pid_t?, excludePid: pid_t?) -> [String: Any] {
    let targetPid: pid_t
    if let requestedPid {
      targetPid = requestedPid
    } else {
      guard let app = NSWorkspace.shared.frontmostApplication else {
        return ["found": false, "reason": "no_frontmost"]
      }
      if let excludePid, app.processIdentifier == excludePid {
        return ["found": false, "reason": "self"]
      }
      targetPid = app.processIdentifier
    }

    guard
      let windows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else {
      return ["found": false, "reason": "unavailable"]
    }

    // CGWindowList returns in chronological order; the first sufficiently large ordinary layer window with that PID is the anchor point.
    // Application usually uses toolbars with sizes like 1920×32. Anchoring them can lead to incorrect display, so it's better to prioritize other options.
    // The dimensions are clearly those of a "real window"; all return to the first visible window only when they are too small.
    // optionOnScreenOnly has excluded minimizing the window—minimizing means the anchor point is unresolvable, remaining in place.
    var fallback: CGRect? = nil
    for window in windows {
      guard
        let ownerPid = window[kCGWindowOwnerPID as String] as? Int, pid_t(ownerPid) == targetPid,
        let layer = window[kCGWindowLayer as String] as? Int, layer == 0,
        (window[kCGWindowAlpha as String] as? Double ?? 1) > 0,
        let boundsValue = window[kCGWindowBounds as String],
        let bounds = CGRect(dictionaryRepresentation: boundsValue as! CFDictionary),
        bounds.width >= 2, bounds.height >= 2
      else { continue }
      if bounds.width >= 64 && bounds.height >= 64 { return describe(bounds) }
      if fallback == nil { fallback = bounds }
    }
    if let fallback { return describe(fallback) }
    return ["found": false, "reason": "no_window"]
  }

  private static func describe(_ bounds: CGRect) -> [String: Any] {
    [
      "found": true,
      "x": bounds.origin.x,
      "y": bounds.origin.y,
      "width": bounds.width,
      "height": bounds.height,
    ]
  }
}
