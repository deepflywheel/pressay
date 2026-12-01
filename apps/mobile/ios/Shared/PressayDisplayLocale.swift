import Foundation

/**
 * Three-language baseline, equivalent to each clause of the contract `normalizeDisplayLocaleOrDefault`.
 *
 * Determined by BCP-47 **subtag**, no prefix matching required: Prefix matching bypasses the subtag boundary.
 * `zha` (in Zhuang language) will be translated into Chinese by `hasPrefix("zh")`, with `zh-Hant-HK`'s text subtagged in between.
 * `zh-hant` / `zh-hk` Neither of the two prefix rules matches, so traditional Chinese users switched to the simplified interface.
 *
 * The same function is shared between the host app and the keyboard extension on the same device—writing separate versions on both sides means separate apps and keyboards.
 * Different interface languages may be provided, but the Pressay that users see remains the same.
 *
 * Criterion: `apps/mobile/scripts/localization/check-native-localizations.mjs` run with swiftc
 * `packages/contracts/fixtures/display-locale.json`, the unit tests on the Kotlin side are based on the same source code.
 */
enum PressayDisplayLocale {
  /** Regions where Traditional Chinese is standardized: Taiwan, Hong Kong, Macau (the localization rules). */
  static let traditionalRegions: Set<String> = ["tw", "hk", "mo"]

  /** Normalized to the main language sub-tag in Chinese: Official language and several Chinese language groups that still use Chinese characters for writing. */
  static let chinesePrimaryTags: Set<String> = ["zh", "yue", "cmn", "nan", "hak"]

  /**
   * Fixed order of judgment: If the main language is not of the Chinese family, it is English; text sub-labels take precedence over regions.
   * Therefore, `zh-Hans-HK` (in simplified Chinese used in Hong Kong) is in simplified Chinese instead of traditional Chinese.
   */
  static func normalize(_ input: String) -> String {
    let subtags = input.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init)
    guard let primary = subtags.first, chinesePrimaryTags.contains(primary) else { return "en-US" }
    if let script = subtags.first(where: { $0.count == 4 }) {
      if script == "hant" { return "zh-TW" }
      if script == "hans" { return "zh-CN" }
    }
    let traditionalRegion = subtags.dropFirst().contains { $0.count == 2 && traditionalRegions.contains($0) }
    return traditionalRegion ? "zh-TW" : "zh-CN"
  }
}
