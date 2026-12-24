import Foundation

enum KeyboardHaptics {
  static func canPlay(visible: Bool, fullAccess: Bool, device: [String: Any]) -> Bool {
    visible && fullAccess && (device["keyboardHaptics"] as? Bool ?? true)
  }
}

/**
 * One item in the keyboard list.
 *
 * The value range is consistent with `the product behavior`, written by the host app.
 * `device.json` is `keyboards`; the keyboard extension is **read-only** and never writes data (one writer per file).
 */
struct KeyboardEntry: Equatable {
  enum Kind: String {
    case voice
    case ime
  }

  let kind: Kind
  let id: String
  let locale: String
  let layout: String

  /// The voice element is always the same: id `voice`; the result is only written in the current host input box.
  static let voice = KeyboardEntry(kind: .voice, id: "voice", locale: "", layout: "")
  /// Historical two speech surfaces IDs; upon reading, they converge into a single speech surface without duplication.
  static let legacyVoiceIds: Set<String> = ["voice-direct", "voice-composer"]

  var isVoice: Bool { kind == .voice }

  /**
   * The keyboard ID in the directory, is consistent with JS `KEYBOARD_CATALOG` item by item and in sequence, and is consistent with Android `KNOWN_TYPING_IDS` item by item.
   * Order is the truth: The system language takes the first item in the directory only when it matches the language (`recommendedTypingIds`).
   *
   * The list is written after being verified by the host app, but is only rewritten when the host app starts again; the keyboard (nine-grid) that was deleted is before that.
   * Stay in `device.json`. Reading it will add a "ZH" to the toggle bar. Only skip the line for IDs outside the directory.
   */
  static let catalogTypingOrder: [String] = [
    "ime:en-US:qwerty",
    "ime:zh-CN:pinyin-qwerty",
    "ime:nl-NL:qwerty",
    "ime:es-ES:qwerty",
    "ime:es-MX:qwerty",
    "ime:id-ID:qwerty",
    "ime:pt-PT:qwerty",
    "ime:pt-BR:qwerty",
    "ime:fr-FR:azerty",
    "ime:fr-CA:qwerty",
    "ime:ru-RU:jcuken",
    "ime:de-DE:qwertz",
    "ime:hr:qwerty",
    "ime:hu:qwerty",
    "ime:et:qwerty",
    "ime:fi:qwerty",
    "ime:it:qwerty",
    "ime:lv-LV:qwerty",
    "ime:lt-LT:qwerty",
    "ime:ms-MY:qwerty",
    "ime:nb-NO:qwerty",
    "ime:pl-PL:qwerty",
    "ime:bg:standard",
    "ime:ca:qwerty",
    "ime:da:qwerty",
    "ime:ro-RO:qwerty",
    "ime:sk-SK:qwerty",
    "ime:sl-SI:qwerty",
    "ime:sr-RS:qwerty",
    "ime:sv-SE:qwerty",
    "ime:sw-KE:qwerty",
    "ime:tr-TR:qwerty",
    "ime:uk-UA:jcuken",
  ]
  static let catalogTypingIds = Set(catalogTypingOrder)

  /// Restored entry from directory id: id in the form of `ime:<locale>:<layout>`. There are no entries for ids outside the directory.
  static func catalogTyping(id: String) -> KeyboardEntry? {
    let parts = id.split(separator: ":").map(String.init)
    guard catalogTypingIds.contains(id), parts.count == 3 else { return nil }
    return KeyboardEntry(kind: .ime, id: id, locale: parts[1], layout: parts[2])
  }

  /**
   * Default keyboard corresponding to the system language: English, along with the keyboard corresponding to the system language.
   * First select the entire region, then the first item in the directory by language. Similar to JS `recommendedTypingKeyboards` (src/domain/onboarding.ts).
   * Develop software comments consistently, with the same fixture used at both ends (src/keyboard/default-keyboards.fixtures.json).
   *
   * In the Chinese writing system, the simplified version does not display traditional Chinese characters in the directory before the traditional Chinese keyboard is available—traditional characters cannot be typed using simplified Pinyin.
   */
  static func recommendedTypingIds(systemLocale: String) -> [String] {
    let parts = systemLocale.replacingOccurrences(of: "_", with: "-").split(separator: "-").map(String.init)
    let language = (parts.first ?? "").lowercased()
    let rest = parts.dropFirst()
    let letters: (String, Int) -> Bool = { part, count in
      part.unicodeScalars.count == count && part.unicodeScalars.allSatisfy { ("a" ... "z").contains($0) || ("A" ... "Z").contains($0) }
    }
    let digits: (String) -> Bool = { part in
      part.unicodeScalars.count == 3 && part.unicodeScalars.allSatisfy { ("0" ... "9").contains($0) }
    }
    let script = rest.first(where: { letters($0, 4) })?.lowercased() ?? ""
    let region = rest.first(where: { letters($0, 2) || digits($0) })?.uppercased() ?? ""
    let typing = catalogTypingOrder.compactMap(catalogTyping(id:))
    let english = typing.first(where: { $0.locale == "en-US" })?.id
    var match: String?
    if language == "zh" {
      let traditional = script == "hant" || (script.isEmpty && ["TW", "HK", "MO"].contains(region))
      match = traditional ? nil : typing.first(where: { $0.locale == "zh-CN" })?.id
    } else if !language.isEmpty {
      match = typing.first(where: { $0.locale == "\(language)-\(region)" })?.id
        ?? typing.first(where: { $0.locale.split(separator: "-").first.map(String.init) == language })?.id
    }
    var result: [String] = []
    for id in [english, match] {
      if let id, !result.contains(id) { result.append(id) }
    }
    return result
  }

  /**
   * Read-side compatibility: The host app writes the list; the keyboard reads directly to the history or editing area
   * In-situ convergence results in a unique voice surface, with deduplication occurring for the second time.
   */
  static func collapsingLegacyVoice(_ entries: [KeyboardEntry]) -> [KeyboardEntry] {
    var seen = Set<String>()
    var result: [KeyboardEntry] = []
    for entry in entries {
      let item = (entry.kind == .voice && legacyVoiceIds.contains(entry.id)) ? voice : entry
      if seen.insert(item.id).inserted { result.append(item) }
    }
    return result
  }

  /// Two historically selected voice surfaces have been migrated to a unique voice surface.
  static func migratedSelectionId(_ savedId: String?) -> String? {
    guard let savedId else { return nil }
    return legacyVoiceIds.contains(savedId) ? voice.id : savedId
  }

  /**
   * Built-in English fallback text.
   *
   * It's not in the directory, not in the list, not appearing on the toggle bar; there's no typing surface in the list but it must be typed.
   * (Safe input, Full Access not enabled) It handles typing, ensuring that text can be entered under any circumstances—this is also...
   * App Review's minimum requirements for keyboard extensions (4.4.1).
   */
  static let fallbackTyping = KeyboardEntry(kind: .ime, id: "ime:en-US:qwerty", locale: "en-US", layout: "qwerty")

  var isTyping: Bool { kind == .ime }
  var usesPinyin: Bool { layout.hasPrefix("pinyin") }
  /// Bound engine schema; nil indicates pure layout direct access, with candidate column capability bits always false.
  var engineSchema: String? { layout == "pinyin-qwerty" ? "zh_hans_pinyin" : nil }

  /// The short name on the toggle bar: the pinyin is “Ping”. The rest is taken as the first two letters of the locale (EN, DE, RU). The audio segment uses a sound wave signature icon, which is drawn from the view side.
  var glyph: String {
    if usesPinyin { return "拼" }
    return locale.isEmpty ? "EN" : String(locale.prefix(2)).uppercased()
  }

  init(kind: Kind, id: String, locale: String, layout: String) {
    self.kind = kind
    self.id = id
    self.locale = locale
    self.layout = layout
  }

  init?(json: [String: Any]) {
    guard let raw = json["type"] as? String, let kind = Kind(rawValue: raw),
          let id = json["id"] as? String, !id.isEmpty else { return nil }
    guard kind == .voice || Self.catalogTypingIds.contains(id) else { return nil }
    self.kind = kind
    self.id = id
    self.locale = json["locale"] as? String ?? ""
    self.layout = json["layout"] as? String ?? ""
  }
}

/**
 * Keyboard list is enabled and the current selection is active.
 *
 * The most important point here is: **The list is owned by the host app** (`device.json`).
 * **Selected items are managed by the keyboard extension** (`keyboard.json`). The selected items need to be saved every time they are switched, with dozens per day.
 * One; each of the two files has a writer, and the extension never touches the version of the host app.
 *
 * This file is purely logical: file reading and writing are implemented through `Storage` injection (implemented in KeyboardDefaults.swift).
 * Semantic testing allows each branch to be driven directly without using shared containers.
 */
final class KeyboardRoster {
  struct Storage {
    /// `device.json` array of `keyboards`; cannot be read (file unreadable, damaged, or fields are not arrays), i.e., nil.
    let readKeyboards: () -> [[String: Any]]?
    let readSelectedId: () -> String?
    /// Return whether the data has been saved; a write failure does not affect the current switch.
    let writeSelectedId: (String) -> Bool
  }

  struct Resolution: Equatable {
    let entries: [KeyboardEntry]
    let selected: KeyboardEntry
  }

  private let storage: Storage
  private(set) var entries: [KeyboardEntry] = []
  private(set) var selected: KeyboardEntry = .voice
  /// Last typing surface used in this process: When full access is not enabled, selected items may not be written into the shared container. When it reappears, it returns to the state used by the user.
  private var rememberedTypingId: String?

  init(storage: Storage, fullAccess: Bool, systemLocale: String) {
    self.storage = storage
    reload(fullAccess: fullAccess, systemLocale: systemLocale)
  }

  /// After the host app updates the list, returning to the host will definitely trigger viewWillAppear. You can re-read the data there.
  /// No Darwin channel in the App→keyboard direction required (suspending the transmission will only add an additional source of distortion).
  func reload(fullAccess: Bool, systemLocale: String) {
    let saved = storage.readSelectedId()
    let resolution = Self.resolve(
      keyboards: storage.readKeyboards(),
      savedSelectedId: saved,
      rememberedTypingId: rememberedTypingId,
      fullAccess: fullAccess,
      systemLocale: systemLocale
    )
    entries = resolution.entries
    selected = resolution.selected
    if let typing = entries.first(where: { $0.isTyping && $0.id == saved }) {
      rememberedTypingId = typing.id
    }
  }

  var typingEntry: KeyboardEntry {
    if selected.isTyping { return selected }
    return entries.first(where: { $0.id == rememberedTypingId && $0.isTyping })
      ?? entries.first(where: { $0.isTyping })
      ?? .fallbackTyping
  }

  /// Switch to immediate in-memory effect before attempting to write to disk: Shared containers may not be writable if full access is not enabled, and no rollback occurs in case of write failure.
  @discardableResult
  func select(id: String) -> Bool {
    guard let match = entries.first(where: { $0.id == id }) else { return false }
    selected = match
    if match.isTyping { rememberedTypingId = match.id }
    _ = storage.writeSelectedId(id)
    return true
  }

  /// Swipe left/right to switch to the adjacent keyboard; no cycling, continue swiping to both ends with no action.
  func entry(byAdvancing offset: Int) -> KeyboardEntry? {
    guard let index = entries.firstIndex(of: selected) else { return entries.first }
    let next = index + offset
    guard next >= 0, next < entries.count else { return nil }
    return entries[next]
  }

  /**
   * Unique ruling for lists and selected items; pure reading: Fallback, migration, and derivation do not record, only written when the user makes a real switch next time (read path has no side effects).
   *
   * Full access: The host app has been verified by the directory (Only the bad lines are removed), whatever is read is used, the only read-side compatibility is...
   * A new editor starts on voice without changing the saved typing preference or reordering the roster.
   *
   * Not fully accessible: The front side is always the typing side. The list can be read and used; if not, it can be inferred locally.
   * "Voice + English + System Language Corresponding Keyboard"; Select the typing surface used most recently → First item in the list → Built-in English keyboard.
   */
  static func resolve(
    keyboards: [[String: Any]]?,
    savedSelectedId: String?,
    rememberedTypingId: String?,
    fullAccess: Bool,
    systemLocale: String
  ) -> Resolution {
    let read = keyboards.map { KeyboardEntry.collapsingLegacyVoice($0.compactMap(KeyboardEntry.init(json:))) }
    let saved = KeyboardEntry.migratedSelectionId(savedSelectedId)
    if fullAccess {
      let entries = read ?? []
      guard let first = entries.first else { return Resolution(entries: [], selected: .voice) }
      return Resolution(entries: entries, selected: entries.first(where: { $0.isVoice }) ?? entries.first(where: { $0.id == saved }) ?? first)
    }
    let entries = read
      ?? [.voice] + KeyboardEntry.recommendedTypingIds(systemLocale: systemLocale).compactMap(KeyboardEntry.catalogTyping(id:))
    let typing = [saved, rememberedTypingId].lazy
      .compactMap { id in entries.first(where: { $0.id == id && $0.isTyping }) }
      .first
      ?? entries.first(where: { $0.isTyping })
      ?? .fallbackTyping
    return Resolution(entries: entries, selected: typing)
  }
}

/**
 * The criterion for the emergence of switched teaching: It only occurs when all five conditions are met simultaneously.
 * "Already viewed" recorded in the extended sandbox (KeyboardDefaults.swift). Only judgment is performed here; no reading or writing is done.
 */
enum PressayKeyboardSwitchTutorialPolicy {
  static func shouldShow(secureInput: Bool, runActive: Bool, coachActive: Bool, switchableFaces: Int, seen: Bool) -> Bool {
    !secureInput && !runActive && !coachActive && switchableFaces >= 2 && !seen
  }
}
