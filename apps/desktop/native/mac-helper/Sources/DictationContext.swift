import AppKit
import Carbon.HIToolbox
import Foundation

/// Oral-triggered AX text reading; delivery of metadata and post-write observation remain independent of each other.
enum DictationContextReader {
  private static func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    AXUIElementSetMessagingTimeout(node, 0.025)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
    return value
  }

  private static func element(_ node: AXUIElement, _ key: String) -> AXUIElement? {
    guard let value = attribute(node, key), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
  }

  private static func range(_ node: AXUIElement, _ key: String) -> CFRange? {
    guard let value = attribute(node, key), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var result = CFRange()
    guard AXValueGetValue(value as! AXValue, .cfRange, &result), result.location >= 0, result.length >= 0 else { return nil }
    return result
  }

  private static func text(_ node: AXUIElement, _ requested: CFRange) -> String? {
    var bounded = requested
    guard let parameter = AXValueCreate(.cfRange, &bounded) else { return nil }
    var value: CFTypeRef?
    if AXUIElementCopyParameterizedAttributeValue(node, kAXStringForRangeParameterizedAttribute as CFString, parameter, &value) == .success,
       let text = value as? String { return clip(text, requested.length) }
    // Standard controls that do not support range interfaces only accept verifiable small fields, and do not read entire long documents.
    guard let count = attribute(node, kAXNumberOfCharactersAttribute) as? Int, count <= 20000,
          let full = attribute(node, kAXValueAttribute) as? String,
          requested.location <= (full as NSString).length else { return nil }
    let ns = full as NSString
    return ns.substring(with: NSRange(location: requested.location, length: min(requested.length, ns.length - requested.location)))
  }

  static func clip(_ value: String, _ maximum: Int, suffix: Bool = false) -> String {
    let units = Array(value.utf16)
    guard units.count > maximum else { return value }
    var start = suffix ? units.count - maximum : 0
    var end = suffix ? units.count : maximum
    if start > 0 && (0xDC00 ... 0xDFFF).contains(units[start]) { start += 1 }
    if end > 0 && (0xD800 ... 0xDBFF).contains(units[end - 1]) { end -= 1 }
    return String(decoding: units[start ..< end], as: UTF16.self)
  }

  private static func bounds(_ node: AXUIElement) -> CGRect? {
    guard let p = attribute(node, kAXPositionAttribute), let s = attribute(node, kAXSizeAttribute),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: point, size: size)
  }

  static func snapshot(phase: String, expected: String) -> [String: Any] {
    guard !expected.isEmpty, AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
          FocusContext.focusedTargetIdentity() == expected,
          let focus = FocusContext.focusedElement(), !FocusContext.isSecureField(focus),
          let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    var context: [String: Any] = [:]
    if phase == "input" {
      context["appId"] = clip(app.bundleIdentifier ?? "", 512)
      context["appName"] = clip(app.localizedName ?? "", 256)
      if let selection = range(focus, kAXSelectedTextRangeAttribute),
         let count = attribute(focus, kAXNumberOfCharactersAttribute) as? Int,
         selection.location <= count, selection.length <= count - selection.location {
        var input: [String: String] = [:]
        let before = min(selection.location, 10001)
        input["before"] = text(focus, CFRange(location: selection.location - before, length: before)).map { clip($0, 10000, suffix: true) }
        input["selected"] = text(focus, CFRange(location: selection.location, length: min(selection.length, 30001))).map { clip($0, 30000) }
        let end = selection.location + selection.length
        input["after"] = text(focus, CFRange(location: end, length: min(count - end, 10001))).map { clip($0, 10000) }
        if !input.isEmpty { context["input"] = input }
      }
    } else if let window = element(focus, kAXWindowAttribute), let viewport = bounds(window) {
      context["windowTitle"] = (attribute(window, kAXTitleAttribute) as? String).map { clip($0, 1000) }
      let root = phase == "related" && !CFEqual(focus, window) ? element(focus, kAXParentAttribute) ?? window : window
      let limit = phase == "related" ? 2000 : 10000
      let deadline = ProcessInfo.processInfo.systemUptime + 0.5
      var stack = [root]
      var visited = Set<CFHashCode>()
      var before = "", after = ""
      var passedFocus = false
      while let node = stack.popLast(), visited.count < 1000,
            ProcessInfo.processInfo.systemUptime < deadline,
            (phase == "related" ? !(passedFocus && after.utf16.count >= 1000) : before.utf16.count + after.utf16.count < limit) {
        guard visited.insert(CFHash(node)).inserted, !FocusContext.isSecureField(node),
              (attribute(node, "AXHidden") as? Bool) != true else { continue }
        if CFEqual(node, focus) { passedFocus = true }
        let role = attribute(node, kAXRoleAttribute) as? String ?? ""
        if role == kAXWindowRole && !CFEqual(node, window) { continue }
        let visible = bounds(node).map { !$0.isEmpty && $0.intersects(viewport) } ?? false
        if visible && role == "AXWebArea" {
          context["pageTitle"] = (attribute(node, kAXTitleAttribute) as? String).map { clip($0, 1000) }
          // data: The URL itself contains HTML, which may allow password values to bypass security node filtering and be included as collateral.
          if let url = attribute(node, "AXURL") as? URL,
             ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            context["pageUrl"] = clip(url.absoluteString, 2048)
          }
        }
        if visible && (phase != "related" || !CFEqual(node, focus)) {
          var value: String?
          if role == kAXStaticTextRole { value = attribute(node, kAXValueAttribute) as? String }
          else if (role == kAXTextFieldRole || role == kAXTextAreaRole),
                  let visibleRange = range(node, kAXVisibleCharacterRangeAttribute) {
            value = text(node, CFRange(location: visibleRange.location, length: min(visibleRange.length, limit)))
          }
          if let value, !value.isEmpty {
            if passedFocus { after = clip(after + value + "\n", phase == "related" ? 1000 : limit) }
            else { before = clip(before + value + "\n", phase == "related" ? 1000 : limit, suffix: phase == "related") }
          }
        }
        var children: CFArray?
        if AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, 1000 - visited.count, &children) == .success,
           let nodes = children as? [AXUIElement] { stack.append(contentsOf: nodes.reversed()) }
      }
      if phase == "related" {
        if !before.isEmpty { context["relatedBefore"] = clip(before, 1000, suffix: true) }
        if !after.isEmpty { context["relatedAfter"] = clip(after, 1000) }
      } else if !before.isEmpty || !after.isEmpty { context["visibleText"] = clip(before + after, 10000) }
    }
    guard !IsSecureEventInputEnabled(), FocusContext.focusedTargetIdentity() == expected else { return [:] }
    return ["focusTargetId": expected, "context": context]
  }
}
