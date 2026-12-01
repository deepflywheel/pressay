import Foundation

/**
 * Pure logic for writing observation windows (dictionary「Observation Window」「Decision and Reference」，aligned with Typeless):
 * Windowed snapshot, end judgment and major modification criteria; does not touch textDocumentProxy, does not use networking, convenient for XCTest.
 *
 * The read text is only present in this object: not saved to disk, not logged, not sent as cross-process messages.
 */
final class PressayDictionaryObservation {
  enum Outcome { case notModified, largeModify, upload }

  struct Modification: Equatable {
    let isLargeModify: Bool
    let addedCount: Int
    let removedCount: Int
    let changedCount: Int
  }

  static let idleSeconds: TimeInterval = 15
  static let pollSeconds: TimeInterval = 0.4
  /// Each of the three paragraphs contains a maximum of 5,000 UTF-16 characters.
  static let maxFieldLength = 15_000
  private static let sampleLength = 1_000

  let insertedText: String
  /// A partial snapshot of the input field at the moment of opening the window, with text already entered therein.
  let fullFieldBefore: String
  let openedAt: TimeInterval
  private(set) var lastContent: String
  private(set) var lastEditAt: TimeInterval

  private init(insertedText: String, fullFieldBefore: String, openedAt: TimeInterval) {
    self.insertedText = insertedText
    self.fullFieldBefore = fullFieldBefore
    self.openedAt = openedAt
    lastContent = fullFieldBefore
    lastEditAt = openedAt
  }

  /// Return a bounded local snapshot; nil indicates that the selection exceeds the limit, and the sampling fails. The caller ends this window and settles the results based on the last valid snapshot.
  static func snapshot(before: String, selected: String, after: String) -> String? {
    guard selected.utf16.count <= 5_000 else { return nil }
    func clip(_ value: String, suffix: Bool) -> String {
      let text = value as NSString
      var start = suffix ? max(0, text.length - 5_000) : 0
      var end = suffix ? text.length : min(text.length, 5_000)
      if start < end, (0xDC00 ... 0xDFFF).contains(text.character(at: start)) { start += 1 }
      if end > start, (0xD800 ... 0xDBFF).contains(text.character(at: end - 1)) { end -= 1 }
      return text.substring(with: NSRange(location: start, length: end - start))
    }
    return clip(before, suffix: true) + selected + clip(after, suffix: false)
  }

  /// Window Condition: The local snapshot contains writeable text and is not too long; otherwise, no window is opened, and this step is skipped (the invalidation direction is the omission of this step).
  static func open(insertedText: String, fullField: String, now: TimeInterval) -> PressayDictionaryObservation? {
    guard !insertedText.isEmpty, fullField.utf16.count <= maxFieldLength,
          containsInserted(fullField, insertedText) else { return nil }
    return PressayDictionaryObservation(
      insertedText: insertedText,
      fullFieldBefore: fullField,
      openedAt: now
    )
  }

  /**
   * Whether the snapshot still contains written text: The window condition, the "unchanged" criterion, and the observation confirmation share the same judgment.
   * After removing line breaks and zero-width characters, the comparison with the desktop version is the same: the host splits paragraphs into nodes, re-writes line breaks, or inserts zero-width markers. These are not modifications made by the user.
   */
  static func containsInserted(_ content: String, _ insertedText: String) -> Bool {
    stripLayout(content).contains(stripLayout(insertedText))
  }

  private static func stripLayout(_ text: String) -> String {
    var scalars = String.UnicodeScalarView()
    for scalar in text.unicodeScalars
      where scalar != "\r" && scalar != "\n" && !(0x200B ... 0x200F).contains(scalar.value) && scalar.value != 0xFEFF {
      scalars.append(scalar)
    }
    return String(scalars)
  }

  /// Polled for the new text; changes trigger a reset of the idle timer. Returns whether the idle limit has been exceeded since the last modification.
  func observe(content: String, now: TimeInterval) -> Bool {
    if content != lastContent {
      lastContent = content
      lastEditAt = now
    }
    return now - lastEditAt >= Self.idleSeconds
  }

  func outcome() -> Outcome {
    let after = lastContent
    if after.isEmpty || Self.containsInserted(after, insertedText) { return .notModified }
    return Self.analyze(original: fullFieldBefore, current: after).isLargeModify ? .largeModify : .upload
  }

  private static func normalize(_ text: String) -> [Character] {
    Array(text.prefix(sampleLength)).filter { character in
      !character.isNewline && !character.unicodeScalars.contains { scalar in
        (0x200B ... 0x200F).contains(scalar.value) || scalar.value == 0xFEFF
      }
    }
  }

  /**
   * Major criteria for modification: The new text is less than 20% of the original text, or exceeds 50% of the original text.
   * Or the amount of change exceeds twice the original text, calculated for the first 1000 characters; character-level differences are calculated using LCS to find the difference between additions and deletions.
   */
  static func analyze(original: String, current: String) -> Modification {
    let a = normalize(original)
    let b = normalize(current)
    let common = lcsLength(a, b)
    let removed = a.count - common
    let added = b.count - common
    let changed = added + removed
    let baseline = a.count
    let large = Double(current.count) < Double(original.count) * 0.2
      || Double(removed) > Double(baseline) * 0.5
      || Double(changed) > Double(baseline) * 2
    return Modification(isLargeModify: large, addedCount: added, removedCount: removed, changedCount: changed)
  }

  private static func lcsLength(_ a: [Character], _ b: [Character]) -> Int {
    guard !a.isEmpty, !b.isEmpty else { return 0 }
    var previous = [Int](repeating: 0, count: b.count + 1)
    var current = [Int](repeating: 0, count: b.count + 1)
    for i in 1 ... a.count {
      for j in 1 ... b.count {
        current[j] = a[i - 1] == b[j - 1] ? previous[j - 1] + 1 : max(previous[j], current[j - 1])
      }
      swap(&previous, &current)
      for j in 0 ... b.count { current[j] = 0 }
    }
    return previous[b.count]
  }
}
