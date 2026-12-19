import AppKit
import Carbon.HIToolbox
import Foundation

/// Write into the currently focused input box. Multiple lines of content are written together, without splitting or injecting each sentence individually.
///
/// The default path is clipboard + synthesized Cmd+V. A remote clipboard
/// can instead stay untouched when a native text view supports direct editing.
///
/// Before 0.4.1, AX was prioritized, with the criterion being that `AXUIElementSetAttributeValue` returns `.success`.
/// It has been observed that this return value carries no information on Chromium/Electron targets: Codex (`com.openai.codex`)
/// The role, settable properties, and return code of TextEdit are exactly the same. The only difference is whether the text is actually entered or not.
/// Codex didn't write a single character, while `insert()` returned true directly because it received `.success`.
/// The clipboard downgrade path is never triggered, and the user sees "nothing has happened".
///
/// Another cost: Any AX detection will cause the Chromium process to enable the full accessibility mode.
/// After that, its scrolling and input became significantly heavier, and this continued until the AX client exited. To save a few native applications once...
/// Using a clipboard mechanism that causes each Electron target to become unresponsive and reduces overall reliability of the system is not a viable solution.
///
/// The clipboard path must meet the following requirements:
/// Before writing, fully archive the clipboard by type;
/// Delayed delivery of intermediate text: The text is only provided at the moment of target clipboard reading. This reading is the only confirmation that the "paste has been received".
/// Leave a grace period after reading, and verify changeCount before restoration: If the third party makes changes during the process, the changes will not be overwritten.
/// The waiting time for reading has an upper limit. If the timeout occurs, the delivery is considered failed. The main text remains in the clipboard and cannot be restored to the original clipboard.
/// - The transfer content marker `org.nspasteboard.TransientType` will be ignored by the clipboard history tool.
///
/// Why cannot the delay be restored after fixing: The ⌘V synthesis just entered the event queue. The target is busy (web main thread stuck).
/// When the application rotates, it reads the clipboard later than the delay, and what is read is the restored original content—sticking out the user's old clipboard.
/// And on this side, the success has already been reported. In the performance testing, the "page lag" occurred 10 out of 12 rounds, with a duration of 0.35 seconds.
enum TextInjector {
  enum Outcome {
    case inserted
    /// The target did not consume the paste. The helper already saved the fallback locally.
    case copied
    /// A protected clipboard must not be overwritten by a second copy in the main process.
    case failed(String)
  }

  /**
   * Delivery Time Split (delivery "Access Control" Injection Result Diagnosis): Only milliseconds, no text.
   * `precheckMs` is the security input box validation before pressing a key (one AX query), `readWaitMs` is the execution of ⌘V.
   * Go to the destination to pick up the text (wait until the limit is reached if it takes too long). "Display the screen only after the audio is completed" depends on these two paragraphs to distinguish who is slow.
   */
  struct Timing {
    var precheckMs: Int?
    var readWaitMs: Int?
    var observationTargetId: String?

    var wireFields: [String: Any] {
      var fields: [String: Any] = [:]
      if let precheckMs { fields["precheckMs"] = precheckMs }
      if let readWaitMs { fields["readWaitMs"] = readWaitMs }
      if let observationTargetId { fields["observationTargetId"] = observationTargetId }
      return fields
    }
  }

  private static func elapsedMs(since start: TimeInterval) -> Int {
    Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
  }

  /// "Transient Content" tag that is commonly used by clipboard managers such as Alfred, Paste, and Maccy.
  private static let transientType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
  /// grace period from reading the main text to restoration: Some applications may read several types of text in sequence when pasted at once.
  private static let restoreGraceAfterRead: TimeInterval = 0.35
  /// The upper limit for reading the main text by the target; the request timeout for the main process insert-text must be longer than it (native-helper.ts).
  private static let readTimeout: TimeInterval = 3

  /**
   * User clipboard to be restored.
   *
   * When two deliveries are close together in time (either spoken continuously or written in the workspace immediately after being spoken), the second archive will be captured.
   * The first intermediary text left on the clipboard, restored twice and then placed in a disordered state, ultimately reflecting the user's actual clipboard.
   * Content permanently removed—test results show that the script the user was about to paste was replaced with the previous spoken statement.
   *
   * Therefore, the archiving must be inheritable: when an incomplete restore is found in the newly delivered items, cancel it and take over its archiving.
   * That is the user's real clipboard. At any given time, there can be at most one item pending restoration.
   */
  private struct PendingRestore {
    let archived: PasteboardArchive
    let changeCount: Int
    let workItem: DispatchWorkItem
    let activity: ClipboardActivity
  }

  private static var pendingRestore: PendingRestore?
  private static let restoreLock = NSLock()

  /// Keep the provider available for manual paste after a timeout, until a
  /// reader takes the text, ownership changes, or the helper exits.
  private static var deferred: DeferredPaste?

  /**
   * Waiting for the target to pick up the transfer text. Currently, the target is often stuck trying to obtain clipboard data from this process, and there is a callback to hand over the data.
   * To be executed on the main thread of this process: Any AX queries for targets on the main thread must wait until timeout
   * "Write path". It was observed that the Claude desktop version sends a focus notification when ⌘V is used, and there were three queries during the focus observation.
   * Each level takes 0.25 seconds, and the text takes 0.77 seconds to appear on the screen. Therefore, the focus during the waiting period is delayed until after the reading.
   */
  static var isAwaitingRead: Bool { deferred?.state == .waiting }

  private final class DeferredPaste: NSObject, NSPasteboardItemDataProvider {
    enum State { case waiting, read, abandoned }

    let text: String
    let archived: PasteboardArchive
    let activity = ClipboardActivity()
    var changeCount = 0
    var state = State.waiting
    var rendering = false
    var timeout: DispatchWorkItem?
    /// The moment ⌘V was issued (systemUptime); if it wasn't issued, there would be no waiting for reading.
    var keyPostedAt: TimeInterval?
    let precheckMs: Int
    let observationTargetId: String?
    private var completion: ((Outcome, Timing) -> Void)?

    init(
      text: String, archived: PasteboardArchive, precheckMs: Int, observationTargetId: String?,
      completion: @escaping (Outcome, Timing) -> Void
    ) {
      self.text = text
      self.archived = archived
      self.precheckMs = precheckMs
      self.observationTargetId = observationTargetId
      self.completion = completion
    }

    /// Each delivery only returns one result; subsequent callbacks (such as restoring triggered releases or late reads) do not change the conclusion.
    func settle(_ outcome: Outcome) {
      timeout?.cancel()
      timeout = nil
      guard let completion else { return }
      self.completion = nil
      let readWaitMs = keyPostedAt.map { TextInjector.elapsedMs(since: $0) }
      var timing = Timing(precheckMs: precheckMs, readWaitMs: readWaitMs)
      if case .inserted = outcome {
        timing.observationTargetId = observationTargetId
      } else {
        activity.finish()
      }
      completion(outcome, timing)
      // Postpone focus refresh during waiting period; must be asynchronous: the callback is still being executed before the text is handed over during reading.
      // Synchronous querying of the target leads back to mutual waiting.
      DispatchQueue.main.async { HostInputFocusObserver.shared.resumeAfterPaste() }
    }

    func pasteboard(
      _ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType
    ) {
      // AppKit may release the provider synchronously inside setString. Finish the handoff
      // before reporting a read, even when that callback occurs before setString returns.
      guard !rendering, keyPostedAt != nil else { return }
      rendering = true
      let supplied = item.setString(text, forType: type)
      rendering = false
      guard supplied else {
        let generation = changeCount
        TextInjector.deferredReleased(self)
        DispatchQueue.main.async { [archived] in
          archived.restore(.general, ifUnchanged: generation)
        }
        return
      }
      TextInjector.deferredRead(self)
    }

    func pasteboardFinishedWithDataProvider(_ pasteboard: NSPasteboard) {
      guard !rendering else { return }
      TextInjector.deferredReleased(self)
    }
  }

  /// The result is only returned after the target has read the text or waited for a timeout; both calls and callbacks occur on the main thread.
  static func insert(
    text: String, captureObservationTarget: Bool, deadlineMs: Double?, targetMatches: () -> Bool,
    completion: @escaping (Outcome, Timing) -> Void
  ) {
    guard AXIsProcessTrusted() else { return completion(.failed("injection_failed"), Timing()) }
    guard !text.isEmpty else { return completion(.inserted, Timing()) }
    let precheckStart = ProcessInfo.processInfo.systemUptime
    // Security input box validation is a best-effort approach: it can only validate when the focused element is visible; otherwise, it will reject the request.
    // Applications like Claude Desktop Edition do not expose the focus of the system-wide AX completely.
    // It returns nil, but the composite paste still delivers to the input box it is actually focused on—the one the user clicks with Cmd+V.
    // Exactly the same. The secure input fields in macOS must pass the AX test to expose the AXSecureTextField.
    // So, "not being able to see" does not constitute a risk signal; treating it as a blocking condition would only result in the rejection of a whole category of target applications.
    let focused = FocusContext.focusedElement()
    if let element = focused, FocusContext.isSecureField(element) {
      return completion(.failed("injection_failed"), Timing(precheckMs: elapsedMs(since: precheckStart)))
    }
    let pasteboard = NSPasteboard.general
    let generation = pasteboard.changeCount
    let remote = pasteboard.types?.contains(RemoteClipboardInsertion.marker) == true
    let deadline = deadlineMs.map { DispatchTime.now() + max(0, $0 / 1000 - Date().timeIntervalSince1970) }
    // Local data providers can block too. Revalidate command selections after
    // archiving and refresh secure-field evidence after a slow or remote read.
    func validate(_ directTarget: AXUIElement? = nil) -> String? {
      let matches = targetMatches()
      let refresh = remote || elapsedMs(since: precheckStart) >= 100
      let current = refresh ? FocusContext.focusedElement() : focused
      if let deadline, DispatchTime.now() >= deadline { return "clipboard_protected" }
      guard pasteboard.changeCount == generation else { return "clipboard_protected" }
      guard matches else { return "target_changed" }
      if let directTarget, current.map({ CFEqual(directTarget, $0) }) != true { return "target_changed" }
      if IsSecureEventInputEnabled() || (refresh && current.map(FocusContext.isSecureField) == true) {
        return "injection_failed"
      }
      return nil
    }
    if remote {
      switch RemoteClipboardInsertion.insertIfSupported(
        text, into: focused, captureObservationTarget: captureObservationTarget, validate: { validate($0) })
      {
      case .inserted(let target):
        return completion(.inserted, Timing(precheckMs: elapsedMs(since: precheckStart), observationTargetId: target))
      case .failed(let reason):
        return completion(.failed(reason), Timing(precheckMs: elapsedMs(since: precheckStart)))
      case .usePasteboard:
        break
      }
    }
    insertViaPasteboard(
      text: text, pasteboard: pasteboard, generation: generation, precheckMs: elapsedMs(since: precheckStart),
      captureObservationTarget: captureObservationTarget, deadline: deadline, validate: { validate() }, completion: completion)
  }

  /// The helper writes the remaining text that needs to be read or has timed out into the clipboard before exiting: The delayed text is lost as the process disappears.
  static func materializeBeforeExit() {
    if let pending = pendingRestore {
      cancelPendingRestore()
      pending.archived.restore(.general, ifUnchanged: pending.changeCount)
    }
    guard let paste = deferred, paste.state != .read else { return }
    let pasteboard = NSPasteboard.general
    paste.state = .abandoned
    guard pasteboard.changeCount == paste.changeCount else {
      return paste.settle(.failed("clipboard_protected"))
    }
    let prepared = pasteboard.prepareForNewContents(with: [.currentHostOnly])
    guard prepared > paste.changeCount, pasteboard.changeCount == prepared,
          pasteboard.setString(paste.text, forType: .string), pasteboard.changeCount == prepared else {
      paste.archived.restore(pasteboard, ifUnchanged: prepared)
      return paste.settle(.failed("clipboard_protected"))
    }
    paste.settle(.copied)
  }

  private static func insertViaPasteboard(
    text: String, pasteboard: NSPasteboard, generation: Int, precheckMs: Int, captureObservationTarget: Bool,
    deadline: DispatchTime?, validate: () -> String?, completion: @escaping (Outcome, Timing) -> Void
  ) {
    guard pasteboard.changeCount == generation, let archived = takeUserArchive(pasteboard) else {
      return completion(.failed("clipboard_protected"), Timing(precheckMs: precheckMs))
    }

    // Freeze control state before setting the clipboard; do not query AX in the clipboard read callback.
    let observationTargetId = captureObservationTarget ? FocusContext.focusedTargetIdentity() : nil
    let paste = DeferredPaste(
      text: text, archived: archived, precheckMs: precheckMs,
      observationTargetId: observationTargetId, completion: completion)
    let item = NSPasteboardItem()
    guard item.setDataProvider(paste, forTypes: [.string]), item.setData(Data(), forType: transientType) else {
      return paste.settle(.failed("injection_failed"))
    }
    if let reason = validate() { return paste.settle(.failed(reason)) }
    guard pasteboard.changeCount == generation else {
      return paste.settle(.failed("clipboard_protected"))
    }
    cancelPendingRestore()
    let prepared = pasteboard.prepareForNewContents(with: [.currentHostOnly])
    // The clipboard has not actually moved forward, indicating that the write operation did not take effect. In this case, pressing Cmd+V will only paste the old content.
    guard prepared > generation, pasteboard.changeCount == prepared, pasteboard.writeObjects([item]),
          pasteboard.changeCount == prepared else {
      archived.restore(pasteboard, ifUnchanged: prepared)
      return paste.settle(.failed("clipboard_protected"))
    }
    paste.changeCount = prepared
    deferred = paste

    guard deadline.map({ DispatchTime.now() < $0 }) ?? true, sendCommandKey(virtualKey: 9) else {  // 9 = V
      paste.state = .abandoned
      archived.restore(pasteboard, ifUnchanged: paste.changeCount)
      return paste.settle(.failed("clipboard_protected"))
    }
    paste.keyPostedAt = ProcessInfo.processInfo.systemUptime
    let timeout = DispatchWorkItem { deferredTimedOut(paste) }
    paste.timeout = timeout
    // The full read timeout must not outlive the main process's request.
    let limit = DispatchTime.now() + readTimeout
    DispatchQueue.main.asyncAfter(deadline: min(limit, deadline ?? limit), execute: timeout)
  }

  private static func cancelPendingRestore() {
    restoreLock.lock()
    let inherited = pendingRestore
    pendingRestore = nil
    restoreLock.unlock()
    inherited?.workItem.cancel()
    inherited?.activity.finish()
  }

  /**
   * Obtain the "real clipboard" of the user before this write operation.
   *
   * Current clipboard cannot be archived unconditionally: If the delayed text from the previous transaction is still hanging, archiving will trigger our own processing.
   * Callback, forge a "target read" once. Take over its archives based on the state of the previous transaction, or archive according to the original text.
   */
  private static func takeUserArchive(_ pasteboard: NSPasteboard) -> PasteboardArchive? {
    restoreLock.lock()
    let inherited = pendingRestore
    restoreLock.unlock()
    // Keep the previous restoration alive until we actually take ownership.
    if let inherited, inherited.changeCount == pasteboard.changeCount { return inherited.archived }

    guard let previous = deferred, pasteboard.changeCount == previous.changeCount else {
      return PasteboardArchive(capturing: pasteboard)
    }
    deferred = nil
    if previous.state == .waiting {
      // The main process no longer waits for the next payment (otherwise, the next payment would not be sent): The previous payment was not completed upon receipt, and the archive remains in the user's original clipboard.
      previous.state = .abandoned
      previous.settle(.failed("clipboard_protected"))
      return previous.archived
    }
    // After the previous transaction timed out, the text remains in the clipboard, which is the user's clipboard at this moment.
    return PasteboardArchive(text: previous.text)
  }

  private static func deferredRead(_ paste: DeferredPaste) {
    // Timeout after late reading: The text has been delivered, but the delivery was already deemed failed, and it cannot be restored.
    guard paste.state == .waiting else { return }
    paste.state = .read
    if deferred === paste { deferred = nil }
    let pasteboard = NSPasteboard.general
    let changeCount = paste.changeCount
    let restoreWork = DispatchWorkItem {
      defer { paste.activity.finish() }
      restoreLock.lock()
      pendingRestore = nil
      restoreLock.unlock()
      // The clipboard during the grace period was modified by a third party: skip restoration, prioritize the user's new content.
      guard pasteboard.changeCount == changeCount else { return }
      paste.archived.restore(pasteboard, ifUnchanged: changeCount)
    }
    restoreLock.lock()
    pendingRestore = PendingRestore(
      archived: paste.archived, changeCount: changeCount, workItem: restoreWork, activity: paste.activity)
    restoreLock.unlock()
    DispatchQueue.main.asyncAfter(deadline: .now() + restoreGraceAfterRead, execute: restoreWork)
    paste.settle(.inserted)
  }

  private static func deferredReleased(_ paste: DeferredPaste) {
    if deferred === paste { deferred = nil }
    guard paste.state == .waiting else { return }
    // The clipboard was replaced by someone else before reading: The target is no longer reading the original text, and it is ended without being read; the new content belongs to someone else and will not be restored.
    paste.state = .abandoned
    paste.settle(.failed("clipboard_protected"))
  }

  private static func deferredTimedOut(_ paste: DeferredPaste) {
    guard paste.state == .waiting else { return }
    // The provider already holds the complete text. Leave it available for a
    // manual paste without creating another copy after cancellation or timeout.
    paste.state = .abandoned
    guard NSPasteboard.general.changeCount == paste.changeCount else {
      return paste.settle(.failed("clipboard_protected"))
    }
    paste.settle(.copied)
  }

  /// Combine Cmd+<key> once. It must be delivered using `.cghidEventTap`; otherwise, some applications may not receive it.
  private static func sendCommandKey(virtualKey: CGKeyCode) -> Bool {
    guard let source = CGEventSource(stateID: .combinedSessionState) else { return false }
    // Suppress the local keyboard state to prevent modifier keys such as Fn that the user is still holding from being mixed into the synthesis events.
    source.setLocalEventsFilterDuringSuppressionState(
      [.permitLocalMouseEvents, .permitSystemDefinedEvents], state: .eventSuppressionStateSuppressionInterval)

    guard
      let keyDown = CGEvent(keyboardEventSource: source, virtualKey: virtualKey, keyDown: true),
      let keyUp = CGEvent(keyboardEventSource: source, virtualKey: virtualKey, keyDown: false)
    else { return false }

    keyDown.flags = .maskCommand
    keyUp.flags = .maskCommand
    keyDown.post(tap: .cghidEventTap)
    keyUp.post(tap: .cghidEventTap)
    return true
  }
}
