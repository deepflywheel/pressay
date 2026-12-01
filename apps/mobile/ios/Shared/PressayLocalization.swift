import Foundation

/**
 * Native layer's three-language dictionary, shared between the host app and keyboard extension.
 *
 * Default search using `NSLocalizedString` is not available: that route is selected according to the **system** language `.lproj`.
 * The interface language of Pressay is an explicit choice made by users within the app. The app, extensions, and web pages share the same value.
 *. Therefore, the bundle of the target language is explicitly opened here.
 *
 * If no entry is available, it will fall back to English instead of falling back to key or simplified version: key is the semantic key (`standby.ready`).
 * Displaying directly on the screen means showing the internal identifiers to the users; whereas returning to simplified Chinese will allow English and Traditional Chinese users to see simplified Chinese.
 * This is the failure mode of the approach of "taking the simplified text as the key".
 */
enum PressayLocalization {
  /** `.lproj` Resource Name. Unknown values will be represented in English. */
  static func resourceName(for locale: String?) -> String {
    switch locale {
    case "zh-TW": return "zh-Hant"
    case "zh-CN": return "zh-Hans"
    default: return "en"
    }
  }

  static func bundle(for locale: String?) -> Bundle {
    guard let path = Bundle.main.path(forResource: resourceName(for: locale), ofType: "lproj"),
          let bundle = Bundle(path: path) else { return .main }
    return bundle
  }

  /// Use a sentinel that cannot appear in the copywriting table to distinguish between "items present" and "what is taken is the key".
  private static let missing = "\u{0}PRESSAY_MISSING"

  static func text(_ key: String, locale: String?) -> String {
    let value = bundle(for: locale).localizedString(forKey: key, value: missing, table: nil)
    if value != missing { return value }
    let english = bundle(for: "en-US").localizedString(forKey: key, value: missing, table: nil)
    return english == missing ? key : english
  }
}
