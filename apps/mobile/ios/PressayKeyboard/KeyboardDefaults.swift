import UIKit
import os

/**
 * Keyboard extension for all read and write access to the shared container.
 *
 * In just three thousand lines of code, no one can answer "What shared states are actually read and written by the keyboard" – and that's exactly what...
 * Cross-process bugs are the most difficult to find. All issues are concentrated in this one file, so the audit only focuses on this area.
 *
 * Writing Rules: **One writer per file.** The keyboard only writes two things that you own—`keyboard.json` and
 * `history.keyboard.jsonl` in the account directory, and in the run directory
 * `request/commit/stop/cancel`; `device.json`, `auth.json`, `account.json`, dictionary and injection vocabulary
 * All written in the host app; keyboard is read-only. If the container is damaged, only reports without renaming.
 * `UserDefaults` Only heartbeat, standby markers, and one-time transfer of host identity are remaining; it does not carry any run facts.
 *
 * The only state that is not stored in the shared container is "Switch Teaching Completed": It is recorded in the extended sandbox, see at the end of the text.
 */
extension KeyboardRoster.Storage {
  /// List read from the host app written as `device.json` (read-only); selected items read from the keyboard for the own `keyboard.json`:
  /// When the writer reads their own file, the container is damaged and isolated; other fields are transmitted as is.
  static let shared = KeyboardRoster.Storage(
    readKeyboards: { PressayStore.device()["keyboards"] as? [[String: Any]] },
    readSelectedId: { PressayStore.readObject(PressayStore.keyboardURL())?["selectedKeyboardId"] as? String },
    writeSelectedId: { id in
      var local = PressayStore.readOwnedObject(PressayStore.keyboardURL()) ?? [:]
      local["selectedKeyboardId"] = id
      return PressayStore.writeJSON(local, to: PressayStore.keyboardURL())
    }
  )
}

extension KeyboardViewController {
  // MARK: - Read-Only: Files Written by the host app

  /// Device Preference Snapshot: Read it once every `viewWillAppear` time, without repeatedly touching the file.
  func device() -> [String: Any] { deviceSnapshot }

  /// Account preference snapshot (`account.json.preferences`); empty if not logged in.
  func preferences() -> [String: Any] { preferencesSnapshot }

  /// Interface Language: `device.localeOverride` → `account.preferences.locale` → System Normalization.
  func displayLocale() -> String {
    let explicit = ["en-US", "zh-CN", "zh-TW"]
    if let override = device()["localeOverride"] as? String, explicit.contains(override) { return override }
    if let locale = preferences()["locale"] as? String, explicit.contains(locale) { return locale }
    return PressayStore.systemDisplayLocale()
  }

  /// The owner provided in the session file; otherwise, it means not logged in, with read access at the account level and write access denied.
  func ownerId() -> String? { PressayStore.ownerId() }

  func accessToken() -> String? { PressayStore.accessToken() }

  /// Inject word list to read-only host app, derive `vocabulary.json` written out (each `{word, heardAs}`), keyboard does not parse dictionary.
  func vocabulary() -> [[String: Any]] {
    guard let owner = ownerId() else { return [] }
    return PressayStore.vocabulary(ownerId: owner)
  }

  // MARK: - keyboard.json (Unique writer of the keyboard)
  //
  // Shape `{selectedKeyboardId, voiceKeyHintSeen, fullAccessGranted, lastSeenAt}`;
  // Unknown fields (including historically legacy `translateRecents`) are passed through directly. The writer reads their own file: if the container is damaged, it is isolated and started in an empty state.

  func keyboardLocal() -> [String: Any] {
    PressayStore.readOwnedObject(PressayStore.keyboardURL()) ?? [:]
  }

  func updateKeyboardLocal(_ mutate: (inout [String: Any]) -> Void) {
    var local = keyboardLocal()
    mutate(&local)
    PressayStore.writeJSON(local, to: PressayStore.keyboardURL())
  }

  func markVoiceKeyHintSeen() {
    guard keyboardLocal()["voiceKeyHintSeen"] as? Bool != true else { return }
    updateKeyboardLocal { $0["voiceKeyHintSeen"] = true }
  }

  /**
   * The extension appears once, written once for `fullAccessGranted` and `lastSeenAt` (viewDidLoad / viewWillAppear).
   * Not written in textDidChange. The host app presents the "current verification" and full access status based on this; whether the keyboard is enabled in the system
   * The host app queries the system's input pattern list, without saving it to disk.
   */
  func publishKeyboardStatus() {
    updateKeyboardLocal {
      $0["fullAccessGranted"] = hasFullAccess
      $0["lastSeenAt"] = PressayRunStore.isoNow()
    }
    CFNotificationCenterPostNotification(
      CFNotificationCenterGetDarwinNotifyCenter(),
      CFNotificationName("ai.pressay.keyboard.status" as CFString),
      nil,
      nil,
      true
    )
  }

  // MARK: - history.keyboard.jsonl (Unique owner of the keyboard)

  /**
   * A record is a string: the text delivered, plus non-body metadata.
   * Do not write if there is no owner or the retention period is `none`; `wordCount` comes from run result metadata, or calculated locally according to measurement rules when terminated
   *, do not write this line if it does not exist (No character count estimation for either end).
   * The pattern is explicitly provided by the caller (new records must be written), and the details of the instruction are described in `PressayCommandModePolicy.historyFields`.
   *
   * The row-based judgment is completed in the main thread synchronization (the run state that is retrieved and discarded must not cross threads); the database operation proceeds with `accountQueue`.
   * Is this line actually written to the main thread by `completion`? If the conditions for completion are not met, `completion` will get a false synchronization result.
   */
  func appendHistoryLine(runId: String, status: String, text: String, mode: PressayCommandModePolicy.HistoryMode,
                         completion: ((Bool) -> Void)? = nil) {
    guard let line = historyLine(runId: runId, status: status, text: text, mode: mode) else {
      completion?(false)
      return
    }
    let (auth, entry) = line
    let directory = PressayStore.accountDirectory(ownerId: auth.ownerId)
    Self.accountQueue.async {
      let saved = (try? PressayAccountDatabase.appendKeyboardHistory(directory, expectedAuth: auth, entry: entry)) ?? false
      // The host app only rereads the history when it returns to the foreground. When it is in the foreground (with the keyboard within the host app's own input field), it rereads the history immediately through this notification.
      // Otherwise, the new record will only have a recording, and it will be displayed as "Transcription not completed". The notification will contain no content.
      if saved {
        CFNotificationCenterPostNotification(
          CFNotificationCenterGetDarwinNotifyCenter(),
          CFNotificationName("ai.pressay.keyboard.history" as CFString),
          nil,
          nil,
          true
        )
      }
      DispatchQueue.main.async { completion?(saved) }
    }
  }

  /// Run results are displayed in a single line history and in the account directory; when it should not be written or cannot be written (changing account, no owner, no save due to retention period, missing metadata), it is set to nil.
  private func historyLine(runId: String, status: String, text: String,
                           mode: PressayCommandModePolicy.HistoryMode) -> (PressayStore.AuthSnapshot, [String: Any])? {
    // Write Before Convergence Point: The owner has been changed, so the entire content (including runMetadata) is cleared. The old content cannot be included in the new account's history.
    guard rebindOwnerIfNeeded() else { return nil }
    defer {
      runMetadata[runId] = nil
      if runContext?.runId == runId { runContext = nil }
    }
    guard !text.isEmpty, let captured = historyRunAuth, captured.runId == runId,
          PressayStore.authSnapshot() == captured.auth else { return nil }
    guard let metadata = runMetadata[runId], let wordCount = (metadata["wordCount"] as? NSNumber)?.intValue else {
      // Only in DEBUG build output (development channel not connected to runtime).
      #if DEBUG
        os_log("PressayKeyboard history line skipped: run %{public}@ has no wordCount metadata", runId)
      #endif
      return nil
    }
    let detectedLanguage: Any = (metadata["detectedLanguage"] as? String).map { $0 as Any } ?? NSNull()
    var entry: [String: Any] = [
      "id": runId,
      "status": status,
      "text": text,
      "appName": NSNull(),
      "detectedLanguage": detectedLanguage,
      "durationMs": (metadata["durationMs"] as? NSNumber)?.intValue ?? 0,
      "wordCount": wordCount,
      "createdAt": PressayRunStore.isoNow(),
    ]
    if let snapshot = metadata["asrDiagnostics"] as? [String: Any] {
      entry["diagnostics"] = snapshot.merging(["schemaVersion": 1]) { _, value in value }
    }
    // Oral original (full ASR transcription, files): The host app will be written only after the result metadata is delivered; when the process is aborted, there is only formed text in the keyboard, so no writing is done.
    if let transcript = metadata["transcript"] as? String,
       !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      entry["transcript"] = transcript
    }
    entry.merge(PressayCommandModePolicy.historyFields(mode, instruction: metadata["instruction"] as? String)) { _, field in field }
    // Oral context: The version of the run that was read at the time of initiation, consisting only of spoken and written translations; no reading of the host is performed here.
    if let captured = runContext, captured.runId == runId {
      entry["context"] = captured.context.map { $0 as Any } ?? NSNull()
    }
    return (captured.auth, entry)
  }

  /**
   * Serialized backend queue for SQLite keyboard-side access (writing, switching: avoids blocking the main thread during switching).
   * `access` Each time a connection is opened, migration is verified, old sources are cleaned up, and when competing for locks with the host app, it may experience busy_timeout. Additionally, when opening for the first time, migration and import of old logs are required.
   * Serial commit order: Compression and append are stored in the database in the order of calls.
   */
  static let accountQueue = DispatchQueue(label: "ai.pressay.keyboard.account-database", qos: .utility)

  /// Clean up expired history in account transactions when the keyboard appears.
  /// If the retention period cannot be read, skip the entire cycle: Reading without deleting is a safe form of degradation; if deleted incorrectly, there is no way back.
  /// Account database access goes through a backend serial queue; the entire round is not performed when the database is not yet migrated to the current version:
  /// Migration and old log import are left for the host app, not executed first when the keyboard is not visible.
  func compactKeyboardHistory() {
    guard let auth = PressayStore.authSnapshot() else { return }
    let directory = PressayStore.accountDirectory(ownerId: auth.ownerId)
    Self.accountQueue.async {
      try? PressayAccountDatabase.compactKeyboardHistory(directory, expectedAuth: auth)
    }
  }

  // MARK: - Expand one's own sandbox

  /**
   * Switched to teaching and has already viewed: Recorded in expanding `UserDefaults.standard`, not entering the App Group——
   * The shared container is unwriteable when access is not fully enabled. This issue will occur every time it is taught. The host app does not read it.
   */
  static let switchTutorialSeenKey = "keyboard_switch_tutorial_seen"

  var switchTutorialSeen: Bool {
    UserDefaults.standard.bool(forKey: Self.switchTutorialSeenKey)
  }

  func markSwitchTutorialSeen() {
    UserDefaults.standard.set(true, forKey: Self.switchTutorialSeenKey)
  }

  // MARK: - Ready and status reporting

  /**
   * Maximum freshness of heartbeat. The host app writes every 1 second when it is alive, so the health value remains constant within 1 second; exceeding
   * This number only signifies one thing—the timer has stopped, and the process has been suspended.
   *
   * The original value is 5 seconds; during this period, a false-positive window of 4 seconds will be displayed. This is confirmed by real device logs. All cases where the decision is deemed ready and no further actions are taken are shown here.
   * The click time and heartbeat duration are all between 2.6 and 3.8 seconds, all falling within this window. Meanwhile, the host app is actually in a suspended state.
   * Never claim that start; users have to wait until "preparing" is reiterated before taking action.
   *
   * Asymmetric costs on both sides: Misjudging UNREADY only requires an extra jump (already necessary), while misjudging READY takes several seconds.
   * Wait no longer. Therefore, it's better to be strict.
   */
  static let heartbeatFreshness: TimeInterval = 2.5

  var serviceActive: Bool {
    // READY = Pending facts released by the host app + Fresh heartbeat + Qualification for PiP recording; No concept of leases or expiration.
    // When heartbeat distortion occurs (host app hangs or crashes), it is accurately marked as UNREADY. Click to switch to the host app.
    // PiP is the qualification itself: without it, the host app can only delay the start even if the process is still alive, based on the keyboard.
    // Directly jump to the target, instead of letting users wait idly for "preparing" (.
    // `standby_pip_active` is an old fact written by the host app. It will not self-annullate after being suspended, only with a heartbeat.
    // It can prove that the process is still running at this moment—therefore, it must be monitored by a heartbeat, and cannot be relied upon alone.
    let now = Date().timeIntervalSince1970
    return defaults.bool(forKey: "keyboard_service_active")
      && defaults.double(forKey: "keyboard_service_heartbeat_at") > now - Self.heartbeatFreshness
      && defaults.bool(forKey: "standby_pip_active")
  }
}
