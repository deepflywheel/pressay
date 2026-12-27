import AppKit
import Carbon.HIToolbox
import Foundation

enum EditableFocusEvidence: Equatable {
  case editable
  case secure
  case nonEditable
  case unknown
}

/// Collect delivery metadata: Front-end application, window identifiers, focus control presence, editability, and security input field determination.
///
/// Privacy Red Line: This document **must not** contain any control text values—no AXValue, no window titles, no web URLs.
/// The target text reading is handled by Selection, DictationContext, and FieldReader, which are responsible for selection, dictation corroboration, and post-writing observation, respectively.
/// Each calls its own command; the delivery metadata path does not read the body.
/// AX call may get stuck in the target application, so we iterate the depth limit. It's better to get less results than to hang up.
enum FocusContext {
  private static let maxTraversalDepth = 12
  private static let maxMenuTraversalDepth = 4
  private static let maxMenuTraversalNodes = 160

  /**
   * AX message timeout.
   *
   * The default timeout is in seconds, while the target application may not respond at any time. The key tap in version 0.4.1 is shared with AX calls.
   * The same runloop can cause a stuck target application to pause the entire system's typing for several seconds.
   * The tap has been moved to a separate thread, and the timeout for each element is now expressed in milliseconds:
   * Rather than a failed delivery assessment and downgrade, we won't let users wait for us.
   */
  private static let messagingTimeout: Float = 0.25

  private static func withTimeout(_ element: AXUIElement) -> AXUIElement {
    AXUIElementSetMessagingTimeout(element, messagingTimeout)
    return element
  }

  static func snapshot() -> [String: Any] {
    var payload: [String: Any] = [:]

    if let app = NSWorkspace.shared.frontmostApplication {
      payload["appName"] = app.localizedName ?? ""
      payload["appBundleId"] = app.bundleIdentifier ?? ""
      payload["appPid"] = app.processIdentifier
    }

    guard AXIsProcessTrusted() else {
      payload["accessibility"] = false
      return payload
    }
    payload["accessibility"] = true

    guard let element = focusedElement() else { return payload }

    if let pid = elementPid(of: element) {
      payload["focusTargetId"] = targetIdentity(of: element, pid: pid)
      if let window = ancestorWindow(of: element) {
        payload["windowId"] = "\(pid):\(CFHash(window))"
      }
    }
    payload["secure"] = isSecure(element)
    payload["editable"] = isEditable(element)
    if isReadOnlyWebInput(element) { payload["readOnly"] = true }
    return payload
  }

  static func focusedTargetIdentity() -> String? {
    guard AXIsProcessTrusted() else { return nil }
    guard let element = focusedElement() else { return nil }
    return targetIdentity(of: element)
  }

  static func targetIdentity(of element: AXUIElement) -> String? {
    guard let pid = elementPid(of: element) else { return nil }
    return targetIdentity(of: element, pid: pid)
  }

  /** The input field only accepts editable and non-sensitive text elements when activated, and does not display any main text. */
  static func isEditableTextElement(_ element: AXUIElement) -> Bool {
    evidence(for: element) == .editable
  }

  /** The focused-element may only point to the outer web container, so the value unknown must be retained instead of being set to false. */
  static func focusedEvidence() -> EditableFocusEvidence {
    if IsSecureEventInputEnabled() { return .secure }
    guard let element = focusedElement() else { return .unknown }
    return evidence(for: element)
  }

  /**
   * Perform an AX hit test on the global top left origin coordinates, then search along the finite parent level for the true editor.
   *
   * Hosts such as Waterfox and Lark will fix the focused-element in the Web container, but the coordinate hit can still be returned.
   * Text element or its placeholder node. This path does not read the element's body, description, title, or URL.
   */
  static func hitTestEvidence(
    at position: CGPoint,
    expectedPid: pid_t
  ) -> EditableFocusEvidence {
    guard AXIsProcessTrusted() else { return .unknown }
    if IsSecureEventInputEnabled() { return .secure }
    let systemWide = withTimeout(AXUIElementCreateSystemWide())
    var hitElement: AXUIElement?
    guard
      AXUIElementCopyElementAtPosition(
        systemWide,
        Float(position.x),
        Float(position.y),
        &hitElement
      ) == .success,
      let hitElement
    else { return .unknown }
    let element = withTimeout(hitElement)
    guard elementPid(of: element) == expectedPid else { return .nonEditable }
    let directEvidence = evidence(for: element)
    guard directEvidence == .unknown else { return directEvidence }
    return opaqueWindowEditCommandEvidence(for: element, pid: expectedPid)
  }

  /// Most applications expose focus from system-wide elements; some Electron applications only expose it within their own context.
  /// The application element returns AXFocusedUIElement. Both paths have been tried, but only the best results were collected.
  static func focusedElement() -> AXUIElement? {
    let systemWide = withTimeout(AXUIElementCreateSystemWide())
    var focusedRef: CFTypeRef?
    if
      AXUIElementCopyAttributeValue(systemWide, kAXFocusedUIElementAttribute as CFString, &focusedRef)
      == .success,
      let focusedRef
    {
      return withTimeout(focusedRef as! AXUIElement)
    }

    guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
    let application = withTimeout(AXUIElementCreateApplication(app.processIdentifier))
    focusedRef = nil
    guard
      AXUIElementCopyAttributeValue(
        application, kAXFocusedUIElementAttribute as CFString, &focusedRef) == .success,
      let focusedRef
    else { return nil }
    return withTimeout(focusedRef as! AXUIElement)
  }

  private static func elementPid(of element: AXUIElement) -> pid_t? {
    var pid = pid_t()
    return AXUIElementGetPid(element, &pid) == .success ? pid : nil
  }

  private static func targetIdentity(of element: AXUIElement, pid: pid_t) -> String {
    "\(pid):\(CFHash(element))"
  }

  private static func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
      return nil
    }
    return value as? String
  }

  private static func boolAttribute(_ element: AXUIElement, _ attribute: String) -> Bool? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
      return nil
    }
    return value as? Bool
  }

  private static func isEditable(_ element: AXUIElement) -> Bool {
    if boolAttribute(element, kAXEnabledAttribute) == false { return false }
    guard let role = stringAttribute(element, kAXRoleAttribute) else { return false }
    // The role of the text itself indicates that the user can edit it via the keyboard; it cannot be inferred from whether AXValue is writable.
    // Otherwise, controls such as Slider and Progress, which also have writable values, may be misidentified as input fields.
    if
      role == kAXTextFieldRole || role == kAXTextAreaRole || role == kAXComboBoxRole
      || role == kAXDateFieldRole || role == kAXTimeFieldRole
    {
      return true
    }
    // Contenteditable and custom rich text may use roles like Group, but this exposes the set selection range.
    // This question only checks whether the property can be set, without reading the selection or text.
    return isAttributeSettable(element, kAXSelectedTextRangeAttribute)
  }

  // WebKit leaves the selection writable even for a readonly HTML input.
  // Check only capability metadata. AXValue is never fetched, and an absent
  // attribute or an opaque/native editor is not proof of read-only focus.
  static func isReadOnlyWebInput(_ element: AXUIElement) -> Bool {
    guard let role = stringAttribute(element, kAXRoleAttribute),
          role == kAXTextFieldRole || role == kAXTextAreaRole,
          boolAttribute(element, "AXRequired") != nil else { return false }
    var writable = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) == .success,
          !writable.boolValue else { return false }
    var node = parent(of: element)
    for _ in 0 ..< maxTraversalDepth {
      guard let ancestor = node else { break }
      if stringAttribute(ancestor, kAXRoleAttribute) == "AXWebArea" { return true }
      node = parent(of: ancestor)
    }
    return false
  }

  /// The last checkpoint before delivery: The security input fields must never be filled with.
  static func isSecureField(_ element: AXUIElement) -> Bool { isSecure(element) }

  /// Only allow the native multiline editor shape. Web editors can expose the
  /// same role and settable attributes but silently discard a replacement.
  static func isNativeTextView(_ element: AXUIElement) -> Bool {
    guard
      stringAttribute(element, kAXRoleAttribute) == kAXTextAreaRole,
      // Editable AppKit text views may omit AXEnabled. The caller also checks
      // that the selected text is writable and that the selection is valid.
      boolAttribute(element, kAXEnabledAttribute) != false,
      let scroll = parent(of: element),
      stringAttribute(scroll, kAXRoleAttribute) == kAXScrollAreaRole
    else { return false }
    var current = parent(of: scroll)
    for _ in 0 ..< maxTraversalDepth {
      guard let node = current, let role = stringAttribute(node, kAXRoleAttribute) else { return false }
      if role == kAXWindowRole { return true }
      guard role == kAXGroupRole || role == kAXSplitGroupRole else { return false }
      current = parent(of: node)
    }
    return false
  }

  private static func isSecure(_ element: AXUIElement) -> Bool {
    stringAttribute(element, kAXSubroleAttribute) == "AXSecureTextField"
  }

  private static func isAttributeSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success
      && settable.boolValue
  }

  private static func evidence(for element: AXUIElement) -> EditableFocusEvidence {
    let directRole = stringAttribute(element, kAXRoleAttribute)
    var current: AXUIElement? = element
    var depth = 0
    var foundEditable = false
    while let node = current, depth < maxTraversalDepth {
      if isSecure(node) { return .secure }
      if isEditable(node) { foundEditable = true }
      guard let parent = parent(of: node) else { break }
      current = parent
      depth += 1
    }
    if foundEditable { return .editable }
    guard let directRole else { return .unknown }
    return isAmbiguousContainerRole(directRole) ? .unknown : .nonEditable
  }

  /**
   * Some Qt/Flutter/Chromium hybrid hosts will compress the entire editing area into an AXStandardWindow.
   *
   * This does not build a whitelist by application, window title, or framework; it only checks whether the current application is simultaneously
   * Exposed the enabled standard Command-V and Command-A commands. The command characters are structured AX attributes.
   * Do not read menu titles, enter text, or select options. This fallback is only executed when the pointer actually hits an opaque standard window.
   */
  private static func opaqueWindowEditCommandEvidence(
    for element: AXUIElement,
    pid: pid_t
  ) -> EditableFocusEvidence {
    guard
      stringAttribute(element, kAXRoleAttribute) == kAXWindowRole,
      stringAttribute(element, kAXSubroleAttribute) == kAXStandardWindowSubrole
    else { return .unknown }

    let application = withTimeout(AXUIElementCreateApplication(pid))
    guard
      let menuBar = elementAttribute(application, kAXMenuBarAttribute),
      exposesEnabledStandardEditCommands(menuBar)
    else { return .unknown }
    return .editable
  }

  private static func exposesEnabledStandardEditCommands(_ menuBar: AXUIElement) -> Bool {
    var queue: [(element: AXUIElement, depth: Int)] = [(menuBar, 0)]
    var index = 0
    var foundPaste = false
    var foundSelectAll = false

    while index < queue.count && index < maxMenuTraversalNodes {
      let (node, depth) = queue[index]
      index += 1
      if
        stringAttribute(node, kAXRoleAttribute) == kAXMenuItemRole,
        boolAttribute(node, kAXEnabledAttribute) == true,
        intAttribute(node, kAXMenuItemCmdModifiersAttribute) == 0,
        let command = stringAttribute(node, kAXMenuItemCmdCharAttribute)?.uppercased()
      {
        if command == "V" { foundPaste = true }
        if command == "A" { foundSelectAll = true }
        if foundPaste && foundSelectAll { return true }
      }

      guard depth < maxMenuTraversalDepth else { continue }
      for child in elementArrayAttribute(node, kAXChildrenAttribute) {
        queue.append((child, depth + 1))
      }
    }
    return false
  }

  private static func isAmbiguousContainerRole(_ role: String) -> Bool {
    role == kAXApplicationRole || role == kAXWindowRole || role == kAXGroupRole
      || role == kAXScrollAreaRole || role == kAXBrowserRole || role == kAXLayoutAreaRole
      || role == "AXWebArea" || role == "AXUnknown"
  }

  private static func parent(of element: AXUIElement) -> AXUIElement? {
    elementAttribute(element, kAXParentAttribute)
  }

  private static func elementAttribute(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
    var value: CFTypeRef?
    guard
      AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
      let value,
      CFGetTypeID(value) == AXUIElementGetTypeID()
    else { return nil }
    return withTimeout(value as! AXUIElement)
  }

  private static func elementArrayAttribute(
    _ element: AXUIElement,
    _ attribute: String
  ) -> [AXUIElement] {
    var value: CFTypeRef?
    guard
      AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
      let elements = value as? [AXUIElement]
    else { return [] }
    return elements.map(withTimeout)
  }

  private static func intAttribute(_ element: AXUIElement, _ attribute: String) -> Int? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
      return nil
    }
    return (value as? NSNumber)?.intValue
  }

  private static func ancestorWindow(of element: AXUIElement) -> AXUIElement? {
    var current: AXUIElement? = element
    var depth = 0
    while let node = current, depth < maxTraversalDepth {
      if let role = stringAttribute(node, kAXRoleAttribute), role == kAXWindowRole { return node }
      guard let next = parent(of: node) else { break }
      current = next
      depth += 1
    }
    return nil
  }
}
