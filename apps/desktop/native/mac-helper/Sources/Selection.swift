import AppKit
import Carbon.HIToolbox
import Foundation

/// Selection reading: The only content read before writing is the selected text at the moment of `T_press`.
///
/// Separate the file from `FocusContext` deliberately: The promise there is "not to read any control text values", and the access control can prove this accordingly.
/// The delivery metadata path does not have the ability to read the main content; the ability to read the selection area only exists here, only in `selection`.
/// Called on the command, the main process is executed only once at `T_press`. The second read path after writing is `FieldReader.swift`.
/// The direct observation window, also included in the delivery metadata files.
///
/// Read-only AXSelectedText: Do not read AXValue, do not read the text near the cursor, do not use synthesis and copy to retrieve—
/// Some editors copy an entire line when nothing is selected. Guessing the selection could insert the instruction itself into the target.
enum SelectionReader {
  private static let messagingTimeout: Float = 0.25

  /// Return to `["selectedText": String]`; no key found or empty, so no key is included, only `reason` is present. The main process handles it as if there is no selection and records the reason.
  static func snapshot() -> [String: Any] {
    guard AXIsProcessTrusted() else { return ["reason": "accessibility_denied"] }
    if IsSecureEventInputEnabled() { return ["reason": "secure_input"] }
    guard let element = FocusContext.focusedElement() else { return ["reason": "no_focus"] }
    AXUIElementSetMessagingTimeout(element, messagingTimeout)
    if FocusContext.isSecureField(element) { return ["reason": "secure_field"] }
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, kAXSelectedTextAttribute as CFString, &value)
    if status == .success {
      guard let text = value as? String, !text.isEmpty else { return ["reason": "empty", "role": role(of: element)] }
      return ["selectedText": text]
    }
    // The focus element in the Web area (Safari/Chromium) often does not support AXSelectedText, and only exposes the text selection range.
    // Replace the selected text with the range of selections, and what is read is still the selection itself.
    if let text = selectedTextViaMarkerRange(element), !text.isEmpty { return ["selectedText": text] }
    return ["reason": "attribute_unavailable", "axStatus": Int(status.rawValue), "role": role(of: element)]
  }

  private static func selectedTextViaMarkerRange(_ element: AXUIElement) -> String? {
    var range: CFTypeRef?
    guard
      AXUIElementCopyAttributeValue(element, "AXSelectedTextMarkerRange" as CFString, &range) == .success,
      let range
    else { return nil }
    var text: CFTypeRef?
    guard
      AXUIElementCopyParameterizedAttributeValue(
        element, "AXStringForTextMarkerRange" as CFString, range, &text) == .success
    else { return nil }
    return text as? String
  }

  /// Only role names (structured metadata, not body text) are used to diagnose "which controls cannot read the selection."
  private static func role(of element: AXUIElement) -> String {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &value) == .success else {
      return "unknown"
    }
    return (value as? String) ?? "unknown"
  }
}
