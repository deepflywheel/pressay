import AppKit

/// A remote clipboard item can be a promise. Reading even one representation
/// may block on another device. Only inspect the declared types before routing.
enum RemoteClipboardInsertion {
  static let marker = NSPasteboard.PasteboardType("com.apple.is-remote-clipboard")

  enum Result {
    case usePasteboard
    case inserted(String?)
    case failed(String)
  }

  static func insertIfSupported(
    _ text: String, into element: AXUIElement?, captureObservationTarget: Bool, validate: (AXUIElement) -> String?
  ) -> Result {
    guard let element, FocusContext.isNativeTextView(element) else { return .usePasteboard }

    let attribute = kAXSelectedTextAttribute as CFString
    var settable = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(element, attribute, &settable) == .success,
          settable.boolValue, let before = Position(element)
    else { return .usePasteboard }
    let target = captureObservationTarget ? FocusContext.targetIdentity(of: element) : nil
    if let reason = validate(element) { return .failed(reason) }

    // The setter alone is not proof of insertion. Check only length and
    // selection metadata, never the field text. Do not retry an ambiguous edit.
    let status = AXUIElementSetAttributeValue(element, attribute, text as CFString)
    if status == .attributeUnsupported || status == .notImplemented || status == .illegalArgument {
      return .usePasteboard
    }
    guard status == .success else { return .failed("clipboard_protected") }
    // AppKit can briefly omit AXNumberOfCharacters after changing a selection.
    // Retry only the metadata query, never the edit.
    for _ in 0 ..< 2 {
      if let after = Position(element), before.matchesReplacement(by: text.utf16.count, after: after) {
        return .inserted(target)
      }
    }
    return .failed("clipboard_protected")
  }

  private struct Position {
    let count: Int
    let selection: CFRange

    init?(_ element: AXUIElement) {
      var length: CFTypeRef?
      var value: CFTypeRef?
      var range = CFRange()
      guard
        AXUIElementCopyAttributeValue(element, kAXNumberOfCharactersAttribute as CFString, &length) == .success,
        let count = length as? Int,
        AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &value) == .success,
        let value, CFGetTypeID(value) == AXValueGetTypeID(),
        AXValueGetValue(value as! AXValue, .cfRange, &range),
        range.location >= 0, range.length >= 0, range.location <= count, range.length <= count - range.location
      else { return nil }
      self.count = count
      selection = range
    }

    func matchesReplacement(by size: Int, after: Position) -> Bool {
      after.count - (count - selection.length) == size &&
        after.selection.length == 0 && after.selection.location - selection.location == size
    }
  }
}
