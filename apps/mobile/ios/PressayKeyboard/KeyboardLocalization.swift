import Foundation

/// Resolve keyboard strings using the host app's display language.
extension KeyboardViewController {
  func localized(_ key: String) -> String {
    PressayLocalization.text(key, locale: displayLocale())
  }

  func localized(_ key: String, values: [String: String]) -> String {
    values.reduce(localized(key)) { result, entry in
      result.replacingOccurrences(of: "{\(entry.key)}", with: entry.value)
    }
  }
}
