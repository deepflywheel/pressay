import Foundation

/// Both the keyboard and the recording writer use the same short-lived practice marker.
enum PressayPractice {
  static func current(_ defaults: UserDefaults, now: TimeInterval = Date().timeIntervalSince1970) -> String? {
    let age = now - defaults.double(forKey: "onboarding_coach_at")
    guard age >= 0, age < 5, let mode = defaults.string(forKey: "onboarding_coach"),
          mode == "dictation" || mode == "translation" || mode == "command" else { return nil }
    return mode
  }
}

/** The asynchronous result is only visible to the host level that initiated it. */
enum PressayHostSessionPolicy {
  static func accepts(expectedGeneration: Int, currentGeneration: Int, visible: Bool) -> Bool {
    visible && expectedGeneration == currentGeneration
  }
}

/** Quota target bound to the run lifecycle; the complete recording cannot be truncated by a short TTL starting from T_press. */
enum PressayQuotaNoticeTargetPolicy {
  static let terminalEnhancementSeconds: TimeInterval = 45

  static func expiresAt(runActive: Bool, terminalAt: Date) -> Date? {
    runActive ? nil : terminalAt.addingTimeInterval(terminalEnhancementSeconds)
  }
}

/** The notice may arrive before the result poll; the active runs of the same visible host are only delayed, not lost in the mailbox. */
struct PressayQuotaNoticeDeferralGate {
  enum ReceiveDecision: Equatable { case drop, deferUntilTerminal, presentNow }

  private var pending: (requestId: String, generation: Int)?

  mutating func receive(
    requestId: String,
    activeRequestId: String?,
    generation: Int,
    validEnvelope: Bool
  ) -> ReceiveDecision {
    guard validEnvelope else { return .drop }
    guard let activeRequestId else {
      pending = nil
      return .presentNow
    }
    guard activeRequestId == requestId else { return .drop }
    pending = (requestId, generation)
    return .deferUntilTerminal
  }

  /** Match final state only once; no repeated display after a second reset. */
  mutating func consumeAfterTerminal(requestId: String, generation: Int) -> Bool {
    guard pending?.requestId == requestId, pending?.generation == generation else { return false }
    pending = nil
    return true
  }

  mutating func reset() { pending = nil }
}

/**
 * Resident keyboard process cannot detect host app switching account: each convergence point
 * (Before appearance, before writing, before receiving the ticket, before the main text is released) Currently reading the memory status of the owner `auth.json`
 * During temporary storage, the owner comparison is performed. If it does not match, the entire account-level memory state is cleared. `nil` (not logged in) is also a valid value.
 * Login, logout, and account switching follow the same criteria, with no exceptions for either side.
 */
enum PressayAccountOwnerPolicy {
  /// The result remains the original account, even if a historical write that triggers a change of binding occurs.
  static func ownsResult(resultOwnerId: String?, stashedOwnerId: String?, currentOwnerId: String?) -> Bool {
    guard let resultOwnerId else { return false }
    return resultOwnerId == stashedOwnerId && resultOwnerId == currentOwnerId
  }

  static func requiresRebind(stashedOwnerId: String?, currentOwnerId: String?) -> Bool {
    stashedOwnerId != currentOwnerId
  }
}

/**
 * Preferable snapshot is also the account-level memory state:
 * If the owner at the merge point remains unchanged, the temporary snapshot will be retained; if the owner changes, the entire process will be invalidated, and only the new owner's current state will be used.
 * `account.json` Reconstruction. The current read is missing (unlogged, file corrupted), resulting in an empty snapshot—downstream is treated as "unknown":
 * historyRetention: Does not compress the data for the specified retention period, and never reverts to the previous owner's values.
 */
enum PressayPreferencesSnapshotPolicy {
  static func snapshotAtRendezvous(
    stashedOwnerId: String?,
    currentOwnerId: String?,
    sessionChanged: Bool = false,
    stashedSnapshot: [String: Any],
    freshlyLoadedForCurrentOwner: () -> [String: Any]
  ) -> [String: Any] {
    guard sessionChanged || PressayAccountOwnerPolicy.requiresRebind(
      stashedOwnerId: stashedOwnerId,
      currentOwnerId: currentOwnerId
    ) else { return stashedSnapshot }
    return freshlyLoadedForCurrentOwner()
  }
}

/**
 * Owner determination for quota receipt acknowledgment: The acknowledgment is only used for "temporary display during presentation" when it is stored in the database.
 * "Owner", and compare it with the current owner at the moment of saving; if not equal (switching accounts, logging out), then discard the entire ack.
 * Remove the banner—the "read" status of the old account cannot be transferred to the new account's scope. `device.json`
 */
enum PressayQuotaNoticeAckPolicy {
  static func allowsAck(shownOwnerId: String?, currentOwnerId: String?) -> Bool {
    guard let shownOwnerId, let currentOwnerId else { return false }
    return shownOwnerId == currentOwnerId
  }
}

/**
 * Decision on whether to write back patterns and instructions.
 *
 * Living in Shared instead of controller allows it to be overridden by XCTest: a single misreading of the electoral district will suffice.
 * When the instructions are written into the host, when written back, a single comparison less than once will rewrite the user's current focus.
 */
enum PressayCommandModePolicy {
  /** Two press entries for the voice interface: the microphone capsule and the「Help Me Write」key. */
  enum Entry: Equatable {
    case microphone
    case commandKey
  }

  enum Mode: Equatable {
    case dictation
    /** Translation target is set at `T_confirm`: It will not be obtained when pressed, but is read back from `commit.json` only during recovery. */
    case translation(language: String)
    /** Instruction material may be missing: No selection generated as required, selection modified or written based on it. */
    case command(selection: String?)
  }

  /**
   * `T_press`: The mode is determined by the entrance; the presence or absence of a selection does not change the mode. The capsule always contains the spoken candidate, and no selection is read at any time.
   * The "Help Me Write" key is always a command. The selection is read only once at this moment—if the input context is secure, it is not read; if it is not readable or empty, there is no material.
   * `readSelection` Called at most once—no screen reading, no synthesis or replication, no guessing.
   */
  static func modeAtPress(entry: Entry, secureInput: Bool, readSelection: () -> String?) -> Mode {
    guard entry == .commandKey else { return .dictation }
    guard !secureInput, let selection = readSelection(), !selection.isEmpty else { return .command(selection: nil) }
    return .command(selection: selection)
  }

  /**
   * Pattern restoration after keyboard reconstruction: `request.mode == "command"` is the instruction (`selection` can be omitted);
   * a command confirmed on a rewrite range carries its material in `commit.json.selection` instead.
   * Otherwise, refer to `commit.json.outputLanguage`. If it exists, I will translate it; if not, I will give a oral explanation.
   */
  static func restoredMode(request: [String: Any]?, commit: [String: Any]?) -> Mode {
    if request?["mode"] as? String == "command" {
      let selection = restoredRewriteScope(request: request, commit: commit) != nil
        ? commit?["selection"] as? String
        : request?["selection"] as? String
      return .command(selection: selection.flatMap { $0.isEmpty ? nil : $0 })
    }
    if let language = commit?["outputLanguage"] as? String, !language.isEmpty {
      return .translation(language: language)
    }
    return .dictation
  }

  /** The rewrite range a restored command run was confirmed on; nil when its material is the selection read at `T_press`. */
  static func restoredRewriteScope(request: [String: Any]?, commit: [String: Any]?) -> PressayRewriteScope? {
    guard request?["mode"] as? String == "command",
          let selection = commit?["selection"] as? String, !selection.isEmpty else { return nil }
    return (commit?["rewriteScope"] as? String).flatMap(PressayRewriteScope.init(rawValue:))
  }

  /** How the capsule looks while a run connects. */
  enum RangeReadLook: Equatable {
    case connecting
    case listening
    case refining
  }

  /**
   * A rewrite range run captures audio from the release on while the range is still read, so it looks like listening
   * at once (`listeningSinceRelease`) and keeps that look until the host app reports the phase. Waking the host app
   * means nothing is captured yet: the ordinary connecting look. A stop tapped before the range is frozen shows as
   * refining; it takes effect when the run is committed.
   */
  static func rangeReadLook(listeningSinceRelease: Bool, hostWakeAttempted: Bool, stopPending: Bool) -> RangeReadLook {
    guard listeningSinceRelease, !hostWakeAttempted else { return .connecting }
    return stopPending ? .refining : .listening
  }

  /**
   * Identity confirmation before writing back the command: The initiating application and input document recorded upon pressing must be consistent with the current state.
   * After the system reconstruction, this record is no longer available. To jump to the host app for recording and then return, it will need to be recreated. Upon returning, the document identifier will have changed.
   * Host identity cannot be read (verified on real device), and no comparison can be made. At this point, no direct downgrade is performed; it is left to the constituency for verification.
   */
  static func originConfirmed(
    recorded: (app: String, document: UUID)?,
    currentApp: String?,
    currentDocument: UUID?,
    rebuilt: Bool
  ) -> Bool {
    if let recorded { return recorded.app == currentApp && recorded.document == currentDocument }
    return rebuilt
  }

  /** Intention of delivering writing instructions. */
  enum Delivery: Equatable {
    case replace
    case insert
  }

  /// The receipt for writing must clearly state the delivery intent. If there are no materials available, it can only be inserted.
  static func delivery(metadata: String?, frozenSelection: String?) -> Delivery? {
    switch metadata {
    case "replace": return frozenSelection?.isEmpty == false ? .replace : nil
    case "insert": return .insert
    default: return nil
    }
  }

  enum WriteBack: Equatable {
    case replace
    case insert
    case landInHistory
  }

  /// Read through again before writing back: Only replace if it's exactly the same as the frozen value. If it's different, disappeared, unreadable, or the keyboard is not present, it will be marked as historical and will not be rewritten.
  static func writeBack(frozenSelection: String, currentSelection: String?, keyboardPresent: Bool) -> WriteBack {
    keyboardPresent && currentSelection?.utf16.elementsEqual(frozenSelection.utf16) == true ? .replace : .landInHistory
  }

  /**
   * Write-back decision for command results:
   * replace replaces only when the frozen selection is not empty and matches the current selection word for word; insert only when there is no selection when the button is pressed, and there is still no selection at this moment.
   * Insert the cursor position; the rest will be discarded, never overwriting the material or other selections.
   */
  static func writeBack(
    delivery: Delivery,
    frozenSelection: String?,
    currentSelection: String?,
    keyboardPresent: Bool
  ) -> WriteBack {
    let frozen = frozenSelection ?? ""
    switch delivery {
    case .replace:
      guard !frozen.isEmpty else { return .landInHistory }
      return writeBack(frozenSelection: frozen, currentSelection: currentSelection, keyboardPresent: keyboardPresent)
    case .insert:
      return keyboardPresent && frozen.isEmpty && (currentSelection ?? "").isEmpty ? .insert : .landInHistory
    }
  }

  /// Empty result means "instruction did not take effect"; if you require a replacement that is not word-for-word identical to the original, please return the original without changes. Please rephrase the request.
  static func resultTakesEffect(result: String, selection: String?, delivery: Delivery) -> Bool {
    guard !result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
    return delivery == .insert || selection?.utf16.elementsEqual(result.utf16) != true
  }

  /// Pattern of historical lines: The command record includes a frozen selection. If the selection cannot be read or there is no selection when pressed, it is set to nil (only details are lost).
  enum HistoryMode: Equatable {
    case dictation
    case translation
    case command(selection: String?)
  }

  /**
   * Historical lines with `mode`, optional `inputMode` and optional `command` (storage historical lines): New records must be written in this mode.
   * The `mode` for "run" is still oral, write it as `inputMode: translation` instead;
   * Instructions are recorded only when the frozen selection and oral instructions are both provided—if either is missing, the details are not recorded, but the result is still valid.
   * Instructions are transmitted by the host app along with the `result.json` metadata, and only affect the local history; they do not affect the host.
   */
  static func historyFields(_ mode: HistoryMode, instruction: String?) -> [String: Any] {
    switch mode {
    case .dictation:
      return ["mode": "dictation"]
    case .translation:
      return ["mode": "dictation", "inputMode": "translation"]
    case .command(let selection):
      guard let selection, !selection.isEmpty, let instruction, !instruction.isEmpty else { return ["mode": "command"] }
      return ["mode": "command", "command": ["original": selection, "instruction": instruction]]
    }
  }
}

/**
 * Translation mode keyboard-side determination.
 * List preferences for accounts, keyboard in read-only mode; the selected target must still be in the list.
 */
enum PressayTranslationPolicy {
  static let maximumTargets = 3

  /**
   * Model's `translationLanguages`: Fixed order of accounts, up to 3 items;
   * Unable to read account preferences, not logged in (preferences empty), or empty when security input is entered. Bad entries are discarded, and duplicates are retained only for the first occurrence.
   */
  static func languages(preferences: [String: Any], secureInput: Bool) -> [String] {
    guard !secureInput, let raw = preferences["translationLanguages"] as? [Any] else { return [] }
    var seen = Set<String>()
    var languages: [String] = []
    for case let code as String in raw where !code.isEmpty && seen.insert(code).inserted {
      languages.append(code)
      if languages.count == maximumTargets { break }
    }
    return languages
  }

  /// Verification: If the target is not in the current account list, it will be treated as a cancellation.
  static func accepts(language: String, in languages: [String]) -> Bool {
    !language.isEmpty && languages.contains(language)
  }

  /// The translation results for `raw_recovery` are not automatically generated by the system. They are stored in a history and a confirmation message is provided for explicit restoration. The quality of the translation for the rest of the text is provided as described in the oral delivery.
  static func writesHost(quality: String?) -> Bool {
    quality != "raw_recovery"
  }
}

/**
 * live.json and result share the same cancellation gate: after the final state (result) or cancellation/abandonment marker is set.
 * Do not save the text again—otherwise, the remaining live.json file when the host app is killed will be filled with the text.
 * Cleaning cycle.
 */
enum PressayKeyboardLiveWritePolicy {
  static func allowsWrite(resultExists: Bool, cancelExists: Bool, abortExists: Bool) -> Bool {
    !resultExists && !cancelExists && !abortExists
  }
}

/** Secure transition: Write "cancel" first. The final state boundary of the host app determines whether the main text is allowed to be saved. */
enum PressayKeyboardRunCompletionPolicy {
  enum Decision: Equatable { case writeResult, discardCancelled }

  static func decision(cancelMarkerExists: Bool) -> Decision {
    cancelMarkerExists ? .discardCancelled : .writeResult
  }

  /**
   * Can the delivered marks be cleared after finishing the process? The result indicates that the run exits the “in progress” state of the host app immediately.
   * Cancel writing the result on the tombstone; leave the directory for cleaning. It will still be enumerated by the per-second control timer. The marker is cleared, and it will be re-released once per second (verified on real device).
   */
  static func clearsEmittedControls(_ decision: Decision) -> Bool {
    decision == .writeResult
  }
}

/**
 * Is the result, which is read as empty from the keyboard, an empty final state or a failure: No action taken, ended without confirmation.
 * The termination of the system is not a failure. The host app writes "no error" as a JSON null, and when read back, it is an NSNull instead of nil. Only strings are considered errors.
 * Using nil as the condition will cause the "voice input failed" message to be displayed for all empty final states.
 */
enum PressayKeyboardRunResultPolicy {
  static func waitDelay(elapsedMs: Double) -> TimeInterval {
    max(0, Double(PressaySpeechFallback.waitNoticeMs) - max(0, elapsedMs)) / 1_000
  }

  static func canShowWait(request: String, active: String?, shown: String?, retrying: Bool,
                          visible: Bool, secure: Bool) -> Bool {
    request == active && request != shown && !retrying && visible && !secure
  }


  /// The capture limit only applies while recording. Completed results have a separate cleanup policy.
  static func expired(age: TimeInterval, unclaimed: Bool, completed: Bool) -> Bool {
    guard !completed else { return false }
    return age > TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000 || (unclaimed && age > 60)
  }

  /// A terminal result that predates this attachment has no current editor as its destination.
  static func canInsert(visible: Bool, completedBeforeAttachment: Bool, secure: Bool?) -> Bool {
    visible && !completedBeforeAttachment && secure == false
  }

  /// Losing the editor changes the delivery status, never the original mode.
  static func spokenFallback(canInsert: Bool, mode: PressayCommandModePolicy.HistoryMode,
                             quality: String?) -> PressayCommandModePolicy.HistoryMode? {
    if !canInsert || (mode == .translation && !PressayTranslationPolicy.writesHost(quality: quality)) {
      return mode
    }
    return nil
  }

  static func isEmptyTerminal(text: Any?, error: Any?) -> Bool {
    (text as? String)?.isEmpty == true && !(error is String)
  }
}

/**
 * Should the keyboard continue to function after the point is ended in the host app? Any progress made by the host app after stopping should indicate that it has received the stop command—either in preparation or as a result of success or failure.
 * Empty final state: idle. The silent run concludes with an idle state; if it is missed, the empty result will still lead the user away from the host (verified with real devices).
 */
enum PressayKeyboardStopWakePolicy {
  static func mainAppAcknowledgedStop(lastPhase: PressayRunPhase?) -> Bool {
    guard let lastPhase else { return false }
    switch lastPhase {
    case .refining, .succeeded, .failed, .idle: return true
    case .preparing, .sustained: return false
    }
  }
}

/**
 * The host app sends the recorded judgment to JS: Only sent once in the same process, and if there is already a result, no further sending.
 * A run with a cancel/abort flag only allows one cancellation attempt; further recordings are not allowed. No result is written for the cancellation actions.
 * This type of run remains ongoing in the eyes of the host app, and the replenishment process is repeatedly restarted by the control timer every second, never ending.
 */
enum PressayKeyboardStartEmissionPolicy {
  static func mayEmitStart(alreadyEmitted: Bool, completed: Bool, tombstoned: Bool) -> Bool {
    !alreadyEmitted && !completed && !tombstoned
  }
}

/** JS timer is only at the experience level; the native audio capture boundary uses the same upper limit to independently halt at monotonic clocks. */
enum PressayCaptureHardStopPolicy {
  static func remainingSeconds(elapsedSinceConfirm: TimeInterval, maximum: TimeInterval) -> TimeInterval {
    max(0, maximum - max(0, elapsedSinceConfirm))
  }
}

/** The iOS proxy only provides accessible segments; this only limits the local retention quantity and does not move the cursor to retrieve additional content. */
enum PressayDictationContext {
  static func input(before: String?, after: String?, selected: String?) -> [String: String] {
    func clipped(_ text: String, _ limit: Int, suffix: Bool = false) -> String {
      let units = Array(text.utf16)
      guard units.count > limit else { return text }
      var start = suffix ? units.count - limit : 0
      var end = suffix ? units.count : limit
      if start > 0 && (0xDC00 ... 0xDFFF).contains(units[start]) { start += 1 }
      if end > 0 && (0xD800 ... 0xDBFF).contains(units[end - 1]) { end -= 1 }
      return String(decoding: units[start ..< end], as: UTF16.self)
    }
    var result: [String: String] = [:]
    result["before"] = before.map { clipped($0, 1000, suffix: true) }
    result["after"] = after.map { clipped($0, 1000) }
    result["selected"] = selected.map { clipped($0, 30000) }
    return result
  }

  /**
   * Historical line `context`: This is the version handed over to the model at the time of initiating the oral narration, and is preserved as it was.
   * Do not write instructions when no content has been obtained (empty or missing).
   */
  static func historyContext(_ context: [String: Any]?, mode: PressayCommandModePolicy.HistoryMode) -> [String: Any]? {
    if case .command = mode { return nil }
    guard let context else { return nil }
    var texts = [context["appId"] as? String ?? ""]
    if let input = context["input"] as? [String: Any] { texts += input.values.map { $0 as? String ?? "" } }
    return texts.contains { !$0.isEmpty } ? context : nil
  }
}

/** One undo / redo step at the cursor: `deleteBackward` [delete] times, then insert [write] (empty: nothing). */
struct PressayUndoStep: Equatable {
  let delete: Int
  let write: String
}

/**
 * Undo / redo of the latest voice keyboard write (as in Typeless): one level only, for whatever the latest dictation,
 * translation or command run wrote into the host. A dictation or translation inserts text (`recorded` with an empty
 * `removed`); a command replaces its material (a selection or a rewrite range) with the result, so undo puts the
 * material back.
 *
 * Stricter than Typeless: it never searches the host or moves the cursor. Undo acts only while the text right before
 * the cursor is still what the run wrote and nothing is selected; redo acts only while the text before the cursor is
 * what undo left. Any mismatch means the host changed, so the state is dropped and the host is left alone.
 * The controller clears it on any key, a new run, and a new host session.
 *
 * The comparison ignores whitespace (`landed`): rich editors store line breaks their own way, so the text read back
 * differs from the text written in its whitespace only. The step deletes what the host actually holds, not the
 * length of what was written.
 *
 * Mirrors android/.../PressayDictationUndo.kt and harmony/entry/src/main/ets/ime/DictationUndo.ts. `deleteBackward`
 * on iOS removes one character (grapheme) at a time, so the steps count characters, not UTF-16 units.
 */
struct PressayDictationUndo {
  /** Context kept before the run's text to tell whether the host changed between undo and redo. */
  static let anchorCharacters = 64

  /// What the run wrote; it ends right before the cursor while undo is offered.
  private var inserted: String?
  /// What the run's write replaced (empty for an insert); it ends right before the cursor once undone.
  private var removed = ""
  private var undone = false
  /// The text before the run's text when undo ran (at most `anchorCharacters` characters).
  private var anchor = ""
  /// Whether `anchor` is everything before the run's text, back to the start of what the host returned.
  private var anchorAtStart = false

  /// The model field `voiceEdit`: "undo", "redo", or nil (nothing to undo).
  var edit: String? {
    guard inserted != nil else { return nil }
    return undone ? "redo" : "undo"
  }

  /// A run wrote `inserted`, replacing `removed` (empty for an insert); the cursor sits right after `inserted`.
  mutating func recorded(_ inserted: String, removed: String = "") {
    guard !inserted.isEmpty else {
      clear()
      return
    }
    self.inserted = inserted
    self.removed = removed
    undone = false
    anchor = ""
    anchorAtStart = false
  }

  /// Returns whether there was anything to drop, so the caller republishes the model only on a change.
  @discardableResult
  mutating func clear() -> Bool {
    let had = inserted != nil
    inserted = nil
    removed = ""
    undone = false
    anchor = ""
    anchorAtStart = false
    return had
  }

  /// The step that takes the host back, or nil when the host no longer matches (state dropped).
  mutating func undo(before: String?, selected: String?) -> PressayUndoStep? {
    guard let written = inserted else { return nil }
    guard !undone, selected?.isEmpty ?? true, let before, let held = Self.landed(host: before, written: written) else {
      clear()
      return nil
    }
    undone = true
    let context = before.dropLast(held)
    anchor = String(context.suffix(Self.anchorCharacters))
    anchorAtStart = context.count < Self.anchorCharacters
    // The material was read from the same host, so it carries the host's line breaks: write it back in ours.
    let scale = Self.breakScale(held: String(before.suffix(held)), written: written)
    return PressayUndoStep(delete: held, write: Self.unscaled(removed, scale: scale))
  }

  /// The step that writes the run's text again, or nil when the host changed since undo (state dropped).
  mutating func redo(before: String?, selected: String?) -> PressayUndoStep? {
    guard let written = inserted else { return nil }
    let current = before ?? ""
    guard undone, selected?.isEmpty ?? true, let held = Self.landed(host: current, written: removed),
          anchored(String(current.dropLast(held))) else {
      clear()
      return nil
    }
    undone = false
    anchor = ""
    anchorAtStart = false
    return PressayUndoStep(delete: held, write: written)
  }

  /// Whether `context`, the text before what undo put back, is still what undo saw there (whitespace aside).
  private func anchored(_ context: String) -> Bool {
    let seen = String(context.filter { !Self.isBlank($0) })
    let kept = String(anchor.filter { !Self.isBlank($0) })
    return anchorAtStart ? seen == kept : seen.hasSuffix(kept)
  }

  /// Whitespace as hosts store it: the Unicode kind plus the zero-width marks rich editors pad lines with.
  private static func isBlank(_ character: Character) -> Bool {
    character.isWhitespace || character.unicodeScalars.allSatisfy { $0.value == 0x200B || $0.value == 0xFEFF }
  }

  /**
   * How many characters at the end of `host` hold `written`, comparing everything but whitespace; nil when `host`
   * does not end with it. Whitespace inside may differ freely. At the edges the host may hold less or more
   * whitespace only where `written` has some: a text that ends in a letter must end the host too.
   */
  static func landed(host: String, written: String) -> Int? {
    let hostCharacters = Array(host)
    let writtenCharacters = Array(written)
    guard let first = writtenCharacters.firstIndex(where: { !isBlank($0) }) else {
      return host.hasSuffix(written) ? writtenCharacters.count : nil
    }
    var h = hostCharacters.count
    var w = writtenCharacters.count
    let trailing = isBlank(writtenCharacters[w - 1])
    var matched = false
    while true {
      while w > 0, isBlank(writtenCharacters[w - 1]) { w -= 1 }
      if w == 0 { break }
      if matched || trailing {
        while h > 0, isBlank(hostCharacters[h - 1]) { h -= 1 }
      }
      if h == 0 || hostCharacters[h - 1] != writtenCharacters[w - 1] { return nil }
      h -= 1
      w -= 1
      matched = true
    }
    // Leading whitespace of the write: take back at most as much as was written.
    var leading = first
    while leading > 0, h > 0, isBlank(hostCharacters[h - 1]) {
      h -= 1
      leading -= 1
    }
    return hostCharacters.count - h
  }

  /// Lengths of the runs of line feeds in `text`, in order.
  private static func breakRuns(_ text: String) -> [Int] {
    var runs: [Int] = []
    var current = 0
    for character in text {
      if character == "\n" {
        current += 1
      } else if current > 0 {
        runs.append(current)
        current = 0
      }
    }
    if current > 0 { runs.append(current) }
    return runs
  }

  /**
   * How many line feeds the host reads back for each one written: `held` is what the host holds of `written`. 1 when
   * the write has no line feed or the host's runs are not the same whole multiple of the written ones.
   */
  static func breakScale(held: String, written: String) -> Int {
    let wrote = breakRuns(written)
    let holds = breakRuns(held)
    guard !wrote.isEmpty, wrote.count == holds.count, holds[0] % wrote[0] == 0 else { return 1 }
    let scale = holds[0] / wrote[0]
    guard scale > 1, wrote.indices.allSatisfy({ holds[$0] == wrote[$0] * scale }) else { return 1 }
    return scale
  }

  /// `text` as read from a host that reports `scale` line feeds per one written, turned back into what to write.
  static func unscaled(_ text: String, scale: Int) -> String {
    guard scale > 1 else { return text }
    var result = ""
    var run = 0
    func flush() {
      guard run > 0 else { return }
      result += String(repeating: "\n", count: run % scale == 0 ? run / scale : run)
      run = 0
    }
    for character in text {
      if character == "\n" {
        run += 1
      } else {
        flush()
        result.append(character)
      }
    }
    flush()
    return result
  }
}

/** Rewrite range chosen by holding the "Help me write" key and releasing on a block (RN `RewriteScope`). */
enum PressayRewriteScope: String, Equatable {
  case all
  case paragraph
}

/**
 * One rewrite range of the host field around the cursor: [head] (before the selection, the cursor when nothing is
 * selected), [selected] and [tail] (after it). That span is [lead] + [text] + [gap]: [text] is the frozen material,
 * without the whitespace (blank lines included) around it. Write-back replaces only [text]; [lead] and [gap] are
 * never rewritten.
 */
struct PressayRewriteRange: Equatable {
  let head: String
  let selected: String
  let tail: String
  let lead: String
  let gap: String

  init(head: String, selected: String, tail: String, lead: String = "", gap: String = "") {
    self.head = head
    self.selected = selected
    self.tail = tail
    self.lead = lead
    self.gap = gap
  }

  var text: String {
    let span = head + selected + tail
    return String(span.dropFirst(lead.count).dropLast(gap.count))
  }
}

/**
 * Pure range rules, identical on Android and HarmonyOS (`PressayRewriteRangePolicy` / `RewriteRange.ts`).
 *
 * `all` is everything the text document proxy exposes around the cursor; `paragraph` is the line the cursor (or
 * selection) is on, from just after the previous line break to just before the next one, line breaks left in place.
 * When that line is blank and nothing is selected, `paragraph` walks back over the blank lines to the last line with
 * text. The material never starts or ends with whitespace: it stays in the host as `lead` and `gap` (whitespace
 * outside a selection only; a selection is always material as a whole).
 * A blank range is no material. Write-back recomputes the same scope and replaces only an identical text.
 */
enum PressayRewriteRangePolicy {
  static func reachedParagraphStart(before: String, after: String) -> Bool {
    let units = Array(before.utf16)
    let right = after.utf16.prefix { !isLineBreak($0) }
    if right.contains(where: { !isWhitespace($0) }) { return units.contains(where: isLineBreak) }
    guard let last = units.lastIndex(where: { !isWhitespace($0) }) else { return false }
    return units[..<last].contains(where: isLineBreak)
  }

  /// A fresh proxy window must still end at the frozen material after cursor movement settles.
  static func atMaterialEnd(
    range: PressayRewriteRange, scope: PressayRewriteScope, before: String, selected: String, after: String
  ) -> Bool {
    guard selected.isEmpty, !before.isEmpty else { return false }
    let material = range.text
    let endsLikeMaterial = before.count >= material.count ? before.hasSuffix(material) : material.hasSuffix(before)
    guard endsLikeMaterial else { return false }
    if !range.gap.isEmpty { return after.hasPrefix(range.gap) || range.gap.hasPrefix(after) }
    let rest = scope == .all ? Array(after.utf16) : Array(after.utf16.prefix(while: { !isLineBreak($0) }))
    return rest.allSatisfy(isWhitespace)
  }

  static func range(scope: PressayRewriteScope, before: String, selected: String, after: String) -> PressayRewriteRange? {
    // UTF-16 scanning keeps "\r\n" two separate breaks, like the other platforms (Swift treats it as one Character).
    let before16 = Array(before.utf16)
    let after16 = Array(after.utf16)
    var start = 0
    var end = after16.count
    if scope == .paragraph {
      start = (before16.lastIndex(where: isLineBreak) ?? -1) + 1
      end = after16.firstIndex(where: isLineBreak) ?? after16.count
    }
    let head = String(decoding: before16[start...], as: UTF16.self)
    let tail = String(decoding: after16[..<end], as: UTF16.self)
    if !isBlank(head + selected + tail) { return trimmed(head: head, selected: selected, tail: tail) }
    guard scope == .paragraph, selected.isEmpty else { return nil }
    // A blank line: from the start of the last line above it with text, up to the cursor.
    guard let last = before.lastIndex(where: { !$0.isWhitespace }) else { return nil }
    // Swift folds "\r\n" into one Character; any of these ends the line above.
    let breaks: Set<Character> = ["\n", "\r", "\r\n", "\u{2028}", "\u{2029}"]
    let lineStart = before[..<last].lastIndex(where: breaks.contains).map { before.index(after: $0) } ?? before.startIndex
    return trimmed(head: String(before[lineStart...]), selected: "", tail: "")
  }

  /// The span head + selected + tail around the cursor, with the whitespace outside the selection split off.
  private static func trimmed(head: String, selected: String, tail: String) -> PressayRewriteRange {
    // Whitespace before the material: in the head, or (head all blank, nothing selected) at the start of the tail.
    let headLead = head.prefix(while: \.isWhitespace)
    var lead = ""
    var keptHead = head
    var keptTail = tail
    if selected.isEmpty, headLead.count == head.count {
      // The material starts after the cursor: the blank head is left alone, the tail's own lead is rewritten.
      keptHead = ""
      lead = String(tail.prefix(while: \.isWhitespace))
    } else {
      keptHead = String(head.dropFirst(headLead.count))
    }
    // Whitespace after the material: in the tail, or (tail all blank, nothing selected) at the end of the head.
    let tailTrail = keptTail.reversed().prefix(while: \.isWhitespace).count
    var gap = ""
    if selected.isEmpty, tailTrail == keptTail.count {
      keptTail = ""
      gap = String(keptHead.reversed().prefix(while: \.isWhitespace).reversed())
    } else {
      keptTail = String(keptTail.dropLast(tailTrail))
    }
    return PressayRewriteRange(head: keptHead, selected: selected, tail: keptTail, lead: lead, gap: gap)
  }

  private static func isBlank(_ text: String) -> Bool {
    text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  /** Edit layout preview bound in UTF-16 units (Android `PREVIEW_LIMIT`): the preview scrolls, but the model is republished often and stays small. */
  static let previewLimit = 10_000

  /** Head of the material for the edit layout preview, cut on a character boundary. */
  static func preview(_ material: String) -> String {
    guard material.utf16.count > previewLimit else { return material }
    var head = ""
    var units = 0
    for character in material {
      units += character.utf16.count
      if units > previewLimit { break }
      head.append(character)
    }
    return head
  }

  /** Write-back: the recomputed range must be identical, unit for unit, to the frozen material. */
  static func matches(frozen: String?, current: PressayRewriteRange?) -> Bool {
    guard let frozen, !frozen.isEmpty, let current else { return false }
    guard current.selected.isEmpty || current.selected.utf16.elementsEqual(frozen.utf16) else { return false }
    return current.text.utf16.elementsEqual(frozen.utf16)
  }

  /**
   * Walking the cursor backward to read a range: whether the host windows `before` and `after` show a move over
   * `passed`, the end of the earlier before-window `window`. Normally the text after the cursor now starts with
   * `passed`. When `passed` starts with a line break the cursor lands right before that break, where the iOS proxy
   * shares nothing after the cursor: the changed before-window is the only sign.
   */
  static func arrivedBehind(
    passed: String, window: String, before: String, after: String, previousAfter: String? = nil
  ) -> Bool {
    guard before != window || (previousAfter != nil && previousAfter != after && !after.isEmpty) else { return false }
    if after.isEmpty {
      guard let first = passed.utf16.first else { return false }
      return isLineBreak(first)
    }
    let count = min(16, passed.count, after.count)
    return count > 0 && after.hasPrefix(String(passed.prefix(count)))
  }

  /**
   * Whether a cursor move over `passed` happened although the window before the cursor is the same as before it.
   * Between two line breaks the iOS proxy shows the same window on both sides of a move, so the host's change notice
   * (`notified`) is the only sign; it counts only when `passed` is line breaks alone.
   */
  static func movedUnseen(passed: String, notified: Bool, startBefore: String, before: String) -> Bool {
    guard notified, !passed.isEmpty, passed.utf16.allSatisfy(isLineBreak) else { return false }
    return before == startBefore
  }

  static func isLineBreak(_ unit: UTF16.CodeUnit) -> Bool {
    unit == 0x0A || unit == 0x0D || unit == 0x2028 || unit == 0x2029
  }

  /// Whether one UTF-16 unit is whitespace (a line break included); surrogate halves are never whitespace.
  static func isWhitespace(_ unit: UTF16.CodeUnit) -> Bool {
    guard let scalar = Unicode.Scalar(unit) else { return false }
    return scalar.properties.isWhitespace
  }
}
