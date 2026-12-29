import AppKit
import Carbon.HIToolbox
import Foundation

/// Snapshot of the input box for directly writing the observation window (delivery「Observation Window», dictionary).
///
/// This is the second path for reading the target text: the first path is `Selection.swift` reading the selection once in `T_press`.
/// This rule is only called upon in the `field-context` command. The main process only invokes it during window opening and window polling.
/// Separate the file from `FocusContext` deliberately: No control text values are read there, and the access control can be proven accordingly.
/// The delivery metadata path does not have the ability to read the main text.
///
/// Split AXValue according to AXSelectedTextRange, only return bounded selection ranges and their surrounding text; safe input boxes, non-editable controls, and
/// If the selection exceeds the limit, the main text will not be read. Instead, `readable: false` and the reason will be returned. Based on this, the main process will not open windows or make guesses.
enum FieldReader {
  private static let messagingTimeout: Float = 0.25
  /// Maximum number of UTF-16 code units in a snapshot.
  static let segmentLimit = 5_000

  private static func hasMarkedText(_ element: AXUIElement) -> Bool {
    var marked: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(element, "AXTextInputMarkedTextMarkerRange" as CFString, &marked)
    // Providers without this attribute use the observation layer's fallback.
    return result == .cannotComplete || (result == .success && marked != nil)
  }

  static func snapshot(expectedTargetId: String) -> [String: Any] {
    var payload: [String: Any] = ["readable": false]
    guard !expectedTargetId.isEmpty else { return ["readable": false, "reason": "target_unavailable"] }
    if let app = NSWorkspace.shared.frontmostApplication {
      payload["appName"] = app.localizedName ?? ""
      payload["appBundleId"] = app.bundleIdentifier ?? ""
      payload["appPid"] = app.processIdentifier
    }
    guard AXIsProcessTrusted() else {
      payload["reason"] = "accessibility_denied"
      return payload
    }
    if IsSecureEventInputEnabled() {
      payload["reason"] = "secure"
      payload["secure"] = true
      return payload
    }
    guard let element = FocusContext.focusedElement() else {
      payload["reason"] = "no_focus"
      return payload
    }
    AXUIElementSetMessagingTimeout(element, messagingTimeout)
    guard FocusContext.targetIdentity(of: element) == expectedTargetId else {
      payload["reason"] = "target_changed"
      return payload
    }
    payload["focusTargetId"] = expectedTargetId
    if FocusContext.isSecureField(element) {
      payload["reason"] = "secure"
      payload["secure"] = true
      return payload
    }
    payload["secure"] = false
    let editable = FocusContext.isEditableTextElement(element)
    payload["editable"] = editable
    guard editable else {
      payload["reason"] = "not_editable"
      return payload
    }
    guard let range = selectedRange(element), range.location >= 0, range.length >= 0 else {
      payload["reason"] = "selection_unavailable"
      return payload
    }
    guard range.length <= segmentLimit else {
      payload["reason"] = "selection_too_long"
      return payload
    }
    if hasMarkedText(element) {
      payload["reason"] = "composing"
      return payload
    }
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &value) == .success,
          let content = value as? String else {
      payload["reason"] = "value_unavailable"
      return payload
    }
    if hasMarkedText(element) {
      payload["reason"] = "composing"
      return payload
    }
    guard let local = localContent(content, range: range) else {
      payload["reason"] = "selection_unavailable"
      return payload
    }
    payload["fullFieldContent"] = local
    let before = slice(content as NSString, from: max(0, range.location - segmentLimit), to: range.location)
    payload["cursorOffset"] = (before as NSString).length + range.length
    payload["readable"] = true
    return payload
  }

  static func localContent(_ content: String, range: CFRange) -> String? {
    let text = content as NSString
    guard range.location >= 0, range.length >= 0, range.length <= segmentLimit,
          range.location <= text.length, range.length <= text.length - range.location else { return nil }
    let before = slice(text, from: max(0, range.location - segmentLimit), to: range.location)
    let selected = text.substring(with: NSRange(location: range.location, length: range.length))
    let end = range.location + range.length
    let after = slice(text, from: end, to: end + min(segmentLimit, text.length - end))
    return before + selected + after
  }

  private static func selectedRange(_ element: AXUIElement) -> CFRange? {
    var value: CFTypeRef?
    guard
      AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &value)
      == .success,
      let value,
      CFGetTypeID(value) == AXValueGetTypeID()
    else { return nil }
    let axValue = value as! AXValue
    var range = CFRange()
    guard AXValueGetType(axValue) == .cfRange, AXValueGetValue(axValue, .cfRange, &range) else {
      return nil
    }
    return range
  }

  /// UTF-16 and AX/JS use the same format; edge proxies discard the entire message, not even generating a single emoji.
  private static func slice(_ text: NSString, from: Int, to: Int) -> String {
    var start = from
    var end = to
    if start < end, (0xDC00 ... 0xDFFF).contains(text.character(at: start)) { start += 1 }
    if end > start, (0xD800 ... 0xDBFF).contains(text.character(at: end - 1)) { end -= 1 }
    return text.substring(with: NSRange(location: start, length: end - start))
  }
}
