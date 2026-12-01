import Foundation

/**
 * host app native layer's word retrieval interface.
 *
 * Error messages from the native layer will be directly displayed on the interface through RN promise reject, and the interface language is Pressay's own.
 * Explicit selection, not system language—so read the word aloud each time `device.json`／Account preference, no caching:
 * After the user changes the language in the settings, the next native error must be in the new language.
 *
 * The same set of copywriting for Android follows `R.string` (`PressayNativeStrings`), and the approach is consistent on both ends.
 */
enum PressayAppStrings {
  static func text(_ key: String) -> String {
    PressayLocalization.text(key, locale: PressayStore.displayLocale())
  }
}
