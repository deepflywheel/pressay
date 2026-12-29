import Darwin
import Foundation
import os

/**
 * The unique file layer for local storage on mobile devices.
 *
 * Layout with identical three ends: Root directory `auth.json`, `device.json`, `keyboard.json`;
 * The JSON cache in the account directory is written by the host app, and keyboard.json belongs to the keyboard. The two processes communicate through...
 * PressayAccountDatabase updates the history in the same account.sqlite file.
 *
 * Fault Tolerance: The native layer only moves bytes, JSON validation is done in JS; here it is provided to the native consumer with `readObject`
 * Only container-level damage is considered (not valid JSON or incorrect top-level types). Readers encountering damage should** only report it**, without renaming or deleting the files.
 * Isolation (`<name>.corrupt-<timestamp>`) is only called by the writer `quarantine`.
 */
enum PressayStore {
  // MARK: - Layout (Contract LOCAL_FILE / LOCAL_DIRECTORY)

  enum FileName {
    static let auth = "auth.json"
    static let device = "device.json"
    static let keyboard = "keyboard.json"
    static let account = "account.json"
    static let historyApp = "history.app.jsonl"
    static let historyKeyboard = "history.keyboard.jsonl"
    static let dictionary = "dictionary.json"
    static let vocabulary = "vocabulary.json"
    static let dictionaryKeyboard = "dictionary.keyboard.jsonl"
    static let quotaNoticeAck = "quota-notice-ack.json"
    static let quotaNotice = "quota-notice.json"
    /// Mark in the old version of the mobile account directory indicating pending deletion, for supplementary deletion only.
    static let pendingDeletion = "pending-delete"
  }

  enum DirectoryName {
    static let accounts = "accounts"
    static let accountDeletions = "account-deletions"
    static let runs = "runs"
  }

  static var root: URL? {
    PressayAppGroup.containerURL?.appendingPathComponent("pressay", isDirectory: true)
  }

  static func deviceURL() -> URL? { root?.appendingPathComponent(FileName.device) }
  static func keyboardURL() -> URL? { root?.appendingPathComponent(FileName.keyboard) }
  static func authURL() -> URL? { root?.appendingPathComponent(FileName.auth) }
  static func quotaNoticeAckURL() -> URL? { root?.appendingPathComponent(FileName.quotaNoticeAck) }
  static func quotaNoticeURL() -> URL? { root?.appendingPathComponent(FileName.quotaNotice) }

  /**
   * Account Directory Name: `encodeURIComponent` Semantics — RFC 3986 Unreserved (Alphanumeric and `-_.~`)
   * All percent encoding outside, consistent with JS `accountDirectoryName(userId)` word-for-word.
   */
  static func accountDirectoryName(_ userId: String) -> String {
    // No `.alphanumerics`: It contains all Unicode letters, while encodeURIComponent encodes them using UTF-8 percent encoding.
    let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~")
    return userId.addingPercentEncoding(withAllowedCharacters: unreserved) ?? userId
  }

  static func accountsDirectory() -> URL? {
    root?.appendingPathComponent(DirectoryName.accounts, isDirectory: true)
  }

  /// Account Directory: Path Representation of Ownership.
  static func accountDirectory(ownerId: String) -> URL? {
    guard let accounts = accountsDirectory(), !ownerId.isEmpty else { return nil }
    return accounts.appendingPathComponent(accountDirectoryName(ownerId), isDirectory: true)
  }

  static func pendingDeletionURL(ownerId: String) -> URL? {
    guard !ownerId.isEmpty, ownerId != ".", ownerId != ".." else { return nil }
    return root?.appendingPathComponent(DirectoryName.accountDeletions, isDirectory: true)
      .appendingPathComponent(accountDirectoryName(ownerId))
  }

  static func hasPendingDeletion(ownerId: String) -> Bool {
    guard let marker = pendingDeletionURL(ownerId: ownerId) else { return false }
    return (try? marker.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
  }

  static func pendingDeletionOwnerIds() throws -> [String] {
    guard let root else { throw CocoaError(.fileReadNoPermission) }
    let files = FileManager.default
    func entries(_ directory: URL) throws -> [URL] {
      do {
        return try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey],
                                             options: [.skipsHiddenFiles])
      } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
        return []
      }
    }
    let journal = try entries(root.appendingPathComponent(DirectoryName.accountDeletions, isDirectory: true))
    let markers = try journal.filter { try $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true }
    let legacy = try entries(root.appendingPathComponent(DirectoryName.accounts, isDirectory: true))
      .filter { exists($0.appendingPathComponent(FileName.pendingDeletion)) }
    return Array(Set((markers + legacy).compactMap { url in
      let name = url.lastPathComponent
      guard let ownerId = name.removingPercentEncoding, accountDirectoryName(ownerId) == name else { return nil }
      return ownerId
    })).sorted()
  }

  static func deleteConfirmedAccountData(ownerId: String) throws {
    guard let directory = accountDirectory(ownerId: ownerId),
          let marker = pendingDeletionURL(ownerId: ownerId) else { throw CocoaError(.fileWriteNoPermission) }
    let legacy = directory.appendingPathComponent(FileName.pendingDeletion)
    if !hasPendingDeletion(ownerId: ownerId), exists(legacy), !writeAtomic("{}", to: marker, protect: true) {
      throw CocoaError(.fileWriteNoPermission)
    }

    func removeIfPresent(_ url: URL) throws {
      do { try FileManager.default.removeItem(at: url) }
      catch let error as CocoaError where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {}
    }
    if storedOwnerId() == ownerId {
      guard hasPendingDeletion(ownerId: ownerId), let auth = authURL() else { throw CocoaError(.fileWriteNoPermission) }
      try removeIfPresent(auth)
    }
    try removeIfPresent(directory)
    try removeIfPresent(marker)
  }

  static func accountURL(ownerId: String) -> URL? { accountDirectory(ownerId: ownerId)?.appendingPathComponent(FileName.account) }
  static func vocabularyURL(ownerId: String) -> URL? { accountDirectory(ownerId: ownerId)?.appendingPathComponent(FileName.vocabulary) }
  static func dictionaryURL(ownerId: String) -> URL? { accountDirectory(ownerId: ownerId)?.appendingPathComponent(FileName.dictionary) }
  static func appHistoryURL(ownerId: String) -> URL? { accountDirectory(ownerId: ownerId)?.appendingPathComponent(FileName.historyApp) }
  static func keyboardHistoryURL(ownerId: String) -> URL? { accountDirectory(ownerId: ownerId)?.appendingPathComponent(FileName.historyKeyboard) }
  /// Keyboard writes words in a straight observation window log: The keyboard writes, and the host app reads and idempotently merges into the dictionary.
  static func keyboardDictionaryLogURL(ownerId: String) -> URL? { accountDirectory(ownerId: ownerId)?.appendingPathComponent(FileName.dictionaryKeyboard) }

  // MARK: - READ: - Pure read: no renaming, no deletion, no overwriting

  /** File original; nil if not existent. No validation performed—JS uses `readLocalContainer` for determination. */
  static func readText(_ url: URL?) -> String? {
    guard let url, let data = try? Data(contentsOf: url) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  /**
   * Object reading by native consumers: Container-level corruption (not valid JSON or top-level is not an object) only logs to os_log and returns nil.
   * Leave the file on the disk and isolate it when the writer appears next time.
   *
   * os_log is only available in DEBUG build output (development channel not connected to runtime);
   * Fault-tolerant behavior is independent of the build type; both in Release, nil is returned, and no disk is touched.
   */
  static func readObject(_ url: URL?) -> [String: Any]? {
    guard let url, let data = try? Data(contentsOf: url) else { return nil }
    if let object = (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) as? [String: Any] {
      return object
    }
    #if DEBUG
      os_log("PressayStore container corrupt (reader, left in place): %{public}@", url.lastPathComponent)
    #endif
    return nil
  }

  /** Writer reads their own object file: Container-level corruption means isolation and startup in an empty state. */
  static func readOwnedObject(_ url: URL?) -> [String: Any]? {
    guard let url, let data = try? Data(contentsOf: url) else { return nil }
    if let object = (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) as? [String: Any] {
      return object
    }
    quarantine(url)
    return nil
  }

  /**
   * Container-level damage isolation: renamed `<name>.corrupt-<timestamp>` with the original byte retained (same spelling as JS `corruptFileName`).
   * **For the writer only**; readers should never rename. If the renaming fails, the original file remains in place, and the caller will still start in an empty state.
   */
  @discardableResult
  static func quarantine(_ url: URL?) -> Bool {
    guard let url, FileManager.default.fileExists(atPath: url.path) else { return false }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let stamp = formatter.string(from: Date())
      .replacingOccurrences(of: ":", with: "-")
      .replacingOccurrences(of: ".", with: "-")
    let target = url.deletingLastPathComponent()
      .appendingPathComponent("\(url.lastPathComponent).corrupt-\(stamp)")
    do {
      try FileManager.default.moveItem(at: url, to: target)
      #if DEBUG
        os_log("PressayStore quarantined %{public}@", url.lastPathComponent)
      #endif
      return true
    } catch {
      #if DEBUG
        os_log("PressayStore quarantine failed for %{public}@", url.lastPathComponent)
      #endif
      return false
    }
  }

  // MARK: - Write (writing atomic write protocol)

  private static func protectionAttributes() -> [FileAttributeKey: Any] {
    [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
  }

  static func excludeFromBackup(_ url: URL) {
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = url
    try? mutable.setResourceValues(values)
  }

  /**
   * Full rewrite: `.<name>.tmp` → fsync → rename(2).
   * When `protect` is true, protect class `completeUntilFirstUserAuthentication` and exclude backup during **creating temporary files**
   * Effective immediately, no additional settings will be provided after renaming; account-level files, temporary directories, and `auth.json` are all protected.
   */
  @discardableResult
  static func writeAtomic(_ text: String, to url: URL?, protect: Bool = false) -> Bool {
    writeAtomic(Data(text.utf8), to: url, protect: protect)
  }

  @discardableResult
  static func writeAtomic(_ data: Data, to url: URL?, protect: Bool = false) -> Bool {
    guard let url else { return false }
    let directory = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let temporary = directory.appendingPathComponent(".\(url.lastPathComponent).tmp")
    // Only a stale file is ours to replace. Never remove a directory in the temporary slot.
    guard unlink(temporary.path) == 0 || errno == ENOENT else { return false }
    let attributes: [FileAttributeKey: Any]? = protect ? protectionAttributes() : nil
    guard FileManager.default.createFile(atPath: temporary.path, contents: nil, attributes: attributes) else { return false }
    if protect { excludeFromBackup(temporary) }
    guard let handle = try? FileHandle(forWritingTo: temporary) else { return false }
    do {
      try handle.write(contentsOf: data)
      try handle.synchronize()
      try handle.close()
    } catch {
      try? handle.close()
      try? FileManager.default.removeItem(at: temporary)
      return false
    }
    // rename(2) replaces directory entries atomically, while preserving the protection flags and backup markers already set on temporary files.
    guard rename(temporary.path, url.path) == 0 else {
      try? FileManager.default.removeItem(at: temporary)
      return false
    }
    return true
  }

  @discardableResult
  static func writeJSON(_ object: Any, to url: URL?, protect: Bool = false) -> Bool {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let text = String(data: data, encoding: .utf8) else { return false }
    return writeAtomic(text, to: url, protect: protect)
  }

  /// Keep a failed replacement's original bytes, but lock stale permissions until the next committed write.
  private static func pendingStateURL(_ file: URL) -> URL {
    file.deletingLastPathComponent().appendingPathComponent(".\(file.lastPathComponent).pending")
  }

  static func statePending(_ file: URL?) -> Bool {
    guard let file else { return true }
    return exists(pendingStateURL(file))
  }

  static func writeState(_ text: String?, to file: URL?) -> Bool {
    guard let file else { return false }
    let committed: Bool
    if let text {
      committed = writeAtomic(text, to: file, protect: true)
    } else {
      committed = unlink(file.path) == 0 || errno == ENOENT
    }
    let marker = pendingStateURL(file)
    if !committed {
      _ = FileManager.default.createFile(atPath: marker.path, contents: nil, attributes: protectionAttributes())
      return false
    }
    return unlink(marker.path) == 0 || errno == ENOENT
  }

  static func remove(_ url: URL?) {
    guard let url else { return }
    try? FileManager.default.removeItem(at: url)
  }

  static func exists(_ url: URL?) -> Bool {
    guard let url else { return false }
    return FileManager.default.fileExists(atPath: url.path)
  }

  /**
   * Log append: First, form a complete line in memory before writing it; after writing, perform fsync. When the process is killed, at most one and a half lines are left. The read side skips them.
   * When creating a new file, set the protection class and exclude backup (historical logs are account-level files).
   */
  @discardableResult
  static func appendLine(_ object: [String: Any], to url: URL?) -> Bool {
    guard let url, let data = try? JSONSerialization.data(withJSONObject: object) else { return false }
    do {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      var line = data
      line.append(0x0A)
      if !FileManager.default.fileExists(atPath: url.path) {
        guard FileManager.default.createFile(atPath: url.path, contents: nil, attributes: protectionAttributes()) else { return false }
        excludeFromBackup(url)
      }
      let handle = try FileHandle(forWritingTo: url)
      defer { try? handle.close() }
      _ = try handle.seekToEnd()
      try handle.write(contentsOf: line)
      try handle.synchronize()
      return true
    } catch { return false }
  }

  /// Compress the word log when the keyboard appears: Only keep the last 200 lines, and write back the lines that cannot be read as they are.
  static func compactKeyboardDictionaryLog(ownerId: String) {
    guard let url = keyboardDictionaryLogURL(ownerId: ownerId), let text = readText(url) else { return }
    let lines = text.split(separator: "\n", omittingEmptySubsequences: true)
    guard lines.count > 200 else { return }
    _ = writeAtomic(lines.suffix(200).joined(separator: "\n") + "\n", to: url, protect: true)
  }

  // MARK: - Residual temporary file cleanup (Cleans residual files when the writer starts)

  /**
   * Host app starts cleaning: Root directory `auth.json`/`device.json` and each account directory
   * `account.json`/`dictionary.json`/`vocabulary.json` residual temporary files.
   */
  static func sweepAppTemporaries() {
    sweepTemporaries(in: root, ownedNames: [FileName.auth, FileName.device])
    for directory in accountDirectories() {
      sweepTemporaries(
        in: directory,
        ownedNames: [FileName.account, FileName.dictionary, FileName.vocabulary]
      )
    }
  }

  /**
   * When the keyboard extension starts, it cleans the temporary files in keyboard.json. The cleanup of old history is coordinated by the account database.
   */
  static func sweepKeyboardTemporaries() {
    sweepTemporaries(in: root, ownedNames: [FileName.keyboard])

  }

  /// All existing account directories on the disk (the directory name is the encoded userId using encodeURIComponent, not decoded here).
  private static func accountDirectories() -> [URL] {
    guard let accounts = accountsDirectory(),
          let names = try? FileManager.default.contentsOfDirectory(atPath: accounts.path) else { return [] }
    return names.map { accounts.appendingPathComponent($0, isDirectory: true) }
  }

  /**
   * Only myself am the writer of the file corresponding to `.<name>.tmp` (a semi-finished product left unfinished due to interruption);
   * Do not touch the temporary files of other processes—deleting the temporary files that are being written will cause the other process's rename operation to fail.
   */
  private static func sweepTemporaries(in directory: URL?, ownedNames: [String]) {
    guard let directory else { return }
    for name in ownedNames {
      let temporary = directory.appendingPathComponent(".\(name).tmp")
      if FileManager.default.fileExists(atPath: temporary.path) {
        try? FileManager.default.removeItem(at: temporary)
      }
    }
  }

  // MARK: - Session (host app writes, extension may invalidate its own rejected session)

  /** Serialize the app's replacement with the keyboard's compare-and-remove across both processes. */
  static func updateAuth(_ change: (URL) -> Bool) -> Bool {
    guard let file = authURL() else { return false }
    let directory = file.deletingLastPathComponent()
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    } catch { return false }
    let lock = directory.appendingPathComponent(".auth.lock")
    let fd = open(lock.path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { return false }
    defer { close(fd) }
    guard flock(fd, LOCK_EX) == 0 else { return false }
    defer { flock(fd, LOCK_UN) }
    return change(file)
  }

  @discardableResult
  static func invalidateSession(_ token: String, deleted: Bool) -> Bool {
    updateAuth { file in
      guard let auth = AuthSnapshot(readObject(file)), auth.accessToken == token else { return false }
      if deleted, !writeAtomic("{}", to: pendingDeletionURL(ownerId: auth.ownerId), protect: true) { return false }
      guard unlink(file.path) == 0 else { return false }
      PressayRunStore.removeAll()
      return true
    }
  }

  /// Call under updateAuth's lock. A rebuilt keyboard cannot distinguish two logins from the owner ID in request.json.
  static func replaceAuth(_ json: String?, at file: URL, invalidate: () -> Void) -> Bool {
    let next = json.flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    if AuthSnapshot(readObject(file)) != AuthSnapshot(next) { invalidate() }
    return writeState(json?.isEmpty == true ? nil : json, to: file)
  }

  /// `auth.json` = `{session: {accessToken, expiresAt}, userId}`。
  static func auth() -> [String: Any]? {
    guard let auth = readObject(authURL()), !statePending(authURL()) else { return nil }
    if let ownerId = auth["userId"] as? String,
       hasPendingDeletion(ownerId: ownerId) || statePending(accountURL(ownerId: ownerId)) { return nil }
    return auth
  }

  /// Restored from an interruption where the primary app has confirmed deregistration but not yet cleared credentials.
  static func storedOwnerId() -> String? {
    guard let id = readObject(authURL())?["userId"] as? String, !id.isEmpty else { return nil }
    return id
  }

  struct AuthSnapshot: Equatable {
    let ownerId: String
    let accessToken: String

    init?(_ auth: [String: Any]?) {
      guard let ownerId = auth?["userId"] as? String, !ownerId.isEmpty,
            let token = (auth?["session"] as? [String: Any])?["accessToken"] as? String,
            !token.isEmpty else { return nil }
      self.ownerId = ownerId
      self.accessToken = token
    }
  }

  static func authSnapshot() -> AuthSnapshot? { AuthSnapshot(auth()) }

  /// Only the field `userId` is parsed; parsing fails when not logged in.
  static func ownerId() -> String? {
    guard let id = auth()?["userId"] as? String, !id.isEmpty else { return nil }
    return id
  }

  static func accessToken() -> String? {
    guard let session = auth()?["session"] as? [String: Any],
          let token = session["accessToken"] as? String, !token.isEmpty else { return nil }
    return token
  }

  // MARK: - Device preferences and account cache (host app writes, extensions read-only)

  static func device() -> [String: Any] { readObject(deviceURL()) ?? [:] }

  static func hasDataSendingConsent(ownerId: String?, device: [String: Any] = device()) -> Bool {
    guard let ownerId, !ownerId.isEmpty else { return false }
    let owners = device["consentOwnerIds"] as? [String] ?? []
    return (owners.count <= 64 && owners.contains(ownerId)) || (device["consentOwnerId"] as? String) == ownerId
  }

  /// `account.json` = `{user, preferences}`; If not logged in, it is empty.
  static func account(ownerId: String?) -> [String: Any] {
    guard let ownerId else { return [:] }
    return readObject(accountURL(ownerId: ownerId)) ?? [:]
  }

  static func preferences(ownerId: String?) -> [String: Any] {
    (account(ownerId: ownerId)["preferences"] as? [String: Any]) ?? [:]
  }

  /**
   * Interface Language Parsing (the localization rules):
   * `device.localeOverride` → `account.preferences.locale` → System language normalization.
   */
  static func displayLocale(ownerId: String? = PressayStore.ownerId()) -> String {
    if let override = device()["localeOverride"] as? String, isDisplayLocale(override) { return override }
    if let locale = preferences(ownerId: ownerId)["locale"] as? String, isDisplayLocale(locale) { return locale }
    return systemDisplayLocale()
  }

  private static func isDisplayLocale(_ value: String) -> Bool {
    value == "en-US" || value == "zh-CN" || value == "zh-TW"
  }

  /// The normalization rules are exclusively owned by `PressayDisplayLocale`, and are determined by the same set of tags as the contract and Kotlin.
  static func systemDisplayLocale() -> String {
    PressayDisplayLocale.normalize(Locale.preferredLanguages.first ?? "en")
  }

  // MARK: - Account-level derivatives

  /**
   * The injected dictionary entries are read-only for the host app. The derived `vocabulary.json` (`{vocabulary: [{word, heardAs}]}`) can be modified, but the dictionary is not parsed during this process.
   *
   * The outbound contract is a strict object array: Here, `{word, heardAs}` is reconstructed item by item, and no redundant keys will be exposed online.
   */
  static func vocabulary(ownerId: String) -> [[String: Any]] {
    ((readObject(vocabularyURL(ownerId: ownerId))?["vocabulary"] as? [Any]) ?? []).compactMap { raw in
      guard let term = raw as? [String: Any],
            let word = (term["word"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
            !word.isEmpty else { return nil }
      let heardAs = ((term["heardAs"] as? [Any]) ?? []).compactMap { form -> String? in
        guard let form = (form as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !form.isEmpty else { return nil }
        return form
      }
      return ["word": word, "heardAs": heardAs]
    }
  }

  // MARK: - – Historical log compression (implemented through the compactHistoryLog semantic layer)

  /**
   * Historical Retention Period (Contract `HISTORY_RETENTION_SCHEMA`): Closed string value, not in days.
   *
   * The number of days is encoded using `0` to indicate not to save, and `-1` to indicate permanent. Readers need to remember these two magic numbers. Worse yet, the sentry can participate in arithmetic operations.
   * If a condition is missed, `-1` will be treated as the number of days until a future deadline. As a result, "permanent" will instead become "fully expired".
   * The string value is described, and no arithmetic operations can be performed: `parse` recognizes it as that level, and if it doesn't recognize it, then it doesn't recognize it.
   *
   * It does not solve the issue of 'unreadable': `parse(nil)` still falls back to `.days30`. Any coding behaves the same in this case.
   * The change from 'permanent' to 30 days is achieved through the upper-level guard mechanism—without being able to read account preferences, history is not compressed.
   *
   * `none` will conflict with `Optional.none` in naming, so the value name is set to `off`. The online string remains `"none"`.
   */
  enum HistoryRetention: String {
    case off = "none"
    case days1 = "1d"
    case days7 = "7d"
    case days30 = "30d"
    case forever

    /// Contract `DEFAULT_HISTORY_RETENTION`; also the point where any unreadable values are dropped.
    static let fallback: HistoryRetention = .forever

    /// If it can be recognized, it's that version; if not (missing, incorrect type, unknown value), it's nil. Compressed, therefore, "if it can't be read, don't delete it."
    static func parseOrNil(_ raw: Any?) -> HistoryRetention? {
      guard let text = raw as? String else { return nil }
      return HistoryRetention(rawValue: text)
    }

    /// For display purposes: If the text cannot be read, it will revert to the default value specified in the contract. Paths that are deleted are marked with `parseOrNil`.
    static func parse(_ raw: Any?) -> HistoryRetention {
      parseOrNil(raw) ?? fallback
    }

    /// Expiration days; `off` (do not save) and `forever` (no deadline) have no days. The days only appear here.
    var expiryDays: Int? {
      switch self {
      case .days1: return 1
      case .days7: return 7
      case .days30: return 30
      case .off, .forever: return nil
      }
    }
  }

  private enum HistoryLine {
    case entry(id: String, createdAt: Date?)
    case tombstone(id: String)
    case unreadable
  }

  private static let historyStatuses: Set<String> = ["inserted", "copied", "closed", "failed"]

  static func parseISO8601(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: text) { return date }
    return ISO8601DateFormatter().date(from: text)
  }

  private static func classifyHistoryLine(_ raw: Substring) -> HistoryLine {
    guard let data = raw.data(using: .utf8),
          let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = object["id"] as? String, !id.isEmpty else { return .unreadable }
    if let status = object["status"] as? String, historyStatuses.contains(status),
       object["text"] is String,
       object["durationMs"] is NSNumber, object["wordCount"] is NSNumber,
       let createdAt = object["createdAt"] as? String, let date = parseISO8601(createdAt) {
      return .entry(id: id, createdAt: date)
    }
    if let deletedAt = object["deletedAt"] as? String, parseISO8601(deletedAt) != nil {
      return .tombstone(id: id)
    }
    return .unreadable
  }

  /**
   * Compress the log: Only the expired lines and those lines blocked by the **log monument** are removed; the monument and lines that cannot be read are written back as they were.
   * No rewriting if there is no change; retention period `none`. Delete file, `forever` will be discarded as a monument. The writer only compresses their own files.
   */
  static func compactLog(at url: URL?, retention: HistoryRetention, now: Date = Date()) {
    guard let url, let text = readText(url) else { return }
    let rawLines = text.split(separator: "\n", omittingEmptySubsequences: true)
      .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    if retention == .off {
      if !rawLines.isEmpty { remove(url) }
      return
    }
    let cutoff: Date? = retention.expiryDays.map { now.addingTimeInterval(-Double($0) * 86_400) }
    let classified = rawLines.map { ($0, classifyHistoryLine($0)) }
    var deleted = Set<String>()
    for case (_, .tombstone(let id)) in classified { deleted.insert(id) }
    let kept = classified.filter { _, line in
      guard case .entry(let id, let createdAt) = line else { return true }
      if deleted.contains(id) { return false }
      guard let cutoff, let createdAt else { return true }
      return createdAt >= cutoff
    }
    guard kept.count != classified.count else { return }
    if kept.isEmpty {
      remove(url)
      return
    }
    writeAtomic(kept.map { String($0.0) }.joined(separator: "\n") + "\n", to: url, protect: true)
  }

  /**
   * Export status can be updated locally: Only the records with the same ID are modified.
   * `status`, other lines remain unchanged; if not found, they are not written. The writer only modifies their own logs.
   */
  static func updateLineStatus(at url: URL?, id: String, status: String) {
    guard let url, let text = readText(url) else { return }
    var changed = false
    let lines = text.split(separator: "\n", omittingEmptySubsequences: true).map { raw -> String in
      guard let data = raw.data(using: .utf8),
            var object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            object["id"] as? String == id, object["status"] is String,
            object["deletedAt"] == nil else { return String(raw) }
      object["status"] = status
      guard let encoded = try? JSONSerialization.data(withJSONObject: object),
            let line = String(data: encoded, encoding: .utf8) else { return String(raw) }
      changed = true
      return line
    }
    guard changed else { return }
    writeAtomic(lines.joined(separator: "\n") + "\n", to: url, protect: true)
  }
}

/// The id of an instant typed command only accepts letters, numbers, and `-` (UUID format), and does not allow path traversal.
enum PressayTypedCommandId {
  static func isValid(_ id: String) -> Bool {
    !id.isEmpty && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
  }
}

// MARK: - Keyboard → Confirm the host app quota prompt

/**
 * The keyboard is only written when the one quota receipt is truly visible and the user clicks "Yes"; the host app is persisted.
 * Delete after device.json by commandId. For a single slot, only the latest command is retained, and monotonic merging by file does not lose semantics.
 */
enum PressayQuotaNoticeAckStore {
  @discardableResult
  static func write(_ command: [String: Any]) -> Bool {
    guard command["action"] as? String == "ack-quota-notice",
          let commandId = command["commandId"] as? String,
          PressayTypedCommandId.isValid(commandId),
          let ownerId = command["ownerId"] as? String, !ownerId.isEmpty,
          let generation = command["hostSessionGeneration"] as? Int, generation >= 0 else { return false }
    return PressayStore.writeJSON(command, to: PressayStore.quotaNoticeAckURL(), protect: true)
  }

  static func read() -> [String: Any]? {
    PressayStore.readObject(PressayStore.quotaNoticeAckURL())
  }

  static func remove(commandId: String) {
    guard read()?["commandId"] as? String == commandId else { return }
    PressayStore.remove(PressayStore.quotaNoticeAckURL())
  }

  static func removeAll() {
    PressayStore.remove(PressayStore.quotaNoticeAckURL())
  }
}

// MARK: - host app → Currently Visible Keyboard Credit Receipt

/** Single-tank instant command; deleted after being consumed by the owner/host level upon keyboard input. Hiding or switching hosts will also result in deletion, without requiring confirmation. */
enum PressayQuotaNoticeStore {
  @discardableResult
  static func write(_ command: [String: Any]) -> Bool {
    guard command["action"] as? String == "present-quota-notice",
          let commandId = command["commandId"] as? String,
          PressayTypedCommandId.isValid(commandId),
          let requestId = command["requestId"] as? String, !requestId.isEmpty,
          let ownerId = command["ownerId"] as? String, !ownerId.isEmpty,
          let level = command["level"] as? String, ["low", "exhausted"].contains(level),
          let generation = command["hostSessionGeneration"] as? Int, generation >= 0 else { return false }
    return PressayStore.writeJSON(command, to: PressayStore.quotaNoticeURL(), protect: true)
  }

  static func read() -> [String: Any]? { PressayStore.readObject(PressayStore.quotaNoticeURL()) }
  static func removeAll() { PressayStore.remove(PressayStore.quotaNoticeURL()) }
}

// MARK: - Instantaneous run directory (storage, contract src/local/runs.ts)

/**
 * Each file under `runs/<requestId>/` has one writer. The keyboard writes `request/commit/stop/cancel`,
 * The host app is written as `phase/live/result/abort`. The directory represents the factual source; Darwin notifications are only for guidance.
 * The ongoing run is obtained from the enumeration `runs/` (no `result.json` directory, at most one at a time), without saving the "current requestId".
 */
enum PressayRunStore {
  enum File: String, CaseIterable {
    case request = "request.json"
    case commit = "commit.json"
    case retry = "retry.json"
    case stop = "stop.json"
    case cancel = "cancel.json"
    case phase = "phase.json"
    case live = "live.json"
    case result = "result.json"
    case abort = "abort.json"
  }

  /** Final states that exceed 10 minutes without being consumed, or directories created for more than 12 hours will be cleaned up by the host app (contract RUN_UNCONSUMED_SWEEP_MS / RUN_MAX_AGE_MS). */
  static let unconsumedSweepSeconds: TimeInterval = 10 * 60
  static let maxAgeSeconds: TimeInterval = 12 * 60 * 60

  static func runsDirectory() -> URL? {
    PressayStore.root?.appendingPathComponent(PressayStore.DirectoryName.runs, isDirectory: true)
  }

  /// requestId should only contain letters, numbers, and `-` (UUID format), and should avoid paths.
  static func isValidRequestId(_ requestId: String) -> Bool {
    !requestId.isEmpty && requestId.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
  }

  static func directory(requestId: String) -> URL? {
    guard isValidRequestId(requestId), let runs = runsDirectory() else { return nil }
    return runs.appendingPathComponent(requestId, isDirectory: true)
  }

  static func url(_ file: File, requestId: String) -> URL? {
    directory(requestId: requestId)?.appendingPathComponent(file.rawValue)
  }

  static func exists(_ file: File, requestId: String) -> Bool {
    PressayStore.exists(url(file, requestId: requestId))
  }

  /// Unreadable considered non-existent, not isolated (tolerance transient directory).
  static func read(_ file: File, requestId: String) -> [String: Any]? {
    guard let url = url(file, requestId: requestId), let data = try? Data(contentsOf: url) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  static func readText(_ file: File, requestId: String) -> String? {
    PressayStore.readText(url(file, requestId: requestId))
  }

  /// All files in the directory have been created with a protection class and excluded from backups, the same as account-level files.
  @discardableResult
  static func write(_ file: File, requestId: String, object: [String: Any]) -> Bool {
    guard let url = url(file, requestId: requestId) else { return false }
    return PressayStore.writeJSON(object, to: url, protect: true)
  }

  static func remove(_ file: File, requestId: String) {
    PressayStore.remove(url(file, requestId: requestId))
  }

  static func removeDirectory(requestId: String) {
    PressayStore.remove(directory(requestId: requestId))
  }

  static func removeAll() {
    PressayStore.remove(runsDirectory())
  }

  static func isoNow(_ date: Date = Date()) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  /**
   * The terms "commit", "stop", "cancel", and "abort" are all represented by the same marker: `{at, atTicks}`.
   * Commit for "run" also includes `outputLanguage` (translation target for "`T_confirm`" frozen), and no this field means plain spoken.
   * A command run confirmed on a rewrite range also carries `selection` (the range frozen at `T_confirm`, replacing
   * the request's selection as the material) and `rewriteScope` (`all` / `paragraph`).
   */
  static func mark(_ file: File, requestId: String, atTicks: UInt64?, outputLanguage: String? = nil,
                   rewrite: (selection: String, scope: PressayRewriteScope)? = nil) {
    var object: [String: Any] = [
      "at": isoNow(),
      "atTicks": atTicks.map { String($0) as Any } ?? NSNull(),
    ]
    if let outputLanguage { object["outputLanguage"] = outputLanguage }
    if let rewrite {
      object["selection"] = rewrite.selection
      object["rewriteScope"] = rewrite.scope.rawValue
    }
    write(file, requestId: requestId, object: object)
  }

  static func writePhase(_ phase: String, requestId: String, remainingMs: Int64? = nil, serverRunId: String? = nil) {
    var object: [String: Any] = ["phase": phase, "updatedAt": isoNow()]
    object["serverRunId"] = serverRunId ?? (read(.phase, requestId: requestId)?["serverRunId"] as? String)
    if object["serverRunId"] == nil { object["serverRunId"] = NSNull() }
    if let remainingMs, remainingMs > 0 { object["remainingMs"] = remainingMs }
    write(.phase, requestId: requestId, object: object)
  }

  static func phase(requestId: String) -> String? {
    read(.phase, requestId: requestId)?["phase"] as? String
  }

  /// The last time the host app was written for the phase: both claiming and advancing were done by itself, which is itself a living proof.
  static func phaseUpdatedAt(requestId: String) -> Date? {
    guard let raw = read(.phase, requestId: requestId)?["updatedAt"] as? String else { return nil }
    return PressayStore.parseISO8601(raw)
  }

  /// Final State = Either with result, abort, or cancel.
  static func isTerminal(requestId: String) -> Bool {
    exists(.result, requestId: requestId) || exists(.abort, requestId: requestId) || exists(.cancel, requestId: requestId)
  }

  static func startedAt(requestId: String) -> Date? {
    guard let raw = read(.request, requestId: requestId)?["startedAt"] as? String else { return nil }
    return PressayStore.parseISO8601(raw)
  }

  /// All run directory names (only containing valid requestId).
  static func allRequestIds() -> [String] {
    guard let runs = runsDirectory(),
          let names = try? FileManager.default.contentsOfDirectory(atPath: runs.path) else { return [] }
    return names.filter(isValidRequestId)
  }

  /// In progress run: There are `request.json` and no `result.json` yet; take the latest one according to `startedAt`.
  static func activeRequestId() -> String? {
    allRequestIds()
      .filter { exists(.request, requestId: $0) && !exists(.result, requestId: $0) }
      .max { (startedAt(requestId: $0) ?? .distantPast) < (startedAt(requestId: $1) ?? .distantPast) }
  }

  private static func newestModification(requestId: String) -> Date? {
    guard let directory = directory(requestId: requestId),
          let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return nil }
    return names.compactMap { name -> Date? in
      let attributes = try? FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent(name).path)
      return attributes?[.modificationDate] as? Date
    }.max()
  }

  /**
   * Host app startup and back-to-front cleanup: Final state not consumed for more than 10 minutes, or created for more than 12 hours (`request.json` missing)
   * Or delete the directory whose `startedAt` cannot be read (counted by the modification time of the directory itself).
   */
  static func sweep(now: Date = Date()) {
    for requestId in allRequestIds() {
      let started = startedAt(requestId: requestId) ?? newestModification(requestId: requestId) ?? .distantPast
      if now.timeIntervalSince(started) > maxAgeSeconds {
        removeDirectory(requestId: requestId)
        continue
      }
      if isTerminal(requestId: requestId),
         let terminalAt = newestModification(requestId: requestId),
         now.timeIntervalSince(terminalAt) > unconsumedSweepSeconds {
        removeDirectory(requestId: requestId)
      }
    }
  }
}

/// Read-only projection of the host snapshot and outstanding keyboard changes.
enum KeyboardLearning {
  struct Entry {
    let id: String
    let word: String
    let forms: [String]
    let deleted: Bool
  }

  struct Change {
    let id: String
    let word: String
    let form: String
    let old: Entry?
    var previous: [String]? { old?.deleted == false ? old?.forms : nil }
    var label: String { (previous == nil ? "" : short(form) + " → ") + short(word) }
    var line: [String: Any] {
      var row: [String: Any] = ["op": "learn", "id": id, "word": word, "heardAs": form,
                                "createdAt": PressayRunStore.isoNow()]
      row["entryId"] = old?.id
      row["previous"] = previous
      return row
    }
    func matches(_ entries: [String: Entry]) -> Bool {
      guard let row = entries[key(word)] else { return false }
      return !row.deleted && row.id == (old?.id ?? id) && row.word == word && row.forms.last == form
    }
  }

  static func key(_ text: String) -> String {
    text.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  static func short(_ word: String) -> String {
    word.count > 14 ? String(word.prefix(7)) + "…" + String(word.suffix(7)) : word
  }

  static func prepare(_ word: String, _ heardAs: String, entries: inout [String: Entry]) -> Change? {
    let old = entries[key(word)]
    let form = heardAs.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: .whitespacesAndNewlines)
    guard key(word) != key(form), old?.deleted != false || old?.forms.contains(where: { key($0) == key(form) }) != true else { return nil }
    let change = Change(id: UUID().uuidString.lowercased(), word: old?.word ?? word, form: form, old: old)
    entries[key(word)] = Entry(id: old?.id ?? change.id, word: change.word,
                               forms: Array(((old?.forms ?? []) + [form]).suffix(3)), deleted: false)
    return change
  }

  static func snapshot(_ owner: String) -> [String: Entry] {
    let file = PressayStore.readObject(PressayStore.dictionaryURL(ownerId: owner))
    let consumed = Set(file?["keyboardLogConsumed"] as? [String] ?? [])
    var result: [String: Entry] = [:]
    for row in file?["entries"] as? [[String: Any]] ?? [] {
      guard let word = row["word"] as? String, let id = row["id"] as? String else { continue }
      result[key(word)] = Entry(id: id, word: word, forms: row["heardAs"] as? [String] ?? [], deleted: row["deletedAt"] is String)
    }
    let log = PressayStore.readText(PressayStore.keyboardDictionaryLogURL(ownerId: owner)) ?? ""
    let lines = log.split(separator: "\n").compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    let cancelled = Set(lines.filter { $0["op"] as? String == "undo" }.flatMap { $0["targets"] as? [String] ?? [] })
    for line in lines {
      guard line["op"] as? String == "learn", let id = line["id"] as? String,
            let word = line["word"] as? String, let form = line["heardAs"] as? String else { continue }
      let old = result[key(word)]
      if consumed.contains(id) {
        if cancelled.contains(id), let old, old.id == (line["entryId"] as? String ?? id), old.forms.last == form {
          let previous = line["previous"] as? [String]
          result[key(word)] = Entry(id: old.id, word: word, forms: previous ?? [], deleted: previous == nil)
        }
      } else if !cancelled.contains(id) {
        result[key(word)] = Entry(id: old?.id ?? id, word: old?.word ?? word,
                                  forms: Array(((old?.forms ?? []) + [form]).suffix(3)), deleted: false)
      }
    }
    return result
  }
}
