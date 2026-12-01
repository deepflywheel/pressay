import UIKit

/**
 * Interface language and haptic for keyboard expansion.
 *
 * The extension does not follow the system language, but uses the interface language written in the host app for `device.json`: the same account's App.
 * Extend to share an explicit selection with the web page.
 *
 * The tactile personality belongs to `the product behavior`—only when pressed
 * Confirm the results once for the light version. No continuous vibration, no tactile indication of errors. This component is only responsible for triggering the points and switches.
 */
extension KeyboardViewController {
  func localized(_ key: String) -> String {
    PressayLocalization.text(key, locale: displayLocale())
  }

  func localized(_ key: String, values: [String: String]) -> String {
    values.reduce(localized(key)) { result, entry in
      result.replacingOccurrences(of: "{\(entry.key)}", with: entry.value)
    }
  }

  func haptic() {
    if let enabled = device()["keyboardHaptics"] as? Bool, !enabled {
      return
    }
    UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.45)
  }
}
