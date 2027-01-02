import Darwin
import UIKit
import os

final class KeyboardViewController: UIInputViewController, UITextViewDelegate, PressayKeyboardHostDelegate {
  /**
   * Read-time duration: A single value is used for the entire keyboard.
   * Three reading notes indicate that `.now() + 5` was previously inline, which is a literal counterexample to the rule "not creating numerical values within closed sets."
   * The numerical consistency is purely coincidental; changing one place will not affect the other two.
   */
  private static let readVisibleSeconds: TimeInterval = 5
  private static let historyLandingReceiptVisibleSeconds: TimeInterval = readVisibleSeconds
  private static let quotaNoticeVisibleSeconds: TimeInterval = readVisibleSeconds
  private static let secureDiscardVisibleSeconds: TimeInterval = readVisibleSeconds
  /** If the attempt fails, stop after repeating the action three times (approximately 7.5 seconds) and switch to in-page guidance. */
  private static let hostWakeReassertLimit = 3

  /// Apple Official "Statement on Dictation Support": With RequestsOpenAccess
  /// Combo is a switch for keyboard extensions to obtain microphone functionality (Apple Engineer Forum Guide FB16791704).
  /// When true, the system dock no longer provides the system dictation key (ios, same as Typeless); this half only recognizes the setters provided by UIKit itself.
  /// Only the getter and setter methods are overwritten. When they are left empty, the system dock still displays the microphone. Therefore, all writes are passed to the super class.
  override var hasDictationKey: Bool {
    get { true }
    set { super.hasDictationKey = true }
  }

  /// That declaration is a one-time output operation sent by UIKit to the host, valid only for the current input session: the host has changed the session (the keyboard reappears).
  /// (Change the input box) will return to the default display of the microphone. Therefore, it should be reiterated once when it appears and when the input box is changed.
  private var dictationDeclaredDocument: UUID?

  private func declareDictationKey() {
    dictationDeclaredDocument = currentDocumentIdentifier
    hasDictationKey = true
  }

  /// `documentIdentifier` In Swift, it is not an optional UUID, but UIKit actually sets it to nil before the host connects (such as `viewDidLoad`).
  /// Reading directly will cause a crash during bridging, and the extension will be replaced by the system immediately. If it cannot be read as an optional value using KVC, it is considered non-existent.
  private var currentDocumentIdentifier: UUID? {
    (textDocumentProxy as? NSObject)?.value(forKey: "documentIdentifier") as? UUID
  }

  /**
   * A run performs one of three tasks: dictation, translation, or command execution;
   * Which one is determined by the entrance; having or not a selection does not change the mode: tapping the microphone capsule is for speaking, holding the capsule and sliding up to select a language is for translation.
   * Clicking the "Help me write" button is an instruction. The mode is frozen at `T_press`, the translation target is frozen at `T_confirm`, and the run does not change during execution.
   * There is only one destination: the current host input box.
   */
  private enum VoiceMode: Equatable {
    case dictation
    /** The associated value is a `T_confirm` frozen translation target language code (one of the commonly used translation targets for accounts). */
    case translation(String)
    case command
  }

  private enum VoicePanelState: Equatable {
    case idle
    case arming
    /** Hold down to cross the hint threshold: No run semantics, only on the in-place hinting of the capsule (gestures hinting). */
    case hinting
    /** Hold the capsule across the prompt threshold: Translation target selection; not run, pre-recorded remains as before. */
    case choosing
    case connecting
    case sustained
    case stopping
    case refining
    case needsApp
    case success
    case failure(String, opensApp: Bool = false, upgrade: Bool = false)
  }

  private struct QuotaNoticePayload {
    /** Temporary owner for display: ack is used only for storage, and must be equal to the owner at the moment of storage. */
    let ownerId: String
    let level: String
    let periodEndsAt: String
    let message: String
  }

  /// Cross-file sharing: The extensions for KeyboardDefaults / KeyboardLocalization should be read from the same container.
  /// Here, only heartbeat signals, standby markers, and the one-time transfer of host identity remain; the actual execution of the run is in `runs/<requestId>/`, and persistent data is stored in the files of PressayStore.
  let defaults = PressayAppGroup.defaults
  /// `device.json` Snapshot: Rereads once every time it occurs (KeyboardDefaults.swift).
  var deviceSnapshot: [String: Any] = PressayStore.device()
  /// `account.json.preferences` Snapshot: Reread with the device; empty if not logged in.
  var preferencesSnapshot: [String: Any] = PressayStore.preferences(ownerId: PressayStore.ownerId())
  /// Even after deleting the consumption result directory, it must still be reported; bound to the client run, cleared at the end.
  private var serverRunIds: [String: String] = [:]
  /// Terminal state metadata of the keyboard run (arrived with result.json), used and discarded when writing the exit history line.
  var runMetadata: [String: [String: Any]] = [:]
  var historyRunAuth: (runId: String, auth: PressayStore.AuthSnapshot)?
  /**
   * The context written into request.json during this round of oral narration, bound by run, only in memory:
   * When writing the history of the run, bring it along and discard it immediately; when the run ends, is canceled, there are changes in the account, or the keyboard is destroyed, it will also be discarded. It will be overwritten when the next round starts.
   * Do not read it separately, and do not log any information.
   */
  var runContext: (runId: String, context: [String: Any]?)?
  /**
   * Secure input contexts such as password fields allow local typing only. Disable voice, reading the selection, and all network requests,
   * Do not display the ongoing results directly on the screen.
   * Before the input view properties are obtained for the first time, they are considered nil, and safe handling is applied.
   */
  private var secureInputState: Bool?
  private var secureInput: Bool { secureInputState ?? true }

  /**
   * System standard keyboard background.
   *
   * `UIInputView(inputViewStyle: .keyboard)` is the official guidelines provided by UIKit for third-party keyboards:
   * The material, color scheme, and rounded corners of the built-in system keyboard are automatically coordinated with the lighting mode and the host.
   * Neither self-painted frosted glass nor solid color can achieve this – that’s the origin of "a right-angled plate covering the rounded panel".
   */
  private let keyboardMaterialView = UIInputView(frame: .zero, inputViewStyle: .keyboard)
  private var keyboardHeightConstraint: NSLayoutConstraint?

  private var activeRequestId: String?
  private var completedBeforeAttachment = false
  private var voicePressedAtTicks: UInt64 = 0 {
    didSet {
      guard voicePressedAtTicks > 0 else { voicePressedAt = nil; return }
      let now = mach_absolute_time()
      let elapsed = now - min(now, voicePressedAtTicks)
      var scale = mach_timebase_info_data_t()
      mach_timebase_info(&scale)
      let seconds = Double(elapsed) * Double(scale.numer) / Double(max(1, scale.denom)) / 1e9
      voicePressedAt = PressayRunStore.isoNow(Date(timeIntervalSinceNow: -seconds))
    }
  }
  private var voicePressedAt: String?
  private var voiceConfirmedAtTicks: UInt64 = 0
  private var voiceStoppedAtTicks: UInt64 = 0
  private var resultTimer: Timer?
  private var resultDeadline = Date.distantPast
  private var runStartedAt = Date.distantPast
  private var stopWakeDeadline = Date.distantPast
  private var hostWakeAttempted = false
  /// This run requires jumping to the host app, but the candidate has not been confirmed yet: Release the button and then proceed.
  private var hostWakeOnCommit = false
  /**
   * Number of times to retry opening the host app after a failed attempt.
   *
   * Every reiteration is like jumping again: when the host app cannot be claimed at all, the upper limit is not set, and the user will be interrupted every 2.5 seconds.
   * Pulling it away from the host once is more like a malfunction than calling it back. Once it reaches the upper limit, it stops reappearing, leaving only the boot process visible on the keyboard.
   */
  private var hostWakeReassertCount = 0
  private var lastPhase: PressayRunPhase?
  private var lastRemainingSeconds: Int64?
  private var voiceRemainingSeconds: Int64?
  private var keyboardVisible = false
  private var stopRequested = false
  private var captureLifecycle = PressayKeyboardCaptureLifecycle()
  private var voiceFeedbackWorkItem: DispatchWorkItem?
  private var voicePanelState: VoicePanelState = .idle
  /** Long-press timer from `T_press` ([holdHintSeconds]); a release before it fires is a tap. */
  private var holdHintWorkItem: DispatchWorkItem?
  /**
   * A press that is not confirmed yet: `T_press`, the mode and the selection are frozen and the account is checked,
   * but no start is written, so the host app does not open the microphone. Only a confirmation (a tap release, or a
   * release on a translation target or rewrite range) starts the capture; holding, choosing and cancelling never record.
   */
  private var pendingPressAuth: PressayStore.AuthSnapshot?

  // MARK: The mode of this run is real-time transcription

  /** This run's mode; when there is no run, it always defaults to voiceMode, which is determined by the entry in `T_press`, and the translation is targeted in `T_confirm`. */
  private var voiceMode: VoiceMode = .dictation
  /**
   * The `T_press` key freezes the selected area, which is the command material; nil for no selected area. Only in memory, no online connection, no storage.
   * The run ends, can be canceled, switch accounts, or enter a secure input context to terminate it. Read back the comparison before writing back.
   */
  private var frozenSelection: String?
  /**
   * The rewrite range `frozenSelection` was frozen from (held "Help me write" key, released on a block at `T_confirm`);
   * nil when the material is the selection read at `T_press`. Write-back recomputes this range around the cursor.
   */
  private var writingContext: [String: String] = [:]

  private func readWritingContext() -> [String: String] {
    guard !secureInput else { return [:] }
    var input: [String: String] = [:]
    if let text = textDocumentProxy.documentContextBeforeInput, !text.isEmpty {
      var units = text.utf16.suffix(PressayWritingWindow.before)
      if let first = units.first, UTF16.isTrailSurrogate(first) { units = units.dropFirst() }
      input["before"] = String(decoding: units, as: UTF16.self)
    }
    if let text = textDocumentProxy.documentContextAfterInput, !text.isEmpty {
      var units = text.utf16.prefix(PressayWritingWindow.after)
      if let last = units.last, UTF16.isLeadSurrogate(last) { units = units.dropLast() }
      input["after"] = String(decoding: units, as: UTF16.self)
    }
    return input
  }

  private var frozenScope: PressayRewriteScope? {
    didSet {
      if frozenScope == nil {
        rewriteAnchor = nil
        rewriteWalkGeneration &+= 1
      }
    }
  }
  private var rewriteAnchor: (window: RewriteContext, changes: Int, host: Int)?

  private func rewriteTargetMatches() -> Bool {
    guard let anchor = rewriteAnchor, anchor.host == hostSessionGeneration,
          anchor.changes == hostSelectionChangeCount else { return false }
    return anchor.window == rewriteWindow()
  }
  /** The run whose rewrite range is still being read (capture already runs since the release). */
  private var rewriteReadRequestId: String?
  /** The run that looked like listening from the release on: it keeps that look until the host app reports it. */
  private var rewriteListeningRequestId: String?
  /** A stop tapped while the range was still being read: it takes effect once the range is frozen and committed. */
  private var rewriteReadStopTicks: UInt64?
  private var commandOrigin: (app: String, document: UUID)?
  /// This command 'run' is received by the rebuilt keyboard: the initiated identity has been lost with the old instance, and the write-back only checks the election area.
  private var commandRunRestored = false
  /** This run has frozen the text of the sentence in the main text color, which is only displayed in real-time in the top bar audio status. */
  private var liveText = ""
  /** Unfrozen raw transcription (subtle text color). */
  private var partialText = ""
  private var lastLivePayload = ""
  /** Owner when the memory account-level state is temporarily stored; does not equal the current read owner, resulting in a complete cleanup. */
  private var stashedAuth = PressayStore.authSnapshot()
  private var stashedOwnerId: String? { stashedAuth?.ownerId }
  /// Direct writing observation window: After the direct writing is completed, observe the user's modifications to the newly written text.
  private var observationRunId: String?
  private var observation: PressayDictionaryObservation?
  /// Undo / redo of the latest dictation; cleared on any key, a new run, and a new host session.
  private var dictationUndo = PressayDictationUndo()
  private var observationOwnerId: String?
  private var observationGeneration = 0
  private var observationDocument: UUID?
  private var observationPollTimer: Timer?
  private var quotaNoticePollTimer: Timer?
  private var quotaNoticeTargetClearWorkItem: DispatchWorkItem?
  private var quotaNoticeDeferralGate = PressayQuotaNoticeDeferralGate()
  private var deferredQuotaNotice: QuotaNoticePayload?
  private var secureDiscardShownGeneration: Int?

  /// List enabled and currently selected item; list is controlled by the host app, selected item is controlled by the keyboard (KeyboardSurface.swift).
  /// Without Full Access, the reader derives the keyboard list and typing surface as. Pass the current Full Access state and system language to each read.
  private lazy var roster = KeyboardRoster(storage: .shared, fullAccess: hasFullAccess, systemLocale: Self.systemLocale)
  private static var systemLocale: String { Locale.preferredLanguages.first ?? "en" }
  /** Continuous state after confirmation: Stop only after another click (single click semantics); False during candidate holding. */
  private var voiceLockActive = false
  private var serviceReadinessTimer: Timer?
  /** The increment occurs every time the keyboard surface reappears; asynchronous notifications can only be sent back to the host session that initiated them. */
  private var hostSessionGeneration = 0
  private var lastRenderedServiceReady: Bool?
  /// Last time, the surface-guided teaching values were pushed; the model is re-pushed only when there are changes.
  private var lastRenderedCoach: String?

  override func viewDidLoad() {
    super.viewDidLoad()
    declareDictationKey()
    // Writer starts cleaning: Residual `.tmp` semi-finished products from the keyboard's own files.
    PressayStore.sweepKeyboardTemporaries()
    publishKeyboardStatus()
    view.backgroundColor = .clear
    view.isOpaque = false
    // The host rearranges the content to this height; without it, the host uses the old keyboard height layout, resulting in a "two-layer keyboard" overlay.
    inputView?.allowsSelfSizing = true
    keyboardMaterialView.translatesAutoresizingMaskIntoConstraints = false
    view.insertSubview(keyboardMaterialView, at: 0)
    NSLayoutConstraint.activate([
      keyboardMaterialView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      keyboardMaterialView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      keyboardMaterialView.topAnchor.constraint(equalTo: view.topAnchor),
      keyboardMaterialView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    let heightConstraint = view.heightAnchor.constraint(equalToConstant: Self.baseKeyboardHeight)
    // 999 instead of required: The system will hang temporarily due to height constraints during input method switching.
    // In cases of conflicts, the entire line of text is skipped over. This is precisely the root cause of the problem—when content from another keyboard is overlapped with current text.
    heightConstraint.priority = UILayoutPriority(999)
    heightConstraint.isActive = true
    keyboardHeightConstraint = heightConstraint
    refreshSecureInputState()
    mountSurface()
  }

  /**
   * The keyboard interface is a set of RN surfaces: the native system only provides a material base for third-party keyboards, with RN views placed on top.
   * And the transparent control on the Earth key position. The first model is provided with initial attributes, and the first frame is complete.
   */
  private func mountSurface() {
    PressayKeyboardBridge.delegate = self
    guard surfaceView == nil, let surface = KeyboardSurfaceHost.makeSurface(withInitialModel: modelJSON()) else { return }
    surface.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(surface)
    NSLayoutConstraint.activate([
      surface.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      surface.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      surface.topAnchor.constraint(equalTo: view.topAnchor),
      surface.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    surfaceView = surface
  }

  /// Read the files written in the host app again when they appear, and compress your own historical logs (the writer only compresses their own files).
  private func reloadSharedState() {
    rebindOwnerIfNeeded()
    deviceSnapshot = PressayStore.device()
    preferencesSnapshot = PressayStore.preferences(ownerId: ownerId())
    refreshSecureInputState()
    compactKeyboardHistory()
  }

  /**
   * Account Merge Point: The resident keyboard process does not detect the host app switching accounts.
   * The owner of `auth.json` must be read aloud before its appearance, writing, receipt of the ticket, and before the main text is released from the network.
   * Comparison of owner during memory state temporary storage; if not equal, the entire account-level memory state is cleared—freezing the selection area.
   * Real-time transcription, run metadata, ongoing runs, in-transit rewriting and quota mailboxes, none of these are saved to disk.
   * Bring in new accounts (align with the same guard on the Android side, and also guard the main text from leaving the outlet).
   * Check if the owner has not changed: The caller with the old account snapshot will receive false, and this action must be abandoned.
   */
  @discardableResult
  func rebindOwnerIfNeeded() -> Bool {
    // A keyboard can sleep through logout and sign-in by the same account.
    let auth = PressayStore.authSnapshot()
    guard stashedAuth != auth else { return true }
    let owner = auth?.ownerId
    // The ongoing run belongs to the old owner: write the cancel mark to hand over the host app to seal the microphone and channel, and end the keyboard side immediately.
    if let requestId = activeRequestId {
      resultTimer?.invalidate()
      resultTimer = nil
      holdHintWorkItem?.cancel()
      holdHintWorkItem = nil
      if captureLifecycle.cancel(requestId) {
        postRequest(action: "cancel", requestId: requestId)
      }
      captureLifecycle.finish(requestId)
      serverRunIds[requestId] = nil
      activeRequestId = nil
      clearDeliveryWait()
      retryState = nil
    }
    completedBeforeAttachment = false
    pendingPressAuth = nil
    holdHintWorkItem?.cancel()
    holdHintWorkItem = nil
    voicePressedAtTicks = 0
    voiceConfirmedAtTicks = 0
    voiceStoppedAtTicks = 0
    stopRequested = false
    hostWakeAttempted = false
    hostWakeOnCommit = false
    hostWakeReassertCount = 0
    lastPhase = nil
    lastRemainingSeconds = nil
    voiceRemainingSeconds = nil
    voiceLockActive = false
    // The freeze selection and actions for the old account are voided: no host writing, no history recording.
    voiceMode = .dictation
    frozenSelection = nil
    frozenScope = nil
    writingContext = [:]
    commandOrigin = nil
    commandRunRestored = false
    liveText = ""
    partialText = ""
    lastLivePayload = ""
    runMetadata.removeAll()
    historyRunAuth = nil
    runContext = nil
    serverRunIds.removeAll()
    observationPollTimer?.invalidate()
    observationPollTimer = nil
    observation = nil
    observationOwnerId = nil
    observationRunId = nil
    observationDocument = nil
    // The last dictation kept for undo/redo is the old account's text: the new account never gets to remove or re-insert it.
    dictationUndo.clear()
    // Invalidate pending rewrite acknowledgments and quota notices because they belong to the previous owner.
    clearNotices()
    quotaNoticeDeferralGate.reset()
    deferredQuotaNotice = nil
    defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
    // Preferences snapshots are also account-level memory: Deleted by the owner
    // Snapshot, rebuilt with the new owner's current account.json; if not readable, it means empty — historyRetention cannot be read.
    // Retention period will not be compressed during the entire cycle.
    preferencesSnapshot = PressayPreferencesSnapshotPolicy.snapshotAtRendezvous(
      stashedOwnerId: stashedOwnerId,
      currentOwnerId: owner,
      sessionChanged: stashedAuth?.accessToken != auth?.accessToken,
      stashedSnapshot: preferencesSnapshot,
      freshlyLoadedForCurrentOwner: { PressayStore.preferences(ownerId: owner) }
    )
    stashedAuth = auth
    transitionVoicePanel(to: .idle)
    publishModel()
    return false
  }

  /// A new editor must provide its own permission. Unknown cannot inherit a previous editor's value.
  private func refreshSecureInputState() {
    secureInputState = textDocumentProxy.isSecureTextEntry
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    declareDictationKey()
    clearNotices()
    // The keyboard shown again (maybe in another app): the latest dictation is not undoable here.
    dictationUndo.clear()
    hostSessionGeneration &+= 1
    if let requestId = activeRequestId, PressayRunStore.exists(.result, requestId: requestId) {
      completedBeforeAttachment = true
    }
    keyboardVisible = true
    // New Host Session: Apparently, the old group characters were discarded at the surface level, and the current host starts again with uppercase and lowercase.
    inputGeneration &+= 1
    lastDocument = currentDocumentIdentifier
    defaults.set(true, forKey: "keyboard_visible")
    defaults.set(hostSessionGeneration, forKey: "keyboard_host_session_generation")
    publishKeyboardStatus()
    reloadSharedState()
    let showSecureDiscard = secureInput ? enterSecureInput() : false
    // After the host app updates the list, it must pass through here before returning to the host; no separate notification direction for App→Keyboard is required.
    roster.reload(fullAccess: hasFullAccess, systemLocale: Self.systemLocale)
    restorePendingRequestIfNeeded()
    if activeRequestId == nil, hasFullAccess, !secureInput, ownerId() != nil {
      CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("ai.pressay.keyboard.prepare" as CFString), nil, nil, true)
    }
    if activeRequestId == nil {
      voiceLockActive = false
      transitionVoicePanel(to: .idle)
      publishModel()
    }
    showSecureDiscardNoticeOnce(hadConfirmedRun: showSecureDiscard)
    publishModel()
    if let owner = ownerId() { PressayStore.compactKeyboardDictionaryLog(ownerId: owner) }
    startQuotaNoticePolling()
    startServiceReadinessMonitoring()
    // When switching from another input method, there is a high possibility of carrying over the residual from the previous keyboard, which will be reiterated upon occurrence.
    keyboardHeightConstraint?.constant = Self.baseKeyboardHeight
    view.setNeedsLayout()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    declareDictationKey()
  }

  override func viewWillDisappear(_ animated: Bool) {
    endDictionaryObservation()
    // A press still held when the keyboard leaves never started a capture: drop it with nothing to cancel.
    if pendingPressAuth != nil, activeRequestId == nil { resetVoiceControls(feedback: .idle) }
    if activeRequestId != nil && !hostWakeAttempted { abortActiveRun() }
    keyboardVisible = false
    clearNotices()
    defaults.set(false, forKey: "keyboard_visible")
    defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
    quotaNoticeTargetClearWorkItem?.cancel()
    quotaNoticeTargetClearWorkItem = nil
    quotaNoticePollTimer?.invalidate()
    quotaNoticePollTimer = nil
    PressayQuotaNoticeStore.removeAll()
    quotaNoticeDeferralGate.reset()
    deferredQuotaNotice = nil
    serviceReadinessTimer?.invalidate()
    serviceReadinessTimer = nil
    // Host identity is transferred once: The keyboard is cleared when it is folded away, preventing any remnants from the previous host across sessions.
    for key in ["keyboard_host_bundle_id", "keyboard_host_bundle_id_pid", "keyboard_host_bundle_id_at"] {
      defaults.removeObject(forKey: key)
    }
    defaults.synchronize()
    super.viewWillDisappear(animated)
  }

  // MARK: - Layout Skeleton

  /// The total keyboard height is the same as Typeless; all other geometries are on the RN surface.
  private static let baseKeyboardHeight: CGFloat = 264

  // MARK: - Switch bar

  /**
   * Case handling: The layout keyboard is capitalized by default. If the host requires all letters to be capitalized, it will be directly locked. Email addresses, URLs, and passwords remain in lowercase.
   * The pinyin is started with "off". Features of the read-only keyboard (`autocapitalizationType`, `keyboardType`, `isSecureTextEntry`).
   * Since `documentContext` is not available for reading, it is not possible to capitalize each line. There is no attempt to pretend to do so.
   */
  private func autoShift(for entry: KeyboardEntry) -> String {
    guard !entry.usesPinyin else { return "off" }
    if textDocumentProxy.isSecureTextEntry == true { return "off" }
    switch textDocumentProxy.keyboardType ?? .default {
    case .emailAddress, .URL:
      return "off"
    default:
      break
    }
    return textDocumentProxy.autocapitalizationType == .allCharacters ? "locked" : "shifted"
  }

  // MARK: - RN Keyboard Surface: Native mode only for sending models and performing actions

  private var surfaceView: UIView?
  /// The list of system input methods for the Earth Key can only be received by native controls: RN will handle the appearance and position, and a transparent control will be placed at the same location.
  private var globeControl: UIControl?
  /// Host input session level: The increment occurs when the keyboard appears or the focus moves to another input box, indicating that the group character buffer is discarded accordingly.
  private var inputGeneration = 0
  private var lastDocument: UUID?
  /// Volume transferred from the host app during listening; unsubscribed when leaving the listening mode, no empty notifications in standby mode.
  private var levelToken: Int32?

  /// Read-only prompt at the top of the keyboard: Only one item can be selected at a time; actions are returned with the ID, and clicks after expiration will be discarded.
  private var retryOrigin: (app: String, document: UUID)?
  private var retryState: String?
  private var speechFallbackShownFor: String?
  private var deliveryWait: DispatchWorkItem?
  private var deliveryQuota = false

  private enum NoticeKind {
    case learning
    case quotaBackup
    case quota
    case landing
    case secureDiscard
    case fullAccess
    /** Recording or delivery failed: Do not write it next to the capsule, instead place it in the top bar for reading. */
    case failure
    /** Microphone interruption: The text has been delivered as usual, only indicating that the oral presentation ends here, with the note "warning". */
    case truncated
  }

  private struct Notice {
    let id: Int
    let kind: NoticeKind
    let text: String
    let action: String?
    let perform: () -> Void
    let tone: String
  }

  private let noticeScheduler = PressayNotificationScheduler<Notice>()
  private var notice: Notice? { noticeScheduler.current?.content }
  private var noticeSerial = 0
  private var noticeOwner: String?
  private var noticeDismissWorkItem: DispatchWorkItem?

  private var coveredLearning: Int?

  func surfaceNoticeVisibility(_ identifier: Int, visible: Bool) {
    guard notice?.id == identifier, notice?.kind == .learning else { return }
    coveredLearning = visible ? nil : identifier
    commitNotice()
  }

  private func commitNotice() {
    noticeDismissWorkItem?.cancel()
    noticeDismissWorkItem = nil
    let now = PressayNotificationScheduler<Notice>.now
    if noticeOwner != ownerId() {
      noticeScheduler.clear(now: now)
      noticeOwner = ownerId()
    }
    noticeScheduler.advance(now)
    let covered = coveredLearning != nil && notice?.id == coveredLearning
    noticeScheduler.setVisible(!covered, now: now)
    if !covered, let entry = noticeScheduler.current, let remaining = entry.remainingMs {
      let work = DispatchWorkItem { [weak self] in self?.commitNotice() }
      noticeDismissWorkItem = work
      DispatchQueue.main.asyncAfter(deadline: .now() + remaining / 1000, execute: work)
    }
    publishModel()
  }

  private func clearNotices() {
    coveredLearning = nil
    noticeDismissWorkItem?.cancel()
    noticeDismissWorkItem = nil
    noticeScheduler.clear(now: PressayNotificationScheduler<Notice>.now)
    noticeOwner = ownerId()
    publishModel()
  }

  private func showNotice(_ kind: NoticeKind, text: String, action: String?, seconds: TimeInterval?, tone: String? = nil, key: String? = nil, perform: @escaping () -> Void = {}) {
    guard keyboardVisible else { return }
    if noticeOwner != ownerId() { clearNotices() }
    noticeSerial += 1
    let resolvedTone = tone ?? (kind == .failure ? "error" : ([NoticeKind.secureDiscard, .fullAccess, .truncated].contains(kind) ? "warning" : "info"))
    let identity = key ?? String(describing: kind)
    let now = PressayNotificationScheduler<Notice>.now
    noticeScheduler.advance(now)
    let id = kind == .landing ? (noticeScheduler.entry(key: identity)?.content.id ?? noticeSerial) : noticeSerial
    let owner = ownerId()
    let generation = hostSessionGeneration
    let value = Notice(id: id, kind: kind, text: text, action: action, perform: { [weak self] in
      guard let self, self.keyboardVisible, self.hostSessionGeneration == generation,
            self.ownerId() == owner, self.notice?.id == id else { return }
      perform()
    }, tone: resolvedTone)
    if kind == .landing, noticeScheduler.update(key: identity, content: value, now: now) {
      // Copy Retry updates the current task without adding or extending the visible duration.
      commitNotice()
      return
    }
    let priority: Int
    switch kind {
    case .learning: priority = 5
    case .landing: priority = 0
    case .failure: priority = 0
    case .secureDiscard: priority = 1
    case .truncated: priority = 2
    case .fullAccess: priority = 3
    case .quota, .quotaBackup: priority = 4
    }
    noticeScheduler.post(key: identity, fifo: kind == .landing, priority: priority,
                         durationMs: seconds.map { $0 * 1000 }, content: value, now: now)
    commitNotice()
  }

  private func dropNotice(_ kind: NoticeKind) {
    noticeScheduler.removeWhere({ $0.content.kind == kind }, now: PressayNotificationScheduler<Notice>.now)
    commitNotice()
  }

  /** No read prompt for the voice key when not fully accessed: The action is to open "Settings → Pressay", and the switch is located in the "Keyboard" section. */
  private func showFullAccessNotice() {
    showNotice(
      .fullAccess,
      text: localized("full_access_required_notice"),
      action: localized("open_settings_action"),
      seconds: Self.readVisibleSeconds
    ) { [weak self] in
      guard let self else { return }
      self.openAppFromNotice("app-settings:")
    }
  }

  /** The current security host level is only covered once, for 5 seconds, with zero tactile feedback; no red failure is used to represent a fault. */
  private func showSecureDiscardNoticeOnce(hadConfirmedRun: Bool) {
    guard hadConfirmedRun, keyboardVisible, secureInput,
          secureDiscardShownGeneration != hostSessionGeneration else { return }
    secureDiscardShownGeneration = hostSessionGeneration
    showNotice(.secureDiscard, text: localized("secure_voice_discarded_notice"), action: nil, seconds: Self.secureDiscardVisibleSeconds)
  }

  /// App Review 4.4: an extension carries no marketing or in-app purchase prompts, so quota notices on the iOS
  /// keyboard only inform and never offer an upgrade; purchases stay in the host app.
  private func showQuotaNotice(_ quota: QuotaNoticePayload, generation: Int) {
    let exhausted = quota.level == "exhausted"
    showNotice(.quota, text: quota.message, action: nil,
               seconds: Self.quotaNoticeVisibleSeconds, tone: exhausted ? "warning" : "info")
  }

  /// When the jump fails or cannot be confirmed, allow manual opening of the guide from the current key surface, without replaying the run.
  private func openAppFromNotice(_ raw: String = "pressay://") {
    let generation = hostSessionGeneration
    let owner = ownerId()
    let serial = notice?.id
    openMainApp(raw) { [weak self] in
      guard let self, self.keyboardVisible, self.hostSessionGeneration == generation,
            self.ownerId() == owner, self.notice?.id == serial else { return }
      self.showNotice(.failure, text: self.localized("manual_open_app"), action: nil, seconds: Self.readVisibleSeconds)
    }
  }

  private func showFailureNotice(_ message: String, opensApp: Bool, upgrade: Bool) {
    let generation = hostSessionGeneration
    let owner = ownerId()
    // An upgrade recovery stays a plain message on the keyboard (App Review 4.4, see showQuotaNotice).
    let opens = opensApp && !upgrade
    showNotice(.failure, text: message, action: opens ? localized("open_app_action") : nil,
               seconds: Self.readVisibleSeconds) { [weak self] in
      guard opens, let self, self.keyboardVisible, self.hostSessionGeneration == generation,
            self.ownerId() == owner else { return }
      self.openAppFromNotice("pressay://")
    }
  }

  private func ownsResult(_ auth: PressayStore.AuthSnapshot?) -> Bool {
    guard let auth, rebindOwnerIfNeeded(), auth == stashedAuth else { return false }
    return PressayAccountOwnerPolicy.ownsResult(
      resultOwnerId: auth.ownerId, stashedOwnerId: stashedOwnerId, currentOwnerId: ownerId()
    )
  }

  private func copyResult(_ text: String, auth: PressayStore.AuthSnapshot?) -> Bool {
    guard hasFullAccess, !secureInput, ownsResult(auth) else { return false }
    UIPasteboard.general.string = text
    return UIPasteboard.general.string == text
  }

  /// Do not display the main text; copy and retry, but do not cross account boundaries, host levels, or security input boundaries.
  private func showHistoryLandingReceipt(runId: String, text: String, copied: Bool, auth: PressayStore.AuthSnapshot?, review: String? = nil) {
    guard keyboardVisible, !secureInput, ownsResult(auth) else { return }
    let generation = hostSessionGeneration
    let outcome = localized(copied ? "delivery_copied" : "delivery_copy_failed")
    let receipt = [review, outcome].compactMap { $0 }.joined(separator: "\n")
    showNotice(.landing, text: receipt,
               action: localized("copy_result_action"), seconds: Self.historyLandingReceiptVisibleSeconds,
               tone: copied && review == nil ? "info" : "warning", key: "landing:\(runId)") { [weak self] in
      guard let self, self.keyboardVisible, !self.secureInput,
            self.hostSessionGeneration == generation, self.ownsResult(auth) else { return }
      self.showHistoryLandingReceipt(runId: runId, text: text, copied: self.copyResult(text, auth: auth), auth: auth, review: review)
    }
  }

  /// Currently active typing surface: The selected item is not a typing surface (safe input), and an embedded English back surface is present.
  /// When the selected item is selected before full access, the typing starts immediately, as determined by `KeyboardRoster.resolve`.
  private var typingEntry: KeyboardEntry {
    roster.typingEntry
  }

  /// There are only eight possible values for `return`; it reads keyboard features, not the host text.
  private func returnKeyType() -> String {
    switch textDocumentProxy.returnKeyType ?? .default {
    case .go: return "go"
    case .join: return "join"
    case .next: return "next"
    case .continue: return "continue"
    case .search, .google, .yahoo: return "search"
    case .send: return "send"
    case .done: return "done"
    default: return "return"
    }
  }

  /**
   * Capsule Presentation (voice keyboard six states): The state machine and text determination remain in the native version. Here, it's just about "what the visuals look like"; where the text is placed is determined by RN based on the state.
   * Status of standby class display for microphone (solid = Host app in standby mode can be spoken directly, hollow = App to be resumed this time); recording shows a large circle and waveform.
   * Success prompts without text, failure prompts at the top bar (same as Typeless), both similar to standby status; success is reported as "success", and the RN takes the full progress accordingly.
   */
  private func voicePresentation() -> [String: Any] {
    var state = "idle"
    var text = localized(idleCapsuleKey)
    var content = "onOverlay"
    var showMic = false
    var waving = false
    var translationLanguage: String?
    switch voicePanelState {
    case .idle, .failure:
      showMic = true
    case .success:
      state = "success"
      showMic = true
    case .arming:
      state = "arming"
      showMic = true
    case .hinting:
      // Hint is neither a failure nor a run: the entrance surface itself carries it, and the color remains in a standby state.
      // Only the capsule hints: held without preferred translation targets, it suggests adding one first.
      state = "hinting"
      text = localized("hold_translate_setup")
      showMic = true
    case .choosing:
      // The selection surface is not run: Do not display the abort ×, do not play the waveform, the blocks are drawn by RN according to the model
      // (translation targets for the capsule, rewrite ranges for the "Help me write" key).
      state = "choosing"
      showMic = true
    case .connecting:
      // Tap to confirm to become a large circle, the same as what Typeless sees: The preparation phase involves drawing a static point, and only jumps when there is a sound.
      switch PressayCommandModePolicy.rangeReadLook(
        listeningSinceRelease: voiceMode == .command && activeRequestId != nil && rewriteListeningRequestId == activeRequestId,
        hostWakeAttempted: hostWakeAttempted,
        stopPending: rewriteReadStopTicks != nil)
      {
      case .connecting:
        state = "connecting"
        text = localized("capsule_connecting")
      case .listening:
        // A rewrite range run captures from the release on while the range is read: it looks like listening at once.
        state = "listening"
        text = localized("capsule_locked")
      case .refining:
        state = "refining"
        text = localized("refining")
      }
      waving = true
    case .sustained:
      // The termination discipline always stops after another click: The prompt should specify the way to end, so users cannot guess.
      state = "listening"
      if let remaining = voiceRemainingSeconds {
        let endingValues = ["seconds": "\(remaining)"]
        text = remaining <= PressaySpeechTiming.urgentCountdownMs / 1_000
          ? localized("voice_ending_seconds", values: endingValues)
          : localized("voice_ending_soon")
      } else {
        // The capsule does not express actions, and the pattern is only written in this line of hints.
        switch voiceMode {
        case .dictation:
          text = localized("capsule_locked")
        case .translation(let language):
          // The language name is not taken as native: a placeholder is left in the prompt. For RN, use the same native language name as for the selected language block.
          let translationValues = ["language": "{language}"]
          text = localized("capsule_translation_listening", values: translationValues)
          translationLanguage = language
        case .command:
          // With material the edit layout titles the prompt itself ("Speak to edit"): this line only says how to stop.
          text = (frozenSelection ?? "").isEmpty ? localized("capsule_command_mode_listening") : localized("capsule_locked")
        }
      }
      waving = true
    case .stopping, .refining:
      state = "refining"
      text = localized("refining")
    case .needsApp:
      state = "needsApp"
      text = localized("capsule_needs_app")
      content = "warning"
    }
    var presentation: [String: Any] = [
      "state": state,
      "text": text,
      "contentTone": content,
      "showMic": showMic,
      "micFilled": serviceActive,
      "waving": waving,
      "runActive": recordingActive && voicePanelState != .choosing,
    ]
    if let translationLanguage { presentation["translationLanguage"] = translationLanguage }
    if voicePanelState == .choosing, voiceMode == .command { presentation["picker"] = "rewrite" }
    // Edit layout: the command run previews the material it rewrites while it connects and listens.
    if state == "listening" || state == "connecting", voiceMode == .command,
       let material = frozenSelection, !material.isEmpty {
      presentation["editPreview"] = PressayRewriteRangePolicy.preview(material)
    }
    return presentation
  }

  /**
   * Account Frequently Used Translation Targets (Model `translationLanguages`, surface runtime): Read account preference snapshots.
   * The snapshot appears with the keyboard and rereads the meeting point with the account; the keyboard is read-only, and additions, deletions, and sorting are only done in the host app.
   */
  private func translationLanguages() -> [String] {
    PressayTranslationPolicy.languages(preferences: preferences(), secureInput: secureInput)
  }

  /**
   * Bootstrap teaching marker: The practice page of the host app refreshes every second on the frontend, and only those refreshes within the last five seconds are recognized.
   * No teaching is provided in secure inputs. The host app in other hosts will not hang markers, so there is no need (and it is also impossible to publicly determine) who the host is.
   */
  private var onboardingCoach: String? {
    // A readable practice marker must never replace the typing fallback without Full Access.
    guard hasFullAccess, !secureInput else { return nil }
    return PressayPractice.current(defaults)
  }

  /// The marker appears, causing a switch to the voice interface (the selection is remembered as if the user has swiped over it), and the model is pushed back. Removing or expiring the marker also triggers a re-push, and the mask disappears accordingly.
  private func refreshOnboardingCoach(force: Bool = false) {
    let coach = onboardingCoach
    guard force || coach != lastRenderedCoach else { return }
    lastRenderedCoach = coach
    if coach != nil, roster.selected.isTyping, !recordingActive, let voice = roster.entries.first(where: { $0.isVoice }) {
      _ = roster.select(id: voice.id)
    }
    publishModel()
  }

  /// Unique line format for RN (src/keyboard/model.ts `KeyboardModel`); fields with the same name but different meanings are at both ends.
  private func modelJSON() -> String {
    let typing = typingEntry
    var model: [String: Any] = [
      "platform": "ios",
      "height": Self.baseKeyboardHeight,
      "appearance": traitCollection.userInterfaceStyle == .dark ? "dark" : "light",
      "locale": displayLocale(),
      "hostGeneration": inputGeneration,
      "keyboards": roster.entries.map { ["id": $0.id, "kind": $0.isVoice ? "voice" : "ime", "glyph": $0.isVoice ? "" : $0.glyph] },
      "selectedId": roster.selected.id,
      "face": (secureInput || roster.selected.isTyping) ? "typing" : "voice",
      "typing": ["id": typing.id, "layout": typing.layout, "schema": typing.engineSchema.map { $0 as Any } ?? NSNull()] as [String: Any],
      "secureInput": secureInput,
      "needsGlobe": needsInputModeSwitchKey,
      "returnKey": returnKeyType(),
      "autoShift": autoShift(for: typing),
      "numericField": [UIKeyboardType.numberPad, .decimalPad, .phonePad, .asciiCapableNumberPad].contains(textDocumentProxy.keyboardType ?? .default),
      "voiceHintPending": !secureInput && keyboardLocal()["voiceKeyHintSeen"] as? Bool != true,
      "voice": voicePresentation(),
      "voiceEdit": dictationUndo.edit.map { $0 as Any } ?? NSNull(),
      "coach": lastRenderedCoach.map { $0 as Any } ?? NSNull(),
      "translationLanguages": translationLanguages(),
      "switchTutorial": PressayKeyboardSwitchTutorialPolicy.shouldShow(
        secureInput: secureInput,
        runActive: recordingActive,
        coachActive: lastRenderedCoach != nil,
        switchableFaces: roster.entries.count,
        seen: switchTutorialSeen
        // No teaching when full access is not enabled: The keyboard must be in a state where keys are ready to be used as soon as it appears (reviewed at 4.4.1, this screen is the one being rechecked). No card can be placed on it first.
      ) && hasFullAccess,
    ]
    if let notice {
      model["notice"] = [
        "id": notice.id,
        "text": notice.text,
        "action": notice.action.map { $0 as Any } ?? NSNull(),
        "tone": notice.tone,
        "icon": notice.tone == "info" ? "none" : "alert",
      ] as [String: Any]
    } else {
      model["notice"] = NSNull()
    }
    guard let data = try? JSONSerialization.data(withJSONObject: model),
          let json = String(data: data, encoding: .utf8) else { return "{}" }
    return json
  }

  private func publishModel() {
    updateLevelObservation()
    PressayKeyboardBridge.publishModel(modelJSON())
  }

  /** Volume is meaningful only when listening: subscribe upon entry, unsubscribe upon exit; align once before each model release, and any changes to the state will be reflected in all paths. */
  private func updateLevelObservation() {
    let listening = voicePanelState == .sustained
    if listening, levelToken == nil {
      levelToken = PressayLevelSignal.observe(on: .main) { level in
        PressayKeyboardBridge.publishLevel(level)
      }
    } else if !listening, let token = levelToken {
      PressayLevelSignal.stopObserving(token)
      levelToken = nil
    }
  }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    publishModel()
  }

  /// The timestamp associated with each touch event is a monotonic clock value in milliseconds, and it is consistent with that of `mach_absolute_time`.
  /// Not taken within the last 5 seconds (abnormal conversion), prevent `T_press` from drifting away.
  private static func machTicks(fromUptimeMs milliseconds: Double) -> UInt64 {
    let now = mach_absolute_time()
    guard milliseconds > 0 else { return now }
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    let ticksPerMs = 1_000_000 * Double(timebase.denom) / Double(max(timebase.numer, 1))
    let ticks = UInt64(milliseconds * ticksPerMs)
    let tolerance = UInt64(5_000 * ticksPerMs)
    return ticks > now || now - ticks > tolerance ? now : ticks
  }

  func surfaceReady() {
    publishModel()
  }

  /// Top screen; when there is marked text in the host, `insertText` replaces the entire text.
  func surfaceInsertText(_ text: String) {
    dropDictationUndo()
    textDocumentProxy.insertText(text)
  }

  /// Any key typed on Pressay ends undo / redo of the latest dictation (as in Typeless).
  private func dropDictationUndo() {
    if dictationUndo.clear() { publishModel() }
  }

  /**
   * Undo key: take back the latest voice write (a dictation or translation insert, or a command result put back to
   * its material), only while the written text still sits right before the cursor with nothing selected. Otherwise
   * the host changed: drop the key and leave the host alone. The observation window of that run ends unsettled,
   * since its text is gone.
   */
  func surfaceUndoDictation() {
    guard !recordingActive else { return }
    if let step = dictationUndo.undo(
      before: textDocumentProxy.documentContextBeforeInput,
      selected: textDocumentProxy.selectedText
    ) {
      applyUndoStep(step)
      endDictionaryObservation()
    }
    publishModel()
  }

  /// Redo key: write the undone text again at the cursor, only while the text before it is what undo left.
  func surfaceRedoDictation() {
    guard !recordingActive else { return }
    if let step = dictationUndo.redo(
      before: textDocumentProxy.documentContextBeforeInput,
      selected: textDocumentProxy.selectedText
    ) {
      applyUndoStep(step)
    }
    publishModel()
  }

  private func applyUndoStep(_ step: PressayUndoStep) {
    for _ in 0 ..< step.delete { textDocumentProxy.deleteBackward() }
    if !step.write.isEmpty { textDocumentProxy.insertText(step.write) }
  }

  /**
   * Group string inline written into the host (candidates, same as Typeless): If not empty, it is marked as text; if empty, an empty string is written first and then the mark is closed.
   * No partial coding left behind. Decisions made by RN, followed strictly.
   */
  func surfaceSetComposition(_ text: String) {
    dropDictationUndo()
    if text.isEmpty {
      textDocumentProxy.setMarkedText("", selectedRange: NSRange(location: 0, length: 0))
      textDocumentProxy.unmarkText()
    } else {
      textDocumentProxy.setMarkedText(text, selectedRange: NSRange(location: (text as NSString).length, length: 0))
    }
  }

  func surfaceDeleteBackward() {
    dropDictationUndo()
    textDocumentProxy.deleteBackward()
  }

  /** Return in non-grouped character state: First settle the observation window (dictionary「Observation Window»), then write a new line according to the subject's meaning. */
  func surfacePerformReturn() {
    dropDictationUndo()
    let snapshot = observation != nil && observationOwnerId == ownerId()
      && PressayStore.hasDataSendingConsent(ownerId: observationOwnerId) ? readFieldSnapshot() : nil
    if let snapshot { _ = observation?.observe(content: snapshot, now: Date().timeIntervalSince1970) }
    endDictionaryObservation(confirmed: snapshot != nil)
    textDocumentProxy.insertText("\n")
  }

  /// Switch only the interface, layout, and engine; the ongoing run and total keyboard height are unaffected.
  func surfaceSelectKeyboard(_ identifier: String) {
    guard identifier != roster.selected.id, !recordingActive, roster.select(id: identifier) else { return }
    publishModel()
  }

  /// 「 understood 」: Recorded by expanding the own sandbox and re-pushing the model. Teaching will not appear again.
  func surfaceMarkSwitchTutorialSeen() {
    markSwitchTutorialSeen()
    publishModel()
  }

  func surfaceAdvanceInputMode() {
    advanceToNextInputMode()
  }

  func surfaceOpenTranslationSettings() {
    openMainApp("pressay://translation")
  }

  func surfaceOpenKeyboardSettings() {
    openMainAppKeyboards()
  }

  /**
   * Capsule Press (gestures Single Tap Semantic): `T_press` Takes the timestamp provided by the touch event, without capturing the moment when it is forwarded by JS.
   * "Run" in the running mode has only one meaning: stop—the run in any mode will stop the capsule. The capsule always defaults to the spoken candidate, without reading the selected candidate.
   */
  func surfaceVoicePressIn(_ timestampMs: Double) {
    if retryState == "ready" { abortActiveRun() }
    traceKeyPath("voice in t=\(timestampMs) \(keyPathState())")
    let ticks = Self.machTicks(fromUptimeMs: timestampMs)
    if voiceLockActive, activeRequestId != nil {
      voiceLockActive = false
      finishRecording(atTicks: ticks)
      return
    }
    if let reading = rewriteReadRequestId, reading == activeRequestId, voiceConfirmedAtTicks == 0 {
      // The run cannot stop before it is committed: remember the tap and stop as soon as the range is frozen.
      if rewriteReadStopTicks == nil {
        rewriteReadStopTicks = ticks
        publishModel()
      }
      return
    }
    beginVoiceCandidate(entry: .microphone, atTicks: ticks)
  }

  /**
   * Two entry-point shared candidate actions: The mode is determined by the entry point and is frozen in place. The presence or absence of a selection does not change the mode.
   * Only the "Help Me Write" key is read once at this moment for `selectedText` command material. The safe input context is not read.
   * No material available, no need for synthesis or guessing; just read the screen.
   */
  private static var versionBlocked: Bool {
    let store = PressayAppGroup.defaults
    if store.string(forKey: "keyboardVersionRejection") != nil { return true }
    guard let json = store.string(forKey: "clientPolicy"), let data = json.data(using: .utf8),
          let cache = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
    return cache["blocked"] as? Bool == true
  }

  /// The extension only refreshes when a clear elimination error is received in the business request, otherwise it retains the block without obtaining valid results.
  private static func recordVersionRejection(_ data: Data?, _ response: URLResponse?) {
    guard (response as? HTTPURLResponse)?.statusCode == 403, let data,
          let error = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          error["code"] as? String == "client_unsupported" else { return }
    let rejection = UUID().uuidString
    PressayAppGroup.defaults.set(rejection, forKey: "keyboardVersionRejection")
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(),
                                         CFNotificationName("ai.pressay.keyboard.version-rejected" as CFString), nil, nil, true)
    guard let base = apiBaseURL, let url = URL(string: "\(base)/api/client-policy"),
          let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String else { return }
    var request = URLRequest(url: url)
    request.timeoutInterval = 15
    request.setValue("pressay-ios/\(version)", forHTTPHeaderField: "X-DF-Client")
    URLSession(configuration: .ephemeral).dataTask(with: request) { data, response, _ in
      guard (response as? HTTPURLResponse)?.statusCode == 200, let data,
            let policy = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            let status = policy["status"] as? String, ["supported", "deprecated", "unsupported"].contains(status),
            policy["downloadUrl"] as? String == "https://apps.apple.com/app/id6793432219",
            let minimum = policy["minimumVersion"] as? String, let recommended = policy["recommendedVersion"] as? String,
            [minimum, recommended].allSatisfy({ $0.range(of: #"\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z"#, options: .regularExpression) != nil }),
            minimum.compare(recommended, options: .numeric) != .orderedDescending else { return }
      let store = PressayAppGroup.defaults
      guard store.string(forKey: "keyboardVersionRejection") == rejection else { return }
      let snapshot: [String: Any] = ["policy": policy, "blocked": status == "unsupported", "dismissedAt": NSNull()]
      if let bytes = try? JSONSerialization.data(withJSONObject: snapshot), let json = String(data: bytes, encoding: .utf8) {
        store.set(json, forKey: "clientPolicy")
        if status != "unsupported" { store.removeObject(forKey: "keyboardVersionRejection") }
      }
    }.resume()
  }

  private func beginVoiceCandidate(entry: PressayCommandModePolicy.Entry, atTicks ticks: UInt64) {
    guard activeRequestId == nil, pendingPressAuth == nil, holdHintWorkItem == nil else {
      traceKeyPath("begin skipped entry=\(entry) reason=\(activeRequestId != nil ? "run-active" : "press-pending")")
      return
    }
    // The shared container is unwriteable when not fully accessed; the recording request cannot be sent at all: prompt to initiate locally, no preparation required.
    if hasFullAccess { dropNotice(.fullAccess) }
    guard hasFullAccess else {
      traceKeyPath("begin skipped entry=\(entry) reason=no-full-access")
      showFullAccessNotice()
      return
    }
    if Self.versionBlocked {
      traceKeyPath("begin skipped entry=\(entry) reason=version-blocked")
      showNotice(.failure, text: localized("error_update_client"), action: localized("error_update_client"), seconds: nil) { [weak self] in
        self?.openAppFromNotice("https://apps.apple.com/app/id6793432219")
      }
      return
    }
    rebindOwnerIfNeeded()
    guard !secureInput else {
      traceKeyPath("begin skipped entry=\(entry) reason=secure-input")
      return
    }
    guard let auth = PressayStore.authSnapshot() else {
      traceKeyPath("begin skipped entry=\(entry) reason=signed-out")
      showFailureNotice(localized("error_sign_in_required"), opensApp: true, upgrade: false)
      return
    }
    guard PressayStore.hasDataSendingConsent(ownerId: auth.ownerId) else {
      traceKeyPath("begin skipped entry=\(entry) reason=no-consent")
      showFailureNotice(localized("error_data_sending_consent_required"), opensApp: true, upgrade: false)
      return
    }
    // A new run replaces the latest dictation: what was undoable before it no longer is.
    dropDictationUndo()
    retryOrigin = nil
    if let app = hostAppBundleIdentifier(expiring: false), let document = currentDocumentIdentifier {
      retryOrigin = (app, document)
    }
    voicePressedAtTicks = ticks
    voiceConfirmedAtTicks = 0
    voiceStoppedAtTicks = 0
    voiceLockActive = false
    writingContext = [:]
    commandOrigin = nil
    commandRunRestored = false
    switch PressayCommandModePolicy.modeAtPress(
      entry: entry,
      secureInput: secureInput,
      readSelection: { textDocumentProxy.selectedText }
    ) {
    case .dictation, .translation:
      // Only when `T_confirm` is specified: The capsule remains constant during speech when pressed.
      voiceMode = .dictation
      frozenSelection = nil
      frozenScope = nil
    case .command(let selection):
      voiceMode = .command
      frozenSelection = selection
      writingContext = readWritingContext()
      if let app = hostAppBundleIdentifier(expiring: false), let document = currentDocumentIdentifier {
        commandOrigin = (app, document)
      }
    }
    pendingPressAuth = auth
    transitionVoicePanel(to: .arming)
    traceKeyPath("begin entry=\(entry) \(keyPathState())")
    // Hold down the cross to avoid entering any working state, pre-record maintained: The "Help Me Write" key enters the rewrite range selection;
    // Capsule enters the translation target selection; if the account does not have a commonly used translation target, a prompt is displayed to add it first.
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.holdHintWorkItem = nil
      guard self.pendingPressAuth != nil, self.activeRequestId == nil else { return }
      if self.voiceMode == .command || !self.translationLanguages().isEmpty {
        self.transitionVoicePanel(to: .choosing)
      } else {
        self.transitionVoicePanel(to: .hinting)
      }
    }
    holdHintWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.holdHintSeconds, execute: work)
  }

  func surfaceVoicePressOut(_ timestampMs: Double, cancelled: Bool) {
    traceKeyPath("voice out t=\(timestampMs) cancelled=\(cancelled) \(keyPathState())")
    releaseVoiceCandidate(entry: .microphone, timestampMs: timestampMs, cancelled: cancelled)
  }

  /** Shared lifting for two entrances; unconfirmed candidates only recognize the lifting of the entrance they started with. The lifting of the other key does not replace it or cancel it. */
  private func releaseVoiceCandidate(entry: PressayCommandModePolicy.Entry, timestampMs: Double, cancelled: Bool) {
    if pendingPressAuth != nil, (voiceMode == .command) != (entry == .commandKey) {
      traceKeyPath("release ignored entry=\(entry) reason=other-entry \(keyPathState())")
      return
    }
    let tapPending = holdHintWorkItem != nil && pendingPressAuth != nil
    traceKeyPath("release entry=\(entry) cancelled=\(cancelled) tapPending=\(tapPending) \(keyPathState())")
    holdHintWorkItem?.cancel()
    holdHintWorkItem = nil
    if tapPending, !cancelled {
      // Tap = Release before the prompt threshold: Confirmation on the spot for the candidate, `T_confirm` takes the release moment;
      // Continue recording, you can leave the keyboard, then press again to stop. The gestures for oral narration and command mode are exactly the same, with the only difference being the results.
      guard confirmPendingPress(atTicks: Self.machTicks(fromUptimeMs: timestampMs)) else {
        discardVoiceCandidate()
        return
      }
      voiceLockActive = true
      publishModel()
      return
    }
    if pendingPressAuth != nil, voicePanelState == .hinting || voicePanelState == .choosing || (tapPending && cancelled) {
      // Release after holding through the prompt threshold (including releasing outside the language block or being canceled by the system), or cancellation before confirmation:
      // Silent termination of pre-recorded status to standby mode—candidate not confirmed, no networking, no billing, no history recording.
      discardVoiceCandidate()
      return
    }
    // The rest of the items remain in the raised state (once clicked to stop, they become inactive; those not yet raised do not affect the running state). The “Not Ready” message (needsApp) must remain visible.
    if activeRequestId == nil, voicePanelState == .arming { transitionVoicePanel(to: .idle) }
  }

  /** Unconfirmed candidate silences are invalidated: write "cancel" to hand in the app to discard the pre-recorded content, and the keyboard is ready for standby. */
  private func discardVoiceCandidate() {
    guard let requestId = activeRequestId else {
      // An unconfirmed press never started a capture: there is nothing to cancel in the host app.
      if pendingPressAuth != nil { resetVoiceControls(feedback: .idle) }
      return
    }
    resultTimer?.invalidate()
    resultTimer = nil
    if captureLifecycle.cancel(requestId) {
      postRequest(action: "cancel", requestId: requestId)
    }
    resetVoiceControls(feedback: .idle)
  }

  /**
   * Translation target selection to release in a certain language: The target must still be within the commonly used translation targets of the account.
   * Candidate local confirmation runs—follows the same path as tap confirmation. `T_confirm` takes the moment when the button is released, and then the capsule is tapped again before stopping.
   * If the verification fails or no confirmation is made, the process will be aborted. Remember to choose the host app from the last account selection, and do not write down account preferences on the keyboard.
   */
  func surfaceVoiceTranslate(_ timestampMs: Double, language: String) {
    guard voicePanelState == .choosing, pendingPressAuth != nil, activeRequestId == nil else { return }
    // Confirm pre-convergence point: The owner has been changed, resulting in a complete clearance (the candidate is invalidated accordingly). Do not use the list of old accounts to confirm the new account's operation.
    guard rebindOwnerIfNeeded() else { return }
    guard PressayTranslationPolicy.accepts(language: language, in: translationLanguages()) else {
      discardVoiceCandidate()
      return
    }
    voiceMode = .translation(language)
    guard confirmPendingPress(atTicks: Self.machTicks(fromUptimeMs: timestampMs)) else {
      discardVoiceCandidate()
      return
    }
    voiceLockActive = true
    publishModel()
  }

  /**
   * "Help me write" key pressed: The only entry to the command mode. The semantics are exactly the same as those of the capsule.
   * The "run" phase does nothing during operation—it simply stops and returns to the capsule state.
   */
  func surfaceCommandPressIn(_ timestampMs: Double) {
    if retryState == "ready" { abortActiveRun() }
    traceKeyPath("command in t=\(timestampMs) \(keyPathState())")
    guard activeRequestId == nil else { return }
    beginVoiceCandidate(entry: .commandKey, atTicks: Self.machTicks(fromUptimeMs: timestampMs))
  }

  func surfaceCommandPressOut(_ timestampMs: Double, cancelled: Bool) {
    traceKeyPath("command out t=\(timestampMs) cancelled=\(cancelled) \(keyPathState())")
    // Only candidates started by oneself are accepted: When "run" is confirmed or the candidate belongs to the capsule, this lift has no meaning.
    guard activeRequestId == nil || (voiceMode == .command && voiceConfirmedAtTicks == 0) else {
      traceKeyPath("command out ignored reason=\(activeRequestId != nil && voiceConfirmedAtTicks != 0 ? "confirmed" : "not-command")")
      return
    }
    releaseVoiceCandidate(entry: .commandKey, timestampMs: timestampMs, cancelled: cancelled)
  }

  /**
   * Rewrite range selection released on a range: that range of the document replaces the selection read at `T_press`
   * as the frozen material, and the candidate is confirmed as the command run (`T_confirm` = release); the commit
   * hands the range to the host app. A blank range has nothing to rewrite: say so and discard the candidate.
   */
  func surfaceCommandRange(_ timestampMs: Double, scope: String) {
    traceKeyPath("command range t=\(timestampMs) scope=\(scope) \(keyPathState())")
    guard voicePanelState == .choosing, voiceMode == .command, pendingPressAuth != nil, activeRequestId == nil else { return }
    guard rebindOwnerIfNeeded() else { return }
    guard let rewriteScope = PressayRewriteScope(rawValue: scope), !secureInput else {
      discardVoiceCandidate()
      showFailureNotice(localized("rewrite_range_empty"), opensApp: false, upgrade: false)
      return
    }
    let ticks = Self.machTicks(fromUptimeMs: timestampMs)
    // Start the capture at release (the user may speak right away) while the range is read; commit once it is frozen.
    guard startPendingPress(), let requestId = activeRequestId else {
      discardVoiceCandidate()
      return
    }
    rewriteReadRequestId = requestId
    rewriteReadStopTicks = nil
    // The capture runs from now on: unless the host app must be woken first, the capsule looks like listening.
    rewriteListeningRequestId = hostWakeOnCommit ? nil : requestId
    transitionVoicePanel(to: .connecting)
    let anchor = rewriteWindow()
    walkRewriteContext(rewriteScope) { [weak self] context in
      guard let self, self.activeRequestId == requestId, self.voiceConfirmedAtTicks == 0, !self.stopRequested else { return }
      let stopTicks = self.rewriteReadStopTicks
      self.rewriteReadRequestId = nil
      self.rewriteReadStopTicks = nil
      guard let context, self.rewriteWindow() == anchor,
            !self.textDocumentProxy.hasText || !context.before.isEmpty || !context.selected.isEmpty || !context.after.isEmpty else {
        self.discardVoiceCandidate()
        self.showFailureNotice(self.localized("rewrite_range_unreadable"), opensApp: false, upgrade: false)
        return
      }
      guard let range = PressayRewriteRangePolicy.range(
        scope: rewriteScope, before: context.before, selected: context.selected, after: context.after) else {
        self.discardVoiceCandidate()
        self.showFailureNotice(self.localized("rewrite_range_empty"), opensApp: false, upgrade: false)
        return
      }
      guard range.text.utf16.count <= Self.rewriteWalkLimit else {
        self.discardVoiceCandidate()
        self.showFailureNotice(self.localized("rewrite_range_unreadable"), opensApp: false, upgrade: false)
        return
      }
      self.rewriteAnchor = (anchor, self.hostSelectionChangeCount, self.hostSessionGeneration)
      self.frozenSelection = range.text
      self.frozenScope = rewriteScope
      self.commitRecording(atTicks: ticks)
      guard self.voiceConfirmedAtTicks != 0 else {
        self.discardVoiceCandidate()
        return
      }
      self.voiceLockActive = true
      self.publishModel()
      if let stopTicks {
        self.voiceLockActive = false
        self.finishRecording(atTicks: stopTicks)
      }
    }
  }

  /** The proxy's window around the cursor: the one place the rewrite range reader and write-back read host text. */
  private func rewriteWindow() -> RewriteContext {
    RewriteContext(
      before: textDocumentProxy.documentContextBeforeInput ?? "",
      selected: textDocumentProxy.selectedText ?? "",
      after: textDocumentProxy.documentContextAfterInput ?? "")
  }

  private struct RewriteContext: Equatable {
    let before: String
    let selected: String
    let after: String
  }

  /**
   * The text around the cursor for a rewrite range. The iOS proxy only shares a window around the cursor (on device:
   * back to the start of the previous sentence, on to the end of the current one), so one read cannot reach a line
   * break or the document ends. The cursor is walked window by window: back until a line break (`paragraph`) or the
   * document start (`all`), then forward the same way, and finally back to where it was. Every step waits until the
   * proxy shows the move. With a selection the shared window is used as is (moving the cursor would drop the
   * selection, and a keyboard cannot restore it). `nil` when a step is not confirmed, the text exceeds
   * [rewriteWalkLimit], or the cursor cannot be put back.
   */
  private func walkRewriteContext(_ scope: PressayRewriteScope, completion: @escaping (RewriteContext?) -> Void) {
    let origin = rewriteWindow()
    let host = hostSessionGeneration
    let document = currentDocumentIdentifier
    let originBefore = origin.before
    let originAfter = origin.after
    let selected = origin.selected
    guard selected.isEmpty else {
      completion(RewriteContext(before: originBefore, selected: selected, after: originAfter))
      return
    }
    rewriteWalkGeneration &+= 1
    let generation = rewriteWalkGeneration
    let stopsAtBreak = scope == .paragraph
    func reachedBreak(_ window: String) -> Bool {
      stopsAtBreak && window.utf16.contains(where: PressayRewriteRangePolicy.isLineBreak)
    }
    // Backward, a paragraph starts at the line break before the last text gathered so far: on a blank line the walk
    // goes on over the blank lines up to the start of the last line with text (`PressayRewriteRangePolicy`).
    func reachedParagraphStart(_ gathered: String) -> Bool {
      stopsAtBreak && PressayRewriteRangePolicy.reachedParagraphStart(before: gathered, after: originAfter)
    }
    let originBeforeEdge = String(originBefore.suffix(16))
    let originAfterEdge = String(originAfter.prefix(16))
    func atOrigin() -> Bool {
      self.rewriteWindow() == origin
    }
    func originTrace() -> String {
      let before = self.rewriteWindow().before
      let after = self.rewriteWindow().after
      return "origin=\(originBefore.count)/\(originAfter.count) now=\(before.count)/\(after.count) "
        + "beforeEdge=\(before.hasSuffix(originBeforeEdge)) afterEdge=\(after.hasPrefix(originAfterEdge)) gathered=\(before.count)"
    }
    var before = ""
    var after = ""
    var moved = 0
    // Line breaks stepped over since the last text, and how many of those steps showed in no window. A step at the
    // document end moves nothing but looks the same as a step between two line breaks (the host reports a change
    // for both), so unseen steps are checked by counting the way back to the last text.
    var hiddenBreaks = 0
    var unseenBreaks = 0
    var unseenCheckAt = 1
    var passedText = false
    func checkUnseenBreaks() {
      let beforeUnits = Array(before.utf16)
      let lead = passedText ? 0 : beforeUnits.count - (beforeUnits.lastIndex(where: { !PressayRewriteRangePolicy.isLineBreak($0) }).map { $0 + 1 } ?? 0)
      let expected = lead + hiddenBreaks
      self.countLineBreaksBack(limit: expected) { counted in
        guard let counted else {
          self.traceKeyPath("rewrite walk: line breaks not counted back")
          completion(nil)
          return
        }
        let phantom = min(expected - counted, hiddenBreaks)
        self.traceKeyPath("rewrite walk: counted back \(counted) of \(expected) line breaks")
        if phantom > 0 {
          // The document ends `phantom` steps earlier than stepped: the cursor is now `counted` back from there.
          after = String(decoding: Array(after.utf16).dropLast(phantom), as: UTF16.self)
          moved -= phantom + counted
          finish(RewriteContext(before: before, selected: "", after: after))
          return
        }
        // Every step was real: go back to where the walk was and look further before the next check.
        unseenCheckAt *= 2
        guard unseenCheckAt <= Self.rewriteHiddenBreakLimit else {
          self.traceKeyPath("rewrite walk: too many line breaks in a row")
          moved -= counted
          finish(nil)
          return
        }
        self.moveCursorInSteps(by: counted, until: { true }) { returned in
          guard returned else {
            self.traceKeyPath("rewrite walk: not returned after counting line breaks")
            completion(nil)
            return
          }
          unseenBreaks = 0
          forward()
        }
      }
    }
    // Put the cursor back by `moved` units, then report.
    func finish(_ result: RewriteContext?) {
      guard moved != 0 else {
        completion(result)
        return
      }
      let back = -moved
      moved = 0
      moveCursorInSteps(by: back, until: atOrigin) { [weak self] restored in
        if !restored { self?.traceKeyPath("rewrite walk: cursor not restored \(originTrace())") }
        completion(restored ? result : nil)
      }
    }
    // Never repeat an unconfirmed relative jump. An unchanged window can also mean repeated text.
    func returnToOrigin(_ back: Int, then: @escaping (Bool) -> Void) {
      let startBefore = self.rewriteWindow().before
      let startAfter = self.rewriteWindow().after
      self.moveCursor(by: back, until: atOrigin) { arrived in
        if arrived {
          then(true)
          return
        }
        let unmoved = self.rewriteWindow().before == startBefore && self.rewriteWindow().after == startAfter
        self.traceKeyPath("rewrite walk: one move \(back) to the origin not confirmed unmoved=\(unmoved) \(originTrace())")
        if unmoved || generation != self.rewriteWalkGeneration || host != self.hostSessionGeneration ||
          document != self.currentDocumentIdentifier || !self.keyboardVisible || self.secureInput {
          then(false)
          return
        }
        guard !stopsAtBreak else {
          then(false)
          return
        }
        self.rewindToDocumentStart { rewound in
          guard rewound else {
            then(false)
            return
          }
          self.moveCursorInSteps(by: back, until: atOrigin, then: then)
        }
      }
    }
    func forward() {
      let window = self.rewriteWindow().after
      if window.isEmpty, !stopsAtBreak {
        // An empty window is either the document end or a line break right after the cursor (the proxy shares
        // nothing past it): step over one unit and look.
        self.stepOverHiddenBreak { result in
          switch result {
          case .end:
            finish(RewriteContext(before: before, selected: "", after: after))
          case .lineBreak(let unit, let unseen):
            moved += 1
            after += unit
            hiddenBreaks += 1
            if unseen { unseenBreaks += 1 }
            guard before.utf16.count + after.utf16.count <= Self.rewriteWalkLimit else {
              self.traceKeyPath("rewrite walk: over limit")
              finish(nil)
              return
            }
            if unseenBreaks >= unseenCheckAt { checkUnseenBreaks() } else { forward() }
          case .unexpected(let didMove):
            if didMove { moved += 1 }
            self.traceKeyPath("rewrite walk: empty window not at a line break")
            if generation == self.rewriteWalkGeneration, host == self.hostSessionGeneration,
               document == self.currentDocumentIdentifier, self.keyboardVisible, !self.secureInput,
               self.rewriteWindow().selected.isEmpty { finish(nil) } else { completion(nil) }
          }
        }
        return
      }
      if window.isEmpty || reachedBreak(window) {
        after += window
        finish(RewriteContext(before: before, selected: "", after: after))
        return
      }
      after += window
      // Text after the cursor: no step before it was at the document end.
      hiddenBreaks = 0
      unseenBreaks = 0
      passedText = true
      guard before.utf16.count + after.utf16.count <= Self.rewriteWalkLimit else {
        traceKeyPath("rewrite walk: over limit")
        finish(nil)
        return
      }
      let step = window.utf16.count
      moveCursor(by: step, until: {
        let now = self.rewriteWindow().before
        let count = min(16, window.count, now.count)
        return self.rewriteWindow().after != window && count > 0 && now.hasSuffix(String(window.suffix(count)))
      }) { confirmed in
        guard confirmed else {
          self.traceKeyPath("rewrite walk: forward step \(step) not confirmed window=\(Self.walkTrace(window)) "
            + "now=\(Self.walkTrace(self.rewriteWindow().before))|\(Self.walkTrace(self.rewriteWindow().after))")
          completion(nil)
          return
        }
        moved += step
        forward()
      }
    }
    func backward() {
      let window = self.rewriteWindow().before
      if window.isEmpty || reachedParagraphStart(window + before) {
        before = window + before
        if stopsAtBreak, originAfter.utf16.prefix(while: { !PressayRewriteRangePolicy.isLineBreak($0) })
          .contains(where: { !PressayRewriteRangePolicy.isWhitespace($0) }) {
          // Do not charge a preceding line in the same proxy window against the walk limit.
          before = String(decoding: before.utf16.reversed().prefix(while: {
            !PressayRewriteRangePolicy.isLineBreak($0)
          }).reversed(), as: UTF16.self)
        }
        // Back at the start of the range: return to the origin, then read forward from there.
        let back = -moved
        moved = 0
        guard back != 0 else {
          forward()
          return
        }
        returnToOrigin(back) { restored in
          guard restored else {
            self.traceKeyPath("rewrite walk: cursor not restored after backward moved=\(back) \(originTrace())")
            completion(nil)
            return
          }
          forward()
        }
        return
      }
      before = window + before
      guard before.utf16.count <= Self.rewriteWalkLimit else {
        traceKeyPath("rewrite walk: over limit")
        finish(nil)
        return
      }
      let step = window.utf16.count
      self.traceKeyPath("rewrite walk: backward step \(-step) window=\(Self.walkTrace(window))")
      moveCursor(by: -step, overBreaks: window, until: { self.arrivedBehind(window, window: window) }) { confirmed in
        guard confirmed else {
          self.traceKeyPath("rewrite walk: backward step \(-step) not confirmed window=\(Self.walkTrace(window)) "
            + "now=\(Self.walkTrace(self.rewriteWindow().before))|\(Self.walkTrace(self.rewriteWindow().after))")
          completion(nil)
          return
        }
        moved -= step
        backward()
      }
    }
    backward()
  }

  private enum HiddenBreakStep {
    /** Nothing moved: the cursor is at the document end. */
    case end
    /** The cursor stepped over this line break; `unseen` when only the host's change notice showed the step. */
    case lineBreak(String, unseen: Bool)
    /** The proxy changed but not as a line break would; `didMove` when the cursor may have advanced one unit. */
    case unexpected(didMove: Bool)
  }

  /**
   * On device the proxy shares nothing after the cursor when a line break follows it, the same as at the document
   * end. Call it with nothing after the cursor. Move one unit forward: if the text before the cursor now ends with a
   * line break, that was it; if nothing moves within [rewriteBreakProbeAttempts] polls, this is the end.
   */
  private func stepOverHiddenBreak(then: @escaping (HiddenBreakStep) -> Void) {
    let start = rewriteWindow().before
    let generation = rewriteWalkGeneration
    let host = hostSessionGeneration
    let document = currentDocumentIdentifier
    // Between two line breaks the step shows in no window: the break before the cursor stands for the one passed.
    let hidden = start.utf16.last.flatMap {
      PressayRewriteRangePolicy.isLineBreak($0) ? String(decoding: [$0], as: UTF16.self) : nil
    }
    moveCursor(
      by: 1, attempts: Self.rewriteBreakProbeAttempts, overBreaks: hidden,
      // Past the last break of a run only the text after the cursor shows up: the window before it stays a break.
      until: { self.rewriteWindow().before != start || !self.rewriteWindow().after.isEmpty }
    ) { moved in
      guard moved else {
        guard self.keyboardVisible, !self.secureInput, self.hostSessionGeneration == host,
              self.currentDocumentIdentifier == document, self.rewriteWalkGeneration == generation,
              self.rewriteWindow().selected.isEmpty else {
          then(.unexpected(didMove: false))
          return
        }
        let now = self.rewriteWindow()
        then(now.before == start && now.after.isEmpty ? .end : .unexpected(didMove: true))
        return
      }
      let now = self.rewriteWindow().before
      guard let last = now.utf16.last, PressayRewriteRangePolicy.isLineBreak(last) else {
        then(.unexpected(didMove: true))
        return
      }
      then(.lineBreak(String(decoding: [last], as: UTF16.self), unseen: now == start && self.rewriteWindow().after.isEmpty))
    }
  }

  /** Walk the cursor back window by window to the document start; false when a step is not confirmed. */
  private func rewindToDocumentStart(then: @escaping (Bool) -> Void) {
    var steps = 0
    func step() {
      let window = rewriteWindow().before
      guard !window.isEmpty else {
        then(true)
        return
      }
      guard steps < Self.rewriteRewindLimit else {
        then(false)
        return
      }
      steps += 1
      moveCursor(by: -window.utf16.count, overBreaks: window, until: { self.arrivedBehind(window, window: window) }) { moved in
        if moved { step() } else { then(false) }
      }
    }
    step()
  }

  /**
   * Step back over the line breaks before the cursor, one at a time, up to the last text (or the document start) and
   * report how many there were; `nil` when a step is not confirmed or there are more than `limit`. Every step back
   * is a real move, unlike a step forward at the document end.
   */
  private func countLineBreaksBack(limit: Int, then: @escaping (Int?) -> Void) {
    var counted = 0
    func step() {
      let window = rewriteWindow().before
      guard let last = window.utf16.last, PressayRewriteRangePolicy.isLineBreak(last) else {
        then(counted)
        return
      }
      guard counted < limit else {
        then(nil)
        return
      }
      let passed = String(decoding: [last], as: UTF16.self)
      moveCursor(by: -1, overBreaks: passed, until: { self.arrivedBehind(passed, window: window) }) { moved in
        guard moved else {
          then(nil)
          return
        }
        counted += 1
        step()
      }
    }
    step()
  }

  private static let rewriteBreakProbeAttempts = 15
  private static let rewriteRewindLimit = 200
  /** Unseen line breaks in a row the forward walk steps over before it gives up. */
  private static let rewriteHiddenBreakLimit = 32

  /** Text and selection changes the host has reported; see `moveCursor`. */
  private var hostChangeCount = 0
  private var hostSelectionChangeCount = 0
  /** Bumped when a walk starts: the moves of an earlier walk stop. */
  private var rewriteWalkGeneration = 0

  /** The proxy state for the walk trace: window lengths (`nil` when the proxy has none), `hasText`, notice counts. */
  private func proxyTrace() -> String {
    let before = textDocumentProxy.documentContextBeforeInput
    let after = textDocumentProxy.documentContextAfterInput
    return "before=\(before?.utf16.count ?? -1) after=\(after?.utf16.count ?? -1) "
      + "hasText=\(textDocumentProxy.hasText) notices=\(hostChangeCount)/\(hostSelectionChangeCount)"
  }

  /** Issue each relative move once. Delayed updates and repeated text can look like a dropped move. */
  private func moveCursor(
    by offset: Int,
    attempts: Int = rewriteCursorPollAttempts,
    overBreaks passed: String? = nil,
    until arrived: @escaping () -> Bool,
    then: @escaping (Bool) -> Void
  ) {
    let proxy = textDocumentProxy
    let initial = rewriteWindow()
    let startBefore = initial.before
    let startChanges = hostChangeCount
    let walk = rewriteWalkGeneration
    traceKeyPath("rewrite walk: issue \(offset) \(proxyTrace())")
    let host = hostSessionGeneration
    let document = currentDocumentIdentifier
    proxy.adjustTextPosition(byCharacterOffset: offset)
    func settled() {
      let window = self.rewriteWindow()
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.rewriteMoveSettleSeconds) { [weak self] in
        guard let self, self.keyboardVisible, !self.secureInput, walk == self.rewriteWalkGeneration,
              host == self.hostSessionGeneration, document == self.currentDocumentIdentifier,
              self.rewriteWindow() == window else {
          then(false)
          return
        }
        then(true)
      }
    }
    func poll(_ attempt: Int) {
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.rewriteCursorPollSeconds) { [weak self] in
        // A newer walk owns the cursor now.
        guard let self, self.keyboardVisible, !self.secureInput, walk == self.rewriteWalkGeneration,
              host == self.hostSessionGeneration, document == self.currentDocumentIdentifier else {
          then(false)
          return
        }
        let current = self.rewriteWindow()
        guard current.selected.isEmpty else {
          then(false)
          return
        }
        if current != initial && arrived() {
          self.traceKeyPath("rewrite walk: arrived \(offset) \(self.proxyTrace())")
          settled()
          return
        }
        let notified = self.hostChangeCount != startChanges
        if PressayRewriteRangePolicy.movedUnseen(
          passed: passed ?? "", notified: notified, startBefore: startBefore, before: self.rewriteWindow().before)
        {
          self.traceKeyPath("rewrite walk: move \(offset) between line breaks, seen by host notice only \(self.proxyTrace())")
          settled()
          return
        }
        if attempt + 1 < attempts {
          poll(attempt + 1)
        } else {
          then(false)
        }
      }
    }
    poll(0)
  }

  /**
   * Move the cursor by `total` in steps no longer than the window the proxy shows in that direction (on device a
   * move past it is not applied), confirming each step before the next; `arrived` confirms the last one.
   */
  private func moveCursorInSteps(by total: Int, until arrived: @escaping () -> Bool, then: @escaping (Bool) -> Void) {
    var remaining = total
    func step() {
      let forward = remaining > 0
      let window = forward ? self.rewriteWindow().after : self.rewriteWindow().before
      let units = Array(window.utf16)
      let size = min(abs(remaining), units.count)
      if size == 0, forward {
        // A line break right after the cursor hides the rest of the document: step over it.
        stepOverHiddenBreak { result in
          guard case .lineBreak = result else {
            self.traceKeyPath("rewrite walk: no text to move over, remaining=\(remaining)")
            then(false)
            return
          }
          remaining -= 1
          if remaining == 0 { then(arrived()) } else { step() }
        }
        return
      }
      guard size > 0 else {
        traceKeyPath("rewrite walk: no text to move over, remaining=\(remaining)")
        then(false)
        return
      }
      // The part of the window this step passes over, cut on whole UTF-16 units of the window.
      let passed = forward
        ? String(decoding: units[..<size], as: UTF16.self)
        : String(decoding: units[(units.count - size)...], as: UTF16.self)
      remaining -= forward ? size : -size
      let last = remaining == 0
      let oldAfter = rewriteWindow().after
      let shifted: () -> Bool = {
        if forward {
          let now = self.rewriteWindow().before
          let count = min(16, passed.count, now.count)
          return count > 0 && now.hasSuffix(String(passed.suffix(count)))
            && self.rewriteWindow().after != window
        }
        let now = self.rewriteWindow()
        return PressayRewriteRangePolicy.arrivedBehind(
          passed: passed, window: window, before: now.before, after: now.after, previousAfter: oldAfter)
      }
      moveCursor(
        by: forward ? size : -size, overBreaks: forward || last ? nil : passed, until: last ? arrived : shifted
      ) { moved in
        guard moved else {
          self.traceKeyPath("rewrite walk: step \(forward ? size : -size) not confirmed, remaining=\(remaining) "
            + "passed=\(Self.walkTrace(passed)) "
            + "now=\(Self.walkTrace(self.rewriteWindow().before))|\(Self.walkTrace(self.rewriteWindow().after))")
          then(false)
          return
        }
        if last { then(true) } else { step() }
      }
    }
    guard total != 0 else {
      then(arrived())
      return
    }
    step()
  }

  /** Whether the proxy shows a backward move over `passed`, the end of the before-window `window`. */
  private func arrivedBehind(_ passed: String, window: String) -> Bool {
    PressayRewriteRangePolicy.arrivedBehind(
      passed: passed, window: window, before: rewriteWindow().before, after: rewriteWindow().after)
  }

  /** Never include editor content in traces. */
  private static func walkTrace(_ text: String) -> String { String(text.utf16.count) }

  private static let rewriteMoveSettleSeconds: TimeInterval = 0.03

  /** Upper bound of a walked rewrite range in UTF-16 units, the same as the edit preview. */
  private static let rewriteWalkLimit = PressayRewriteRangePolicy.previewLimit

  func surfaceAbortRun() {
    abortActiveRun()
  }

  func surfaceNoticeAction(_ identifier: Int) {
    commitNotice()
    guard let notice, notice.id == identifier else { return }
    notice.perform()
  }

  // Only explicit surface interactions can request feedback. Voice lifecycle events stay silent.
  func surfaceHaptic() {
    guard KeyboardHaptics.canPlay(visible: keyboardVisible, fullAccess: hasFullAccess, device: device()) else { return }
    UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.45)
  }

  /// RN reports the position of the Earth key in the root view; a width of 0 means the control is removed. Clicking to cut down an input method or long-pressing to display the system list is handled by the system.
  func surfaceSetGlobeFrame(_ frame: CGRect) {
    guard frame.width > 0, frame.height > 0 else {
      globeControl?.removeFromSuperview()
      globeControl = nil
      return
    }
    let control = globeControl ?? {
      let control = UIControl()
      control.accessibilityTraits = .button
      control.accessibilityLabel = localized("next_keyboard")
      control.addTarget(self, action: #selector(globeTouchDown), for: .touchDown)
      control.addTarget(self, action: #selector(handleInputModeList(from:with:)), for: .allTouchEvents)
      view.addSubview(control)
      globeControl = control
      return control
    }()
    control.frame = frame
    view.bringSubviewToFront(control)
  }

  /// Submit the group buffer before triggering the Earth key: The buffer is on the RN side and handed over to the surface submission.
  @objc private func globeTouchDown() {
    PressayKeyboardBridge.emitGlobePressed()
  }

  func surfaceLog(_ message: String) {
    // Surface button path diagnosis and native button paths have the same markers, only visible in DEBUG output; Release leaves no trace of each button press.
    if message.hasPrefix("keypath ") {
      traceRoundtrip(message)
      return
    }
    #if DEBUG
      os_log("PressayKeyboardSurface %{public}@", message)
    #else
      os_log("PressayKeyboardSurface %@", message)
    #endif
  }

  // MARK: - Top bar voice status

  private var recordingActive: Bool { activeRequestId != nil }

  /**
   * Explicit termination: No host writing, no clipboard entry, no receipt for the termination itself;
   * After the host app consumption is canceled, the audio capture and channel are closed, and the security input is connected to the same local interface.
   * The finalized spoken text is permanently removed from the history, and the number of words is calculated locally according to the measurement rules.
   * The words spoken by run are also part of the main text, recorded according to the translation entry history; the transcription of instructions is not part of the main text and is not retained.
   */
  @objc private func abortActiveRun() {
    guard let requestId = activeRequestId else { return }
    resultTimer?.invalidate()
    resultTimer = nil
    if captureLifecycle.cancel(requestId) {
      postRequest(action: "cancel", requestId: requestId)
    }
    let formed = voiceMode == .command
      ? ""
      : (liveText + partialText).trimmingCharacters(in: .whitespacesAndNewlines)
    if !formed.isEmpty {
      var timebase = mach_timebase_info_data_t()
      mach_timebase_info(&timebase)
      let elapsed = voicePressedAtTicks == 0 ? 0 : mach_absolute_time() &- voicePressedAtTicks
      let durationMs = elapsed / 1_000_000 * UInt64(timebase.numer) / UInt64(max(timebase.denom, 1))
      runMetadata[requestId] = [
        "durationMs": NSNumber(value: durationMs),
        "detectedLanguage": NSNull(),
        "wordCount": NSNumber(value: PressayWordCount.count(formed)),
      ]
      appendHistoryLine(runId: requestId, status: "closed", text: formed, mode: spokenHistoryMode)
    }
    runMetadata[requestId] = nil
    frozenSelection = nil
    frozenScope = nil
    voiceMode = .dictation
    liveText = ""
    partialText = ""
    lastLivePayload = ""
    resetVoiceControls(feedback: .idle)
  }

  // MARK: - Text output: Only writes the host's own input context

  // MARK: - Pinyin Candidate Column

  // MARK: - Voice Panel

  // MARK: - Letter Panel (EN / Pinyin)

  // Chinese/English Switch key retired: The switch function of the keyboard is now handled by the top switch bar.
  // The bottom row no longer contains a second Pressay internal switch with a different scope.

  // MARK: - Voice interface

  // MARK: - Symbol Panel

  // MARK: - Keycaps

  // MARK: - Single click to speak

  private func transitionVoicePanel(to state: VoicePanelState, resetAfter delay: TimeInterval? = nil) {
    // Failed to move the first read prompt to the top bar position; the capsule is also on standby (voice keyboard, same as Typeless).
    if case .failure(let message, let opensApp, let upgrade) = state {
      showFailureNotice(message, opensApp: opensApp, upgrade: upgrade)
      transitionVoicePanel(to: .idle)
      return
    }
    voiceFeedbackWorkItem?.cancel()
    voiceFeedbackWorkItem = nil
    voicePanelState = state
    publishModel()

    guard let delay else { return }
    let expected = state
    let work = DispatchWorkItem { [weak self] in
      guard let self,
            self.activeRequestId == nil,
            self.voicePanelState == expected else { return }
      self.voiceFeedbackWorkItem = nil
      self.voicePanelState = .idle
      self.publishModel()
    }
    voiceFeedbackWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  /** Unique Voice Mode Standby Title: Only write "Click to Speak", same as Typeless. */
  private var idleCapsuleKey: String { "capsule_idle" }

  /// Aligning Typeless readiness tips: Solid microphone indicates direct speaking, hollow indicates this time to restore the App.
  /// The shared lease is read-only once per second, and the capsule is redrawn only when the ready state is truly changed.
  private func startServiceReadinessMonitoring() {
    serviceReadinessTimer?.invalidate()
    lastRenderedServiceReady = nil
    lastRenderedCoach = nil
    refreshServiceReadiness(force: true)
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      self?.refreshServiceReadiness()
    }
    serviceReadinessTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  private func refreshServiceReadiness(force: Bool = false) {
    defaults.synchronize()
    refreshOnboardingCoach(force: force)
    let ready = serviceActive
    guard force || ready != lastRenderedServiceReady else { return }
    lastRenderedServiceReady = ready
    if ready, voicePanelState == .needsApp {
      transitionVoicePanel(to: .idle)
      return
    }
    if voicePanelState == .idle || voicePanelState == .arming {
      publishModel()
    }
  }

  /** Long-press threshold: a press held this long opens the translation target or rewrite range picker. */
  private static let holdHintSeconds: TimeInterval = 0.4

  private func startRecording(auth: PressayStore.AuthSnapshot) {
    guard activeRequestId == nil, !secureInput, PressayStore.authSnapshot() == auth,
          PressayStore.hasDataSendingConsent(ownerId: auth.ownerId) else {
      frozenSelection = nil
      frozenScope = nil
      writingContext = [:]
      commandOrigin = nil
      transitionVoicePanel(to: .idle)
      return
    }
    // When the host app is not on the foreground, no rejection will occur: The request will still be sent to the inbox, and the user will be redirected to open the host app.
    // Once it reaches the foreground, it immediately consumes the request and starts recording (iOS only allows recording to be initiated in the foreground; this is a practical mechanism).
    let needsForeground = !serviceActive
    // The click moment and the criterion should be recorded together: The awakening either occurs immediately or is triggered by startPolling after a 2.5-second interval.
    // Reiterate that the two must be clearly distinguishable on the log.
    traceRoundtrip("tap: needsForeground=\(needsForeground) active=\(defaults.bool(forKey: "keyboard_service_active")) pip=\(defaults.bool(forKey: "standby_pip_active")) beat=\(String(format: "%.1f", Date().timeIntervalSince1970 - defaults.double(forKey: "keyboard_service_heartbeat_at")))s")
    if voicePressedAtTicks == 0 { voicePressedAtTicks = mach_absolute_time() }
    liveText = ""
    partialText = ""
    lastLivePayload = ""
    let requestId = UUID().uuidString
    guard captureLifecycle.prepare(requestId) else { return }
    dropNotice(.failure)
    dropNotice(.truncated)
    dropNotice(.quota)
    activeRequestId = requestId
    historyRunAuth = (requestId, auth)
    stopRequested = false
    hostWakeAttempted = false
    hostWakeOnCommit = false
    hostWakeReassertCount = 0
    publishModel()
    postRequest(action: "start", requestId: requestId)
    startPolling(requestId)
    if needsForeground {
      // Wait until confirmation is given before proceeding with jumps or other actions: The button presses and causes a jump, and the keyboard cannot be released after the system switches off.
      // Confirming that the host app is always running, the recording is active, but the keyboard stops during preparation (real device verification).
      hostWakeOnCommit = true
    } else {
      // Decision is ready, so no jump: This judgment may be incorrect (heartbeat only proves "was alive just now").
      // After receiving a notification from Darwin, the live host app will immediately push the phase to connecting.
      // So, just leaving a margin here to reiterate, instead of using the 2.5 seconds prepared for cold start—that is…
      // For the "already on the way host app", using it here is simply a form of waiting.
      stopWakeDeadline = Date().addingTimeInterval(Self.readyClaimGrace)
    }
  }

  /**
   * Wait for the host app to claim the start limit when the decision is ready and no jump occurs. Keyboard polling interval: 0.2 seconds.
   * The active host app usually completes a phase within 0.4 seconds; if it takes longer, it indicates that it is not functioning properly, and it's time to take action.
   */
  private static let readyClaimGrace: TimeInterval = 0.8

  /** `T_confirm` of a pending press: write the start (the host app opens the microphone now) and commit it at once. */
  private func confirmPendingPress(atTicks ticks: UInt64) -> Bool {
    guard startPendingPress() else { return false }
    commitRecording(atTicks: ticks)
    return voiceConfirmedAtTicks != 0
  }

  /** Write the start of a pending press; false (and the frozen identity cleared) when the run cannot be established. */
  private func startPendingPress() -> Bool {
    guard let auth = pendingPressAuth else { return false }
    pendingPressAuth = nil
    startRecording(auth: auth)
    guard activeRequestId != nil else {
      writingContext = [:]
      commandOrigin = nil
      voiceMode = .dictation
      frozenSelection = nil
      frozenScope = nil
      return false
    }
    return true
  }

  private func commitRecording(atTicks ticks: UInt64 = mach_absolute_time()) {
    guard rebindOwnerIfNeeded(), let requestId = activeRequestId, !stopRequested else { return }
    guard let (_, auth) = historyRunAuth, PressayStore.authSnapshot() == auth,
          PressayStore.hasDataSendingConsent(ownerId: auth.ownerId) else {
      discardVoiceCandidate()
      return
    }
    guard captureLifecycle.commit(requestId) else { return }
    voiceConfirmedAtTicks = ticks
    transitionVoicePanel(to: .connecting)
    postRequest(action: "commit", requestId: requestId)
    if hostWakeOnCommit {
      // Confirmed to be saved, the host app is brought to the foreground now; it starts recording directly after confirmation.
      hostWakeOnCommit = false
      hostWakeAttempted = false
      stopWakeDeadline = Date().addingTimeInterval(2.5)
      requestHostAppAttention(requestId)
    }
  }

  private func finishRecording(atTicks ticks: UInt64 = mach_absolute_time()) {
    guard let requestId = activeRequestId,
          !stopRequested,
          captureLifecycle.stop(requestId) else { return }
    voiceStoppedAtTicks = ticks
    stopRequested = true
    postRequest(action: "stop", requestId: requestId)
    armDeliveryWait(requestId, ticks: ticks)
    extendResultDeadline(40)
    stopWakeDeadline = Date().addingTimeInterval(1.2)
    hostWakeAttempted = false
    transitionVoicePanel(to: .stopping)
  }

  private func requestHostAppAttention(_ requestId: String) {
    // Existing ongoing run: The jump is only to bring the host app to the foreground for recording. The capsule displays "Opening Pressay...".
    // It cannot be reverted to the uninitialized state of "pressay first", otherwise the user will not be able to see that the request is in progress.
    transitionVoicePanel(to: activeRequestId == nil ? .needsApp : .connecting)
    guard !hostWakeAttempted else { return }
    hostWakeAttempted = true

    if activeRequestId == nil {
      markVoiceStandbyRecoveryRequested()
    }
    // Control Plane: Directly redirects to the voice button when the host app is unavailable
    // Open the host app to rebuild the standby state. Only one way to trigger the transition is allowed; no system notifications will be sent in case of failure (same as Typeless):
    // The jump is confirmed without verification, resulting in a real in-plane opening guidance, no longer pretending to be "opening".
    openMainAppForRecovery { [weak self] in
      guard let self, self.activeRequestId == requestId, !Self.hostAppClaimed(requestId) else { return }
      self.transitionVoicePanel(to: .needsApp)
    }
  }

  /** The host app has written the phase claim, or the run has reached the final state: both in-plane opening and bootstrapping have failed. */
  private static func hostAppClaimed(_ requestId: String) -> Bool {
    PressayRunStore.phase(requestId: requestId) != nil || PressayRunStore.isTerminal(requestId: requestId)
  }

  /**
   * UNREADY Jump: Search along the responder chain for `openURL:`.
   *
   * Do not use open for extended context: The keyboard extension always returns false. It just adds an extra asynchronous callback, which is unnecessary.
   * What has always been effective is the responder chain; the release of access control also prevents it from returning.
   */
  private func openMainAppForRecovery(onUnconfirmed: @escaping () -> Void) {
    var raw = "pressay://standby-recovery"
    if let host = hostAppBundleIdentifier(), !host.isEmpty,
       let encoded = host.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
      raw += "?host=\(encoded)"
    }
    openMainApp(raw, onUnconfirmed: onUnconfirmed)
  }

  /// Add entry for switching bars: Directly to the keyboard page of the host app, rather than leaving the user searching on the homepage.
  private func openMainAppKeyboards() {
    openMainApp("pressay://keyboards")
  }

  /// `onUnconfirmed` In the main thread callback: The system reports that the selector is not opened, and there is only a non-returnable option available, or there is no way to open it on the chain.
  private func openMainApp(_ raw: String, onUnconfirmed: @escaping () -> Void = {}) {
    guard let url = URL(string: raw) else { return }

    // Prioritize finding the UIApplication instance and use the modern API with a completion handler: It's the only one that can provide us with information about this situation.
    // Does jumping to the end work? `sharedApplication` is not available in extensions, but it is available in instance methods.
    // `openURL:options:completionHandler:` No extended disabling markers; the instance can be called directly.
    var responder: UIResponder? = self
    while let current = responder {
      if let application = current as? UIApplication {
        application.open(url, options: [:]) { [weak self] success in
          self?.traceRoundtrip("open \(raw) via UIApplication success=\(success) fullAccess=\(self?.hasFullAccess ?? false)")
          guard !success else { return }
          DispatchQueue.main.async { onUnconfirmed() }
        }
        return
      }
      responder = current.next
    }

    // When there is no UIApplication on the chain, the deprecated selector is returned. It cannot confirm the result and just does its best.
    // Therefore, the unconfirmed in-plane guidance is also activated; if the host app is actually opened, the claim it writes will take over the panel.
    let legacy = NSSelectorFromString("openURL:")
    responder = self
    while let current = responder {
      if current.responds(to: legacy) {
        traceRoundtrip("open \(raw) via legacy selector on \(String(describing: type(of: current)))")
        _ = current.perform(legacy, with: url)
        onUnconfirmed()
        return
      }
      responder = current.next
    }
    // Both are unavailable, almost always due to full access being disabled (a prerequisite for opening container apps since iOS 26).
    traceRoundtrip("open \(raw) found no opener; fullAccess=\(hasFullAccess)")
    onUnconfirmed()
  }

  /**
   * Host identity: iOS has no public sources, and non-public paths have been eliminated one by one (see roundtrip).
   * Investigation conclusions). Here, it always equals nil, and the returned segment is always downgraded to a slipback boot; when available sources appear, they only need to be used
   * This function has been modified, and the jump links and scheme table are already in place.
   */
  private func hostAppBundleIdentifier(expiring: Bool = true) -> String? {
    guard let host = defaults.string(forKey: "keyboard_host_bundle_id"), !host.isEmpty else {
      traceRoundtrip("host: none captured")
      return nil
    }
    // The scope is a **process**, not a session-based hierarchy. The connection was established at `+load`, and the host identity is managed through XPC.
    // Asynchronous return, which may occur earlier or later than this viewDidLoad; the order of execution will randomly decide when it happens.
    // The obtained true identity is marked as expired and discarded (True machine evidence: Notes is inconsistent). The old values across processes are inevitably...
    // The latest value belonging to the previous host, within the same process, is the current host—the process boundary is the true boundary of this fact.
    let capturedPid = defaults.integer(forKey: "keyboard_host_bundle_id_pid")
    let age = Date().timeIntervalSince1970 - hostIdentityCapturedAt
    guard capturedPid == Int(getpid()) else {
      traceRoundtrip("host: \(host) rejected, pid \(capturedPid) != \(getpid())")
      return nil
    }
    // The same process also has an upper limit: If the arbitration does not callback again when switching hosts, the old value will remain. It is better to return it.
    // Guide page, but not sending users to an app they only used a few minutes ago.
    // A command's origin passes `expiring: false`: it is compared within one run together with the document
    // identifier (which changes with the field or app), so the jump-back TTL must not void it while the user
    // simply stays in the same app longer than the TTL.
    guard !expiring || age <= Self.hostIdentityTTL else {
      traceRoundtrip("host: \(host) rejected, age \(Int(age))s")
      return nil
    }
    traceRoundtrip("host: \(host) accepted, age \(Int(age))s")
    return host
  }

  /** Validity period of the host identity within the same process; if timed out, return to the boot prompt instead of jumping to the previous host. */
  private static let hostIdentityTTL: TimeInterval = 300

  private var hostIdentityCapturedAt: TimeInterval {
    defaults.double(forKey: "keyboard_host_bundle_id_at")
  }

  /**
   * Diagnostics for round-trip connections shows issues with NSLog output from keyboard extensions not being sent to idevicesyslog (verified on actual device).
   * os_log: Accessible regardless of the system's unified logging mechanism, shares the same tag with PressayHostIdentity.m.
   * One `idevicesyslog -m PressayHostIdentity` can cover the entire chain.
   *
   * Only in DEBUG build output (development channel not connected to runtime). Parameters as follows:
   * `@autoclosure` Input: No output in Release, and the string concatenation at the call point is not evaluated.
   */
  private func traceRoundtrip(_ line: @autoclosure () -> String) {
    #if DEBUG
      os_log("PressayHostIdentity %{public}@", line())
    #endif
  }

  /// Keystroke path diagnosis (pressing, releasing, and candidate adjudication for the recording entry), with the same tag as the round-trip link: `idevicesyslog -m "PressayHostIdentity keypath"`.
  private func traceKeyPath(_ line: @autoclosure () -> String) {
    traceRoundtrip("keypath \(line())")
  }

  private func keyPathState() -> String {
    let mode: String
    switch voiceMode {
    case .dictation: mode = "dictation"
    case .command: mode = "command"
    case .translation: mode = "translation"
    }
    return "mode=\(mode) request=\(activeRequestId.map { String($0.prefix(8)) } ?? "nil") confirmedAt=\(voiceConfirmedAtTicks) "
      + "pending=\(pendingPressAuth != nil) hintPending=\(holdHintWorkItem != nil) panel=\(voicePanelState) stop=\(stopRequested) lock=\(voiceLockActive)"
  }

  private func markVoiceStandbyRecoveryRequested() {
    defaults.set(Date().timeIntervalSince1970, forKey: "voice_standby_recovery_requested_at")
    defaults.synchronize()
  }

  /**
   * The maximum recording duration and the exit process are handled by the host app; if the host app is killed, no one will execute the process, and the run will remain forever.
   * In the App Group. The keyboard restores it to the listening/arranging state every time it appears, and `startRecording`
   * The `activeRequestId == nil` guard will completely immobilize the voice key—a abandoned run
   * Enough to lock the keyboard. Therefore, the keyboard itself must also be reset with boundaries (The host app must be disconnected)
   * Stop or resume, no false listening state allowed.
   */
  /**
   * Whether the parent App to which it belongs has disappeared.
   *
   * The host app will definitely be running after the claim run (the engine holds the background runtime during the recording period), and the timer is controlled every second.
   * Write one heartbeat; if the heartbeat stops updating, there is only one explanation—the process has been killed or crashed. It will not be killed without updating.
   * The opportunity to change any state into a final state will leave a run in the App Group that always stays in the "Listening" state.
   * The keyboard cannot wait for results, and when it is rebuilt, it will revert back to listening mode (ios: The host app must be stopped or...
   * Recovery: No false listening state allowed.
   *
   * Only recognize "old heartbeat", not "heartbeat cleared": Clearing is an unavailable fact actively announced by the host app.
   * (For example, system interruptions) At that time, it is still alive and will push the run to the final state or recover on its own. It should not be judged as dead by the keyboard.
   *
   * Survival evidence heartbeat and the newer one among the last phase writes of this run: cold start
   * The new process will only start recognizing tasks and sending heartbeat signals after the pending session is ready. During this interval, the heartbeat signal still uses the old value from the previous process.
   * If only the heartbeat is considered, the newly managed process will be deleted as if it were left behind. (Evidence from actual devices: it was deleted within 0.1 seconds after being claimed.)
   * The user needs to click twice more to open the recording.
   */
  private static let ownerLivenessTolerance: TimeInterval = 3

  private func isRunOwnerGone(_ requestId: String) -> Bool {
    // The result has been returned: The product is still waiting to be retrieved in the run directory. It cannot be discarded just because the host app exits later.
    if PressayRunStore.exists(.result, requestId: requestId) { return false }
    // The heartbeat may be old when not claimed yet (the host app is in cold start), and this scenario is reiterated by the jump.
    guard let phase = PressayRunStore.phase(requestId: requestId),
          phase != PressayRunPhase.succeeded.rawValue,
          phase != PressayRunPhase.failed.rawValue,
          phase != PressayRunPhase.idle.rawValue else { return false }
    let beat = defaults.double(forKey: "keyboard_service_heartbeat_at")
    guard beat > 0 else { return false }
    let claimedAt = PressayRunStore.phaseUpdatedAt(requestId: requestId)?.timeIntervalSince1970 ?? 0
    return Date().timeIntervalSince1970 - max(beat, claimedAt) > Self.ownerLivenessTolerance
  }

  private func isAbandonedRun(_ requestId: String) -> Bool {
    // The host app has disappeared, and the run will be immediately canceled if it doesn't wait for 60 seconds—otherwise, it will be restored to listening mode when the keyboard is rebuilt.
    if isRunOwnerGone(requestId) { return true }
    // The starting time is derived from the startedAt in request.json (wall clock, suitable for cross-restarts); if it cannot be read, it is considered abandoned.
    guard let startedAt = PressayRunStore.startedAt(requestId: requestId) else { return true }
    let age = Date().timeIntervalSince(startedAt)
    // Host app has never claimed: phase is missing or still in the connecting state, and the number of round-trip jumps has exceeded the limit.
    let phase = PressayRunStore.phase(requestId: requestId)
    return PressayKeyboardRunResultPolicy.expired(
      age: age,
      unclaimed: phase == nil || phase == PressayRunPhase.preparing.rawValue,
      completed: PressayRunStore.exists(.result, requestId: requestId)
    )
  }

  /// Delete the entire run directory: The directory belongs to run and is not owned by any file writer.
  private func discardAbandonedRun(_ requestId: String) {
    PressayRunStore.removeDirectory(requestId: requestId)
  }

  /**
   * Running in keyboard perspective: There are directories for request.json and cancel.json that were not written by the keyboard itself.
   * Count also includes result.json that exist but have not yet been consumed (products waiting to be retrieved). Only one at a time.
   */
  private func pendingRequestId() -> String? {
    PressayRunStore.allRequestIds()
      .filter { PressayRunStore.exists(.request, requestId: $0) && !PressayRunStore.exists(.cancel, requestId: $0) }
      .max { (PressayRunStore.startedAt(requestId: $0) ?? .distantPast) < (PressayRunStore.startedAt(requestId: $1) ?? .distantPast) }
  }

  private func restorePendingRequestIfNeeded() {
    // Run recovery is also a convergence point: The owner just changed the time limit, and if the pending runs from the old account era are not brought back,
    // Left for abandonment determination or host app cleanup.
    guard rebindOwnerIfNeeded() else { return }
    guard activeRequestId == nil, let requestId = pendingRequestId() else { return }
    if isAbandonedRun(requestId), !PressayRunStore.exists(.result, requestId: requestId) {
      discardAbandonedRun(requestId)
      return
    }
    // No consumption of results or resumption of listening in the secure input context; the run is reserved for the next non-secure occurrence or by the host app cleanup.
    guard !secureInput else { return }
    let request = PressayRunStore.read(.request, requestId: requestId)
    guard let auth = PressayStore.authSnapshot(),
          request?["ownerId"] as? String == auth.ownerId,
          PressayStore.hasDataSendingConsent(ownerId: auth.ownerId) else { return }
    let committed = PressayRunStore.exists(.commit, requestId: requestId)
    let stopping = PressayRunStore.exists(.stop, requestId: requestId)
    guard captureLifecycle.restore(requestId, committed: committed, stopping: stopping) else { return }
    activeRequestId = requestId
    completedBeforeAttachment = PressayRunStore.exists(.result, requestId: requestId)
    historyRunAuth = (requestId, auth)
    writingContext = [:]
    commandOrigin = nil
    commandRunRestored = true
    // The pattern is frozen with run in request.json, and the translation target is frozen in commit.json: The rebuilt keyboard returns the same pattern.
    // The frozen selection and translation target are fixed; the results of the command mode will never be spoken and written into the host. The selection for the command can be missing (no selection when pressed).
    let commitMark = PressayRunStore.read(.commit, requestId: requestId)
    switch PressayCommandModePolicy.restoredMode(request: request, commit: commitMark) {
    case .dictation:
      voiceMode = .dictation
      frozenSelection = nil
      frozenScope = nil
    case .translation(let language):
      voiceMode = .translation(language)
      frozenSelection = nil
      frozenScope = nil
    case .command(let selection):
      voiceMode = .command
      frozenSelection = selection
      writingContext = request?["writingContext"] as? [String: String] ?? [:]
      frozenScope = PressayCommandModePolicy.restoredRewriteScope(request: request, commit: commitMark)
    }
    stopRequested = stopping
    hostWakeAttempted = false
    hostWakeReassertCount = 0
    voiceLockActive = true // The restored run without holding the gesture is considered in a locked state, ending by tapping the capsule.
    publishModel()
    transitionVoicePanel(to: stopRequested ? .stopping : .sustained)
    startPolling(requestId)
    if stopRequested {
      if let raw = PressayRunStore.read(.stop, requestId: requestId)?["atTicks"] as? String,
         let ticks = UInt64(raw), ticks > 0 {
        armDeliveryWait(requestId, ticks: ticks)
      }
      extendResultDeadline(40)
      stopWakeDeadline = Date().addingTimeInterval(1.2)
    }
  }

  /**
   * request.json (Contract RUN_REQUEST_SCHEMA): Identities, time of pressing, and mode determined by the entrance—the capsule is `dictation`
   * (The translation is the same as above. The target language is written in `T_confirm` in commit.json.) The "Help me write" key is `command`; the command "run" is executed at the moment of pressing it.
   * When there is a non-empty selection, additional `selection` is provided. The host app uses this to define the writing requirements, and the keyboard reconfiguration also follows the same pattern.
   * Oral testimony is also only transferred here (translation is the same as oral instructions, no commands provided), consumed and cleared with the run directory.
   */
  private func requestFile(requestId: String, ownerId: String, startedAt: String) -> [String: Any] {
    var request: [String: Any] = [
      "requestId": requestId,
      "ownerId": ownerId,
      "mode": voiceMode == .command ? "command" : "dictation",
      "startedAt": startedAt,
      "timeSourceId": "mach-absolute",
      "pressedAtTicks": String(voicePressedAtTicks),
    ]
    if voiceMode == .command, frozenScope == nil, !writingContext.isEmpty {
      request["writingContext"] = writingContext
    }
    if voiceMode == .command, let selection = frozenSelection, !selection.isEmpty { request["selection"] = selection }
    runContext = nil
    if voiceMode != .command && !secureInput {
      var context: [String: Any] = [:]
      let input = PressayDictationContext.input(
        before: textDocumentProxy.documentContextBeforeInput,
        after: textDocumentProxy.documentContextAfterInput,
        selected: frozenSelection)
      if !input.isEmpty { context["input"] = input }
      if let host = hostAppBundleIdentifier(), host.utf16.count <= 512 { context["appId"] = host }
      if let captured = PressayDictationContext.historyContext(context, mode: .dictation) {
        var envelope: [String: Any]?
        if let publicKey = PressayStore.account(ownerId: ownerId)["encryptionPublicKey"] as? String,
           let bytes = try? JSONSerialization.data(withJSONObject: captured),
           let sealed = PressayContextSealer.seal(bytes, publicKey: publicKey),
           let decoded = try? JSONSerialization.jsonObject(with: Data(sealed.utf8)) {
          envelope = decoded as? [String: Any]
        }
        request["context"] = envelope
        runContext = (requestId, envelope)
      }
    }
    return request
  }

  /**
   * Write the files in the run directory owned by the keyboard: create a directory called start and write request.json; commit, stop, cancel.
   * Each person should write their own tag file `{at, atTicks}`, without overwriting the start—otherwise, when the user clicks "Complete" soon,
   * The host app will only receive a "stop" and will never yield results. The commit that translates "run" also includes `outputLanguage`.
   * Darwin notifications are merely hints; the directory is the source of truth.
   */
  private func postRequest(action: String, requestId: String) {
    switch action {
    case "start":
      guard let (_, auth) = historyRunAuth else { return }
      PressayRunStore.removeDirectory(requestId: requestId)
      let request = requestFile(requestId: requestId, ownerId: auth.ownerId, startedAt: PressayRunStore.isoNow())
      // The context that needs to be included in the history row is handed over to the host app; this round has no (instructions, security inputs, nothing at all), so the previous round is cleared.
      PressayRunStore.write(.request, requestId: requestId, object: request)
    case "commit":
      var outputLanguage: String?
      if case .translation(let language) = voiceMode { outputLanguage = language }
      // A command confirmed on a rewrite range: the range frozen at `T_confirm` is the material the host app sends.
      var rewrite: (selection: String, scope: PressayRewriteScope)?
      if voiceMode == .command, let scope = frozenScope, let selection = frozenSelection { rewrite = (selection, scope) }
      PressayRunStore.mark(.commit, requestId: requestId, atTicks: voiceConfirmedAtTicks, outputLanguage: outputLanguage,
                           rewrite: rewrite)
    case "retry":
      PressayRunStore.mark(.retry, requestId: requestId, atTicks: DispatchTime.now().uptimeNanoseconds)
    case "stop":
      PressayRunStore.mark(.stop, requestId: requestId, atTicks: voiceStoppedAtTicks)
    default:
      PressayRunStore.mark(.cancel, requestId: requestId, atTicks: nil)
    }
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("ai.pressay.keyboard.voice" as CFString), nil, nil, true)
  }

  private static let runHardCapSeconds: TimeInterval = TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000 + 60

  /** Extension due to activity rolling: phase/sentence-by-sentence, no timeout if moving; hard limit aligned with the longest oral narration of Voice. */
  private func extendResultDeadline(_ seconds: TimeInterval) {
    let cap = runStartedAt.addingTimeInterval(Self.runHardCapSeconds)
    resultDeadline = min(max(resultDeadline, Date().addingTimeInterval(seconds)), cap)
  }

  private func startPolling(_ requestId: String) {
    publishQuotaNoticeTarget(requestId)
    resultTimer?.invalidate()
    runStartedAt = Date()
    resultDeadline = Date().addingTimeInterval(75)
    lastPhase = nil
    // First redirection to reconfirm the starting point: If the host app does not advance within 2.5 seconds, try bringing it back to the foreground again.
    stopWakeDeadline = Date().addingTimeInterval(2.5)
    let timer = Timer(timeInterval: 0.2, repeats: true) { [weak self] timer in
      guard let self, self.activeRequestId == requestId, self.rebindOwnerIfNeeded() else { timer.invalidate(); return }
      self.updateStatusFromPhase(requestId)
      self.updateLiveComposition(requestId)
      // The host app has not been brought to the foreground (no phase advancement) and continues to emphasize the redirection: iOS only allows recording when the app is in the foreground.
      // Do not reiterate before confirmation of candidate: Do not release the button to be taken away from the host.
      if !self.stopRequested, self.voiceConfirmedAtTicks != 0, self.lastPhase == nil, Date() >= self.stopWakeDeadline {
        self.stopWakeDeadline = Date().addingTimeInterval(2.5)
        if self.hostWakeReassertCount < Self.hostWakeReassertLimit {
          self.hostWakeReassertCount += 1
          self.hostWakeAttempted = false
          self.requestHostAppAttention(requestId)
        } else {
          // Reiterate exhaustion: No further reminders, just keep the keyboard face on the open guidance.
          self.transitionVoicePanel(to: .needsApp)
        }
      }
      if self.stopRequested,
         Date() >= self.stopWakeDeadline,
         !PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: self.lastPhase) {
        // The audio heartbeat can only prove that the native engine is still alive, but it cannot prove that the JS has received the stop command.
        // Actively wake up within 1.2 seconds when no phase confirmation of the host app is available, to avoid infinite waiting in the "Sorting" state.
        self.requestHostAppAttention(requestId)
      }
      guard let result = PressayRunStore.read(.result, requestId: requestId) else {
        // The host app was killed during speech: "run" no longer exists, immediately end the process and return to idle state instead of allowing it to continue.
        // The user timed out after 75 seconds of "listening". This must be processed after the results are read.
        // A run that has already written the result is not considered a failure, and the output must be delivered as usual.
        if self.isRunOwnerGone(requestId) {
          timer.invalidate()
          self.traceRoundtrip("run \(requestId) owner gone; resetting")
          // host app is no longer available: No one will report this direct write-up, the failure is known only to the keyboard.
          self.reportRunTerminal(name: "run_failed", reason: "service_unavailable")
          self.discardAbandonedRun(requestId)
          // The user did nothing wrong and there is no remedy: no error messages, silent return to standby.
          self.liveText = ""
          self.partialText = ""
          self.lastLivePayload = ""
          self.runMetadata[requestId] = nil
          self.resetVoiceControls(feedback: .idle)
          return
        }
        if self.retryState == nil && Date() >= self.resultDeadline {
          timer.invalidate()
          // Timeout cancellation will go through the cancel channel, and the host app will not report as a failure; simply write "no delivery" in the log, and that's it for the keyboard entry.
          self.reportRunTerminal(name: "run_failed", reason: "timeout")
          if self.captureLifecycle.cancel(requestId) {
            self.postRequest(action: "cancel", requestId: requestId)
          }
          self.resetVoiceControls(
            feedback: .failure(self.localized("voice_timeout"), opensApp: true),
            resetAfter: 3
          )
        }
        return
      }
      timer.invalidate()
      // Meeting point before results are implemented: the owner has been changed, so the entire system is cleared. The text of the old run will not be transferred to the new account.
      // Host, history, and dictionary; the table of contents will be deleted according to consumption conventions, leaving no remnants.
      guard self.rebindOwnerIfNeeded() else {
        PressayRunStore.removeDirectory(requestId: requestId)
        return
      }
      let systemAborted = PressayRunStore.exists(.abort, requestId: requestId)
      // After consuming result.json, delete the entire directory: This is the only exception where readers can delete directories.
      PressayRunStore.removeDirectory(requestId: requestId)
      let resultText = result["text"] as? String
      let metadata = result["metadata"] as? [String: Any]
      if let metadata { self.runMetadata[requestId] = metadata }
      if let text = resultText, !text.isEmpty {
        if self.keyboardVisible { self.refreshSecureInputState() }
        let canInsert = PressayKeyboardRunResultPolicy.canInsert(
          visible: self.keyboardVisible && (self.retryState == nil || self.retryOriginMatches()),
          completedBeforeAttachment: self.completedBeforeAttachment,
          secure: self.secureInputState
        )
        if self.secureInput {
          // The security switch usually stops polling; if the result arrives at the same time as the focus notification, it will still be processed once.
          // Neutral: discarded, not inserted, not retained in the main text, not vibrated.
          self.runMetadata[requestId] = nil
          self.liveText = ""
          self.partialText = ""
          self.lastLivePayload = ""
          self.resetVoiceControls(feedback: .idle)
          self.showSecureDiscardNoticeOnce(hadConfirmedRun: true)
        } else if self.voiceMode == .command {
          // The host app has completed writing the stable transcription as a writing requirement, and freezing the selected area as the material. result.text is the final result text.
          // The metadata `delivery` indicates the delivery intent; the keyboard only makes write-back decisions. Command transcription never goes through the host and clipboard.
          // Instructions details that are only included in the local history along with result metadata.
          self.liveText = ""
          self.partialText = ""
          self.lastLivePayload = ""
          self.applyCommandModeResult(
            runId: requestId,
            text: text,
            selection: self.frozenSelection,
            scope: self.frozenScope,
            delivery: PressayCommandModePolicy.delivery(
              metadata: metadata?["delivery"] as? String,
              frozenSelection: self.frozenSelection
            )
          )
        } else if let mode = PressayKeyboardRunResultPolicy.spokenFallback(
          canInsert: canInsert, mode: self.spokenHistoryMode, quality: metadata?["quality"] as? String
        ) {
          // Do not automatically write to the host; only record in history and send a receipt for explicit recovery.
          self.liveText = ""
          self.partialText = ""
          self.lastLivePayload = ""
          self.landResultInHistory(runId: requestId, text: text, mode: mode,
                                   review: self.reviewMessage(metadata?["truncation"] as? String))
        } else {
          // Oral and translation: The final state is automatically written to the keyboard host during delivery (delivery mobile direct writing).
          // Write only text, do not add carriage returns, and do not send messages to users.
          let translating = self.translationRun
          self.textDocumentProxy.insertText(text)
          // Only a write the keyboard itself made can be undone: resetVoiceControls below publishes the undo key.
          self.dictationUndo.recorded(text)
          // The direct delivery result is a service event: The host writes only what the keyboard knows, and it reports success.
          self.reportRunTerminal(name: "run_editable_inserted")
          // The interrupted session will be recorded as usual, and the receipt will be updated to indicate that the speech ends here.
          let truncated = (metadata?["truncation"] as? String) == "microphone_busy"
          self.appendHistoryLine(runId: requestId, status: "inserted", text: text, mode: self.spokenHistoryMode)
          // Only oral direct writing of the window opening: The instructions refer to the content, not a mishearing.
          // What is written does not mean what is said, nor does it open windows or report observation results.
          if translating {
            self.endDictionaryObservation()
          } else {
            self.scheduleDictionaryObservation(insertedText: text)
          }
          self.liveText = ""
          self.partialText = ""
          self.lastLivePayload = ""
          self.resetVoiceControls(feedback: .success, resetAfter: 1.2)
          if let review = self.reviewMessage(metadata?["truncation"] as? String) {
            self.showNotice(.truncated, text: review, action: nil, seconds: Double(PressaySpeechFallback.reviewNoticeMs) / 1_000)
          } else if truncated {
            self.showNotice(.truncated, text: self.localized("microphone_truncated"), action: nil, seconds: Self.readVisibleSeconds)
          }
        }
      } else if PressayKeyboardRunResultPolicy.isEmptyTerminal(text: result["text"], error: result["error"]) {
        self.reportRunTerminal(name: systemAborted ? "run_cancelled" : "run_empty")
        // Touched but not spoken: This is the user changing their mind, not a failure. End with silence—no errors reported, no history written.
        // Do not write anything to the host. Describing the user's own choice as "identification failure" is an excuse.
        self.runMetadata[requestId] = nil
        self.liveText = ""
        self.partialText = ""
        self.lastLivePayload = ""
        self.resetVoiceControls(feedback: .idle)
      } else {
        // Failure: The text that has been formed on this machine has been deleted from the history, and a notification of deletion has been sent.
        // No target specified; instructions are not formed into a coherent text, so the selection remains unchanged.
        // The keyboard can determine whether text has been retained in the history; the final destination is reported from here.
        let formed = self.voiceMode == .command ? "" : self.liveText + self.partialText
        self.liveText = ""
        self.partialText = ""
        self.lastLivePayload = ""
        // Even if users close the history, the existing available text still attempts to be copied; the history cannot be saved as a prerequisite for copying.
        let resultAuth = self.stashedAuth
        let copied = !formed.isEmpty && self.copyResult(formed, auth: resultAuth)
        if !formed.isEmpty { self.landInHistory(runId: requestId, text: formed, mode: self.spokenHistoryMode) }
        self.reportRunTerminal(name: "run_failed", reason: metadata?["failureReason"] as? String)
        self.resetVoiceControls(
          feedback: .failure(
            (result["error"] as? String) ?? self.localized("voice_failed"),
            opensApp: (result["metadata"] as? [String: Any])?["recoveryAction"] as? String == "open_app",
            upgrade: (result["metadata"] as? [String: Any])?["recoveryAction"] as? String == "upgrade_pro"
          ),
          resetAfter: 3
        )
        if !formed.isEmpty { self.showHistoryLandingReceipt(runId: requestId, text: formed, copied: copied, auth: resultAuth) }
      }
    }
    resultTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  private func quotaNoticePayload(_ notice: [String: Any]?) -> QuotaNoticePayload? {
    guard let ownerId = notice?["ownerId"] as? String, !ownerId.isEmpty,
          let level = notice?["level"] as? String,
          let periodEndsAt = notice?["periodEndsAt"] as? String else { return nil }
    let message: String
    switch level {
    case "low":
      if let remaining = notice?["remaining"] as? Int, remaining > 0 {
        let count = NumberFormatter.localizedString(from: NSNumber(value: remaining), number: .decimal)
        let values = ["remaining": count]
        message = localized(remaining == 1 ? "quota_notice_week_low_one" : "quota_notice_week_low", values: values)
          + "\n" + localized("quota_notice_low_slow")
      } else { message = localized("quota_notice_low") }
    case "exhausted": message = localized("quota_notice_exhausted")
    default: return nil
    }
    return QuotaNoticePayload(ownerId: ownerId, level: level, periodEndsAt: periodEndsAt, message: message)
  }

  /** The quota enhancement is decoupled from the final state of the main text; polling only involves typed mailboxes, and the status is still determined by server notifications. */
  private func startQuotaNoticePolling() {
    guard keyboardVisible, quotaNoticePollTimer == nil else { return }
    pollQuotaNotice()
    let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.pollQuotaNotice() }
    quotaNoticePollTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  private func publishQuotaNoticeTarget(_ requestId: String) {
    guard keyboardVisible else { return }
    defaults.set(requestId, forKey: "keyboard_quota_notice_request_id")
    defaults.set(hostSessionGeneration, forKey: "keyboard_host_session_generation")
    defaults.set(true, forKey: "keyboard_visible")
    defaults.synchronize()
    quotaNoticeTargetClearWorkItem?.cancel()
    quotaNoticeTargetClearWorkItem = nil
  }

  /** The quota increase window starts only after the final state is reached; during the long oral narration period, the target remains following the active request. */
  private func armQuotaNoticeTargetExpiry(_ requestId: String) {
    let generation = hostSessionGeneration
    let work = DispatchWorkItem { [weak self] in
      guard let self,
            self.hostSessionGeneration == generation,
            self.defaults.string(forKey: "keyboard_quota_notice_request_id") == requestId else { return }
      self.defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
    }
    quotaNoticeTargetClearWorkItem = work
    DispatchQueue.main.asyncAfter(
      deadline: .now() + PressayQuotaNoticeTargetPolicy.terminalEnhancementSeconds,
      execute: work
    )
  }

  private func pollQuotaNotice() {
    guard let command = PressayQuotaNoticeStore.read() else { return }
    guard keyboardVisible, !secureInput,
          command["action"] as? String == "present-quota-notice",
          let requestId = command["requestId"] as? String,
          defaults.string(forKey: "keyboard_quota_notice_request_id") == requestId,
          command["ownerId"] as? String == ownerId(),
          command["hostSessionGeneration"] as? Int == hostSessionGeneration,
          let notice = quotaNoticePayload(command) else {
      // Invalid/expired commands only consume the mailbox without generating any read status.
      PressayQuotaNoticeStore.removeAll()
      return
    }
    switch quotaNoticeDeferralGate.receive(
      requestId: requestId,
      activeRequestId: activeRequestId,
      generation: hostSessionGeneration,
      validEnvelope: true
    ) {
    case .drop:
      PressayQuotaNoticeStore.removeAll()
      return
    case .deferUntilTerminal:
      // Post-/me may be faster than result poll; it moves into the same host memory first, and only displays once after the final state is reset.
      deferredQuotaNotice = notice
      PressayQuotaNoticeStore.removeAll()
      return
    case .presentNow:
      deferredQuotaNotice = nil
      PressayQuotaNoticeStore.removeAll()
    }
    defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
    quotaNoticeTargetClearWorkItem?.cancel()
    quotaNoticeTargetClearWorkItem = nil
    presentQuotaNotice(notice)
  }

  /**
   * Successfully completed the tactile verification first, then display the non-increased quota receipt; automatic disappearance does not count as reading, and no confirmation is required.
   */
  private func presentQuotaNotice(_ notice: QuotaNoticePayload?, after delay: TimeInterval = 0) {
    guard let notice else { return }
    let generation = hostSessionGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self,
            self.keyboardVisible,
            self.hostSessionGeneration == generation,
            self.activeRequestId == nil, self.ownerId() == notice.ownerId else { return }
      self.showQuotaNotice(notice, generation: generation)
    }
  }

  // Keep the keyboard deadline alive after result polling stops, including asynchronous range edits.
  private func armDeliveryWait(_ requestId: String, ticks: UInt64) {
    var scale = mach_timebase_info_data_t()
    mach_timebase_info(&scale)
    let now = mach_absolute_time()
    let ms = Double(now - min(now, ticks)) * Double(scale.numer) / Double(max(1, scale.denom)) / 1_000_000
    armDeliveryWait(requestId, elapsedMs: ms)
  }

  private func armDeliveryWait(_ requestId: String, elapsedMs: Double) {
    guard deliveryWait == nil, retryState == nil, speechFallbackShownFor != requestId else { return }
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.activeRequestId == requestId, self.rebindOwnerIfNeeded() else { return }
      // A retry or quota update may have arrived since the last polling tick.
      self.updateLiveComposition(requestId)
      self.deliveryWait = nil
      self.showDeliveryWait(requestId)
    }
    deliveryWait = work
    DispatchQueue.main.asyncAfter(deadline: .now() + PressayKeyboardRunResultPolicy.waitDelay(elapsedMs: elapsedMs), execute: work)
  }

  private func showDeliveryWait(_ requestId: String) {
    guard PressayKeyboardRunResultPolicy.canShowWait(
      request: requestId, active: activeRequestId, shown: speechFallbackShownFor,
      retrying: retryState != nil, visible: keyboardVisible, secure: secureInput
    ) else { return }
    speechFallbackShownFor = requestId
    deliveryWait?.cancel()
    deliveryWait = nil
    let slow = localized("quota_backup_slow")
    let quota = deliveryQuota
    let message = quota ? localized("quota_backup_title") + "\n" + slow : slow
    showNotice(.quotaBackup, text: message, action: nil, seconds: nil, tone: quota ? "warning" : "info")
  }

  private func clearDeliveryWait() {
    deliveryWait?.cancel()
    deliveryWait = nil
    deliveryQuota = false
    speechFallbackShownFor = nil
    dropNotice(.quotaBackup)
  }

  /** The host app synchronizes the live text with the backup processing status through the live.json in the run directory. */
  private func updateLiveComposition(_ requestId: String) {
    guard let raw = PressayRunStore.readText(.live, requestId: requestId), raw != lastLivePayload else { return }
    lastLivePayload = raw
    extendResultDeadline(40)
    guard let data = raw.data(using: .utf8),
          let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
    if let retry = payload["retryState"] as? String, activeRequestId == requestId, keyboardVisible, retry != retryState {
      retryState = retry
      clearDeliveryWait()
      let running = retry == "running"
      let transient = payload["transientAudio"] as? Bool == true
      showNotice(.quotaBackup, text: localized(running ? "asr_running" : transient ? "asr_temporary" : "asr_failed"),
                 action: localized(running ? "asr_cancel" : "asr_retry"), seconds: nil, tone: running ? "info" : "warning") { [weak self] in
        guard let self, self.activeRequestId == requestId, self.retryState == retry else { return }
        guard !running, self.keyboardVisible, !self.secureInput,
              self.voiceMode != .command || (self.retryOriginMatches() && self.currentDocumentIdentifier != nil &&
                self.currentDocumentIdentifier == self.lastDocument && (self.frozenScope != nil ? self.rewriteTargetMatches() :
                !self.writingContext.isEmpty &&
                self.writingContext == self.readWritingContext() &&
                (self.frozenSelection ?? "") == (self.textDocumentProxy.selectedText ?? ""))) else {
          self.abortActiveRun()
          return
        }
        self.postRequest(action: "retry", requestId: requestId)
      }
    }
    if let wait = payload["deliveryWait"] as? [String: Any], retryState == nil {
      deliveryQuota = wait["quota"] as? Bool == true
      // The host can also stop autonomously. Never restart the native clock at handoff.
      if let deadline = wait["deadlineMs"] as? Double, deliveryWait == nil {
        armDeliveryWait(requestId, elapsedMs: Double(PressaySpeechFallback.waitNoticeMs) + Date().timeIntervalSince1970 * 1_000 - deadline)
      }
    }
    if payload["speechFallback"] as? Bool == true {
      deliveryQuota = payload["quotaBackup"] as? Bool == true
      showDeliveryWait(requestId)
    }
    liveText = (payload["liveText"] as? String) ?? ""
    partialText = (payload["partialText"] as? String) ?? ""
  }

  private func retryOriginMatches() -> Bool {
    guard let origin = retryOrigin else { return false }
    return hostAppBundleIdentifier(expiring: false) == origin.app && currentDocumentIdentifier == origin.document
  }

  private func resetVoiceControls(feedback: VoicePanelState, resetAfter delay: TimeInterval? = nil) {
    let terminalRequestId = activeRequestId
    pendingPressAuth = nil
    holdHintWorkItem?.cancel()
    holdHintWorkItem = nil
    if let requestId = terminalRequestId {
      armQuotaNoticeTargetExpiry(requestId)
      // The retention or deletion of the directory is not determined here: The directory containing the `result` has been completely deleted; the directory that was canceled due to timeout is reserved for the host app cleanup.
    }
    if let requestId = activeRequestId { serverRunIds[requestId] = nil }
    activeRequestId = nil
    completedBeforeAttachment = false
    historyRunAuth = nil
    retryState = nil
    retryOrigin = nil
    clearDeliveryWait()
    // This run ends here (deliverables, obsolescence, failure, cancellation, timeout all pass through here): The context from the initiation is not retained for the next round.
    runContext = nil
    captureLifecycle.finish(terminalRequestId)
    voicePressedAtTicks = 0
    voiceConfirmedAtTicks = 0
    voiceStoppedAtTicks = 0
    stopRequested = false
    hostWakeAttempted = false
    hostWakeOnCommit = false
    hostWakeReassertCount = 0
    lastPhase = nil
    lastRemainingSeconds = nil
    voiceRemainingSeconds = nil
    voiceLockActive = false
    // The selection, application, and action will only be valid for this run.
    writingContext = [:]
    commandOrigin = nil
    commandRunRestored = false
    voiceMode = .dictation
    frozenSelection = nil
    frozenScope = nil
    rewriteReadRequestId = nil
    rewriteListeningRequestId = nil
    rewriteReadStopTicks = nil
    if !secureInput {
      if case .idle = feedback { markVoiceKeyHintSeen() }
      if case .success = feedback { markVoiceKeyHintSeen() }
    }
    transitionVoicePanel(to: feedback, resetAfter: delay)
    publishModel()
    if let requestId = terminalRequestId,
       quotaNoticeDeferralGate.consumeAfterTerminal(
         requestId: requestId,
         generation: hostSessionGeneration
       ), let notice = deferredQuotaNotice {
      deferredQuotaNotice = nil
      defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
      quotaNoticeTargetClearWorkItem?.cancel()
      quotaNoticeTargetClearWorkItem = nil
      presentQuotaNotice(notice)
    }
  }

  private func updateStatusFromPhase(_ requestId: String) {
    guard let object = PressayRunStore.read(.phase, requestId: requestId),
          let rawPhase = object["phase"] as? String,
          let phase = PressayRunPhase(rawValue: rawPhase) else { return }
    if let serverRunId = object["serverRunId"] as? String { serverRunIds[requestId] = serverRunId }
    let remainingMs = (object["remainingMs"] as? NSNumber)?.int64Value
    let remainingSeconds = remainingMs.map { Int64(ceil(Double($0) / 1_000)) }
    guard phase != lastPhase || remainingSeconds != lastRemainingSeconds else { return }
    lastPhase = phase
    lastRemainingSeconds = remainingSeconds
    extendResultDeadline(40)
    if let remainingSeconds, phase == .sustained {
      voiceRemainingSeconds = remainingSeconds
      transitionVoicePanel(to: .sustained)
      return
    }
    voiceRemainingSeconds = nil
    switch phase {
    case .preparing:
      // The choice of hints and translation targets is carried by the entry surface (phases hinting): The claims of the host app must not override them.
      if voicePanelState != .hinting, voicePanelState != .choosing { transitionVoicePanel(to: .connecting) }
    case .sustained: transitionVoicePanel(to: stopRequested ? .stopping : .sustained)
    case .refining: transitionVoicePanel(to: .refining)
    case .failed: transitionVoicePanel(to: .failure(localized("voice_failed")))
    case .idle, .succeeded: break
    }
  }

  // MARK: - Product Event

  /**
   * Run final state reported according to trigger conditions by default.
   * The request body contains only enumerations and numerical values, without text, audio, or host identity information; background reporting fails silently, and authentication renewal is handled by the server.
   */
  private func reportRunTerminal(name: String, reason: String? = nil, observedRunId: String? = nil, dictationObservation: String? = nil) {
    guard let target = runTerminalTarget(observedRunId: observedRunId, dictationObservation: dictationObservation) else { return }
    Self.sendRunTerminal(name: name, reason: reason, target: target)
  }

  /// Run snapshot reporting after finalization: The landing point should wait for the backend database results, and the run status has been cleared with resetVoiceControls.
  private static func reportRunTerminal(name: String, reason: String?, target: RunTerminalTarget?) {
    guard let target else { return }
    Self.sendRunTerminal(name: name, reason: reason, target: target)
  }

  /// The run and credentials for the final state events are gathered at this moment.
  struct RunTerminalTarget {
    let pressedAt: String?
    let runId: String
    let accessToken: String
    let clientVersion: String
    let mode: String
    let serverRunId: String?
    let dictationObservation: String?
    let productMode: String?
    /// ASR diagnostics the host app attached to this run's result metadata (absent for keyboard-only terminals).
    let asrDiagnostics: [String: Any]?
  }

  private func runTerminalTarget(observedRunId: String? = nil, dictationObservation: String? = nil) -> RunTerminalTarget? {
    // Meeting point before receiving the ticket: If the owner changes, no report will be made—the event is part of the old account's run and will not be recorded in the new account.
    guard rebindOwnerIfNeeded() else { return nil }
    guard !secureInput, let accessToken = accessToken() else { return nil }
    let clientVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "unknown"
    guard let runId = observedRunId ?? activeRequestId, observedRunId != nil || voiceConfirmedAtTicks != 0 else { return nil }
    return RunTerminalTarget(
      pressedAt: observedRunId == nil ? voicePressedAt : nil,
      runId: runId,
      accessToken: accessToken,
      clientVersion: clientVersion,
      mode: observedRunId != nil ? "dictation" : (voiceMode == .command ? "command" : "dictation"),
      serverRunId: (PressayRunStore.read(.phase, requestId: runId)?["serverRunId"] as? String) ?? serverRunIds[runId],
      dictationObservation: dictationObservation,
      productMode: observedRunId == nil && translationRun ? "translation" : nil,
      asrDiagnostics: observedRunId == nil ? runMetadata[runId]?["asrDiagnostics"] as? [String: Any] : nil
    )
  }

  private static func sendRunTerminal(name: String, reason: String?, target: RunTerminalTarget) {
    let accessToken = target.accessToken
    let body = PressayWirePayloads.runTerminal(
      eventId: target.runId,
      name: name,
      clientVersion: target.clientVersion,
      mode: target.mode,
      reason: reason,
      serverRunId: target.serverRunId,
      dictationObservation: target.dictationObservation,
      productMode: target.productMode,
      asrDiagnostics: target.asrDiagnostics,
      startKeyPressedAt: target.pressedAt
    )
    guard let apiBaseURL = Self.apiBaseURL, let url = URL(string: "\(apiBaseURL)/api/v1/events"),
          let payload = try? JSONSerialization.data(withJSONObject: body) else { return }
    guard !Self.versionBlocked else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.httpBody = payload
    request.timeoutInterval = 15
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    request.setValue("pressay-ios/\(version)", forHTTPHeaderField: "X-DF-Client")
    request.setValue("application/json", forHTTPHeaderField: "accept")
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "authorization")
    // Extended network sessions do not use disk caching.
    URLSession(configuration: .ephemeral).dataTask(with: request) { data, response, _ in
      if let reply = response as? HTTPURLResponse, reply.statusCode == 401 {
        PressayStore.invalidateSession(accessToken, deleted: reply.value(forHTTPHeaderField: "X-Pressay-Account-Deleted") == "1")
        return
      }
      Self.recordVersionRejection(data, response)
    }.resume()
  }

  // MARK: - Writeback of command mode

  #if DEBUG
    /**
     * Debug the 10040 of the development machine. The keyboard extension does not have a bundle URL; read the host app package.
     * The same development machine address `ip.txt` used for the bundle URL; 127.0.0.1 on the real device is the iPhone itself.
     * Using it will cause both event reporting and dictionary candidate silencing to fail completely (confirmed on real devices: automatic entry into the dictionary has never occurred).
     * Readable or not is nil: No request is sent at the call point, resulting in an explicit failure without rolling back production.
     */
    private static let apiBaseURL: String? = {
      #if targetEnvironment(simulator)
        return "http://127.0.0.1:10040"
      #else
        let appBundle = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        guard let raw = try? String(contentsOf: appBundle.appendingPathComponent("ip.txt"), encoding: .utf8) else {
          os_log("PressayHostIdentity dev api: ip.txt unreadable")
          return nil
        }
        let host = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty else { return nil }
        let base = "http://\(host.contains(":") ? "[\(host)]" : host):10040"
        os_log("PressayHostIdentity dev api: %{public}@", base)
        return base
      #endif
    }()
  #else
    private static let apiBaseURL: String? = "https://api.pressay.ai"
  #endif

  /**
   * Write back based on delivery intent: Replace only when the reread selection matches the frozen value word for word.
   * insert is only used when there is no selection, and currently no selection exists. It inserts the cursor position; otherwise, it is recorded in the history and a confirmation message is sent. It never overwrites other materials or other selections.
   */
  private func applyCommandModeResult(
    runId: String,
    text: String,
    selection: String?,
    scope: PressayRewriteScope? = nil,
    delivery: PressayCommandModePolicy.Delivery?
  ) {
    endDictionaryObservation()
    guard let delivery else {
      reportRunTerminal(name: "run_failed", reason: "command_failed")
      runMetadata[runId] = nil
      resetVoiceControls(feedback: .failure(localized("error_retry_later")), resetAfter: 3)
      return
    }
    guard PressayCommandModePolicy.resultTakesEffect(result: text, selection: selection, delivery: delivery) else {
      reportRunTerminal(name: "run_failed", reason: "command_failed")
      // "Instruction not effective": Host does not move; please ask the user again.
      runMetadata[runId] = nil
      resetVoiceControls(feedback: .failure(localized("error_fix_input")), resetAfter: 3)
      return
    }
    let sameOrigin = !completedBeforeAttachment && PressayCommandModePolicy.originConfirmed(
      recorded: commandOrigin,
      currentApp: hostAppBundleIdentifier(expiring: false),
      currentDocument: currentDocumentIdentifier,
      rebuilt: commandRunRestored
    )
    traceKeyPath("command write-back sameOrigin=\(sameOrigin) recorded=\(commandOrigin != nil) rebuilt=\(commandRunRestored) visible=\(keyboardVisible) scope=\(scope?.rawValue ?? "-")")
    if let scope {
      // Only an unchanged selection covering the complete material can use native replacement.
      let present = keyboardVisible && !secureInput && sameOrigin
      guard delivery == .replace, present, rewriteTargetMatches() else {
        landResultInHistory(runId: runId, text: text, mode: .command(selection: selection))
        return
      }
      let host = hostSessionGeneration
      let document = currentDocumentIdentifier
      walkRewriteContext(scope) { [weak self] context in
        guard let self, self.acceptsRewriteResult(runId) else { return }
        guard self.keyboardVisible, self.hostSessionGeneration == host, self.currentDocumentIdentifier == document,
              let context,
              let current = PressayRewriteRangePolicy.range(
                scope: scope, before: context.before, selected: context.selected, after: context.after),
              PressayRewriteRangePolicy.matches(frozen: selection, current: current) else {
          self.traceKeyPath("rewrite range: recomputed range differs or unreadable")
          self.landResultInHistory(runId: runId, text: text, mode: .command(selection: selection))
          return
        }
        if !current.selected.isEmpty {
          guard self.rewriteTargetMatches() else {
            self.landResultInHistory(runId: runId, text: text, mode: .command(selection: selection))
            return
          }
          self.insertCommandResult(runId: runId, text: text, selection: selection, delivery: delivery)
          return
        }
        self.writeRewriteRange(runId: runId, range: current, scope: scope, text: text, selection: selection)
      }
      return
    }
    switch PressayCommandModePolicy.writeBack(
      delivery: delivery,
      frozenSelection: selection,
      currentSelection: secureInput ? nil : textDocumentProxy.selectedText,
      keyboardPresent: keyboardVisible && !secureInput && sameOrigin && writingContext == readWritingContext()
    ) {
    case .replace, .insert:
      insertCommandResult(runId: runId, text: text, selection: selection, delivery: delivery)
    case .landInHistory:
      landResultInHistory(runId: runId, text: text, mode: .command(selection: selection))
    }
  }

  private func insertCommandResult(runId: String, text: String, selection: String?, delivery: PressayCommandModePolicy.Delivery) {
    textDocumentProxy.insertText(text)
    // The command's write is the latest voice write: undo puts the replaced selection back.
    dictationUndo.recorded(text, removed: delivery == .replace ? selection ?? "" : "")
    reportRunTerminal(name: "run_editable_inserted")
    appendHistoryLine(runId: runId, status: "inserted", text: text, mode: .command(selection: selection))
    resetVoiceControls(feedback: .success, resetAfter: 1.2)
  }

  /** Never let an old callback write, copy, or reset the controls of another run. */
  private func acceptsRewriteResult(_ runId: String) -> Bool {
    guard activeRequestId == runId else { return false }
    guard !secureInput, let current = historyRunAuth, current.runId == runId,
          PressayStore.authSnapshot() == current.auth,
          PressayStore.hasDataSendingConsent(ownerId: current.auth.ownerId) else {
      runMetadata[runId] = nil
      resetVoiceControls(feedback: .idle)
      return false
    }
    return true
  }

  /**
   * Replace a rewrite range with nothing selected (same approach as Typeless): move the cursor to the end of the
   * material, confirm it is there (the text before it ends like the material, as far as the proxy window shows, and the
   * text after it is only whitespace up to the document end for `all` or a line break for `paragraph`, starting with the
   * range's `gap`), then delete the material and insert the result. If the position is never confirmed nothing is
   * deleted (only the cursor may have moved) and the result lands in history.
   * Only the material is replaced: the whitespace around it (blank lines included) is never rewritten, since rich
   * editors may keep paragraph breaks they are asked to delete. A `gap` between the material and the cursor is crossed
   * by moving back over it.
   */
  private func writeRewriteRange(
    runId: String,
    range: PressayRewriteRange,
    scope: PressayRewriteScope,
    text: String,
    selection: String?
  ) {
    let material = range.text
    let host = hostSessionGeneration
    let document = currentDocumentIdentifier
    let walk = rewriteWalkGeneration
    let land = { [weak self] in
      guard let self, self.acceptsRewriteResult(runId) else { return }
      self.landResultInHistory(runId: runId, text: text, mode: .command(selection: selection))
    }
    func atMaterialEnd() -> Bool {
      let window = self.rewriteWindow()
      return PressayRewriteRangePolicy.atMaterialEnd(
        range: range, scope: scope, before: window.before, selected: window.selected, after: window.after)
    }
    let replace = { [weak self] in
      guard let self, self.acceptsRewriteResult(runId) else { return }
      // The proxy may have moved again during the final settle delay. Check it immediately before deletion.
      guard self.keyboardVisible, host == self.hostSessionGeneration, walk == self.rewriteWalkGeneration,
            document == self.currentDocumentIdentifier,
            PressayCommandModePolicy.originConfirmed(
              recorded: self.commandOrigin,
              currentApp: self.hostAppBundleIdentifier(expiring: false),
              currentDocument: self.currentDocumentIdentifier,
              rebuilt: self.commandRunRestored
            ), atMaterialEnd() else {
        land()
        return
      }
      for _ in 0 ..< material.count { self.textDocumentProxy.deleteBackward() }
      self.textDocumentProxy.insertText(text)
      // The command's write is the latest voice write: undo puts the range's material back.
      self.dictationUndo.recorded(text, removed: material)
      self.reportRunTerminal(name: "run_editable_inserted")
      self.appendHistoryLine(runId: runId, status: "inserted", text: text, mode: .command(selection: selection))
      self.resetVoiceControls(feedback: .success, resetAfter: 1.2)
    }
    // The material's end relative to the cursor: before it by the gap, or after it by the tail.
    let offset = range.gap.isEmpty ? range.tail.utf16.count : -range.gap.utf16.count
    if offset == 0 {
      guard atMaterialEnd() else {
        traceKeyPath("rewrite range: cursor not at range end")
        land()
        return
      }
      replace()
      return
    }
    moveCursorInSteps(by: offset, until: atMaterialEnd) { [weak self] confirmed in
      guard confirmed else {
        self?.traceKeyPath("rewrite range: cursor not confirmed at range end")
        land()
        return
      }
      replace()
    }
  }

  private static let rewriteCursorPollSeconds: TimeInterval = 0.02
  private static let rewriteCursorPollAttempts = 50

  private func reviewMessage(_ key: String?) -> String? {
    guard let key, ["check_translation", "check_raw", "check_dictation"].contains(key) else { return nil }
    return localized(key)
  }

  private func landResultInHistory(runId: String, text: String, mode: PressayCommandModePolicy.HistoryMode,
                                   review: String? = nil) {
    let resultAuth = stashedAuth
    let copied = copyResult(text, auth: resultAuth)
    // The drop point depends on the backend storage results; the required run status is gathered at this moment, and the results will be reported after they reach the main thread.
    let target = runTerminalTarget()
    appendHistoryLine(runId: runId, status: PressayHistoryFormat.fallbackStatus(copied: copied), text: text, mode: mode) { saved in
      Self.reportRunTerminal(name: copied ? "run_editable_clipboard" : saved ? "run_editable_history" : "run_editable_failed",
                             reason: copied || saved ? nil : "clipboard_write_failed", target: target)
    }
    resetVoiceControls(feedback: .idle)
    showHistoryLandingReceipt(runId: runId, text: text, copied: copied, auth: resultAuth, review: review)
  }

  /// Two modes of treating spoken words as main text in the history line: translation noted separately in `inputMode`.
  private var spokenHistoryMode: PressayCommandModePolicy.HistoryMode {
    translationRun ? .translation : .dictation
  }

  private var translationRun: Bool {
    if case .translation = voiceMode { return true }
    return false
  }

  /**
   * Not written into the target text has gone into history `closed` (There is text but not written); cannot be written into history
   * When `saved`, false results are obtained; the caller must not falsely claim that the save has been completed.
   * `saved` Executed in the main thread; database operations performed in the background serial queue.
   */
  private func landInHistory(runId: String, text: String, mode: PressayCommandModePolicy.HistoryMode,
                             saved: ((Bool) -> Void)? = nil) {
    appendHistoryLine(runId: runId, status: "closed", text: text, mode: mode, completion: saved)
  }

  // Read and write of shared state, mailboxes, and readiness determination are all handled in KeyboardDefaults.swift.
  // Interface language and touch in KeyboardLocalization.swift.

  /** Common field enters the synchronized final state of secure input; returns whether a discarded receipt needs to be displayed once. */
  private func enterSecureInput() -> Bool {
    guard secureInput else { return false }
    let requestId = activeRequestId
    let hadConfirmedRun: Bool
    if let requestId {
      hadConfirmedRun = voiceConfirmedAtTicks != 0
        || PressayRunStore.exists(.commit, requestId: requestId)
        || stopRequested
        || lastPhase == .sustained
        || lastPhase == .refining
      // Write only local control markers and stop polling immediately; seal the audio/channe after the host app consumes the cancel.
      if captureLifecycle.cancel(requestId) {
        postRequest(action: "cancel", requestId: requestId)
      }
      runMetadata[requestId] = nil
    } else {
      hadConfirmedRun = false
    }
    resultTimer?.invalidate()
    resultTimer = nil
    holdHintWorkItem?.cancel()
    holdHintWorkItem = nil
    pendingPressAuth = nil
    // Freeze the selection area invalidates with the run: Secure input context does not write to the host.
    frozenSelection = nil
    frozenScope = nil
    voiceMode = .dictation
    liveText = ""
    partialText = ""
    lastLivePayload = ""
    clearNotices()
    defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
    PressayQuotaNoticeStore.removeAll()
    quotaNoticeDeferralGate.reset()
    deferredQuotaNotice = nil
    resetVoiceControls(feedback: .idle)
    return hadConfirmedRun
  }

  // MARK: - Write observation window directly

  /// Input box snapshot: The context provided by the host and the complete selection area are concatenated according to the observation window budget; if the limit is exceeded, the process is abandoned.
  private func readFieldSnapshot() -> String? {
    let before = textDocumentProxy.documentContextBeforeInput
    let after = textDocumentProxy.documentContextAfterInput
    guard before != nil || after != nil else { return nil }
    guard let content = PressayDictionaryObservation.snapshot(
      before: before ?? "", selected: textDocumentProxy.selectedText ?? "", after: after ?? ""
    ) else { return nil }
    return content
  }

  /**
   * Oral direct writing success means opening the window: The entire frame will be opened only after the text is written. To start a new direct writing session, first press "Switch Input Box" to end and settle the previous window.
   * At most one window at a time. No window will open under secure input context.
   */
  /// Wait for 200 milliseconds after writing to read the input box again to check the window conditions;
  /// Read-only once, do not retry if the host session level changes. Same timing as Android.
  private func scheduleDictionaryObservation(insertedText: String) {
    endDictionaryObservation()
    let generation = hostSessionGeneration
    guard let (_, auth) = historyRunAuth else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.observationOpenDelaySeconds) { [weak self] in
      guard let self, self.hostSessionGeneration == generation, PressayStore.authSnapshot() == auth else { return }
      self.startDictionaryObservation(insertedText: insertedText)
    }
  }

  private static let observationOpenDelaySeconds: TimeInterval = 0.2

  private func startDictionaryObservation(insertedText: String) {
    endDictionaryObservation()
    guard keyboardVisible, !secureInput, let owner = ownerId(),
          PressayStore.hasDataSendingConsent(ownerId: owner) else { return }
    guard let snapshot = readFieldSnapshot(),
          let session = PressayDictionaryObservation.open(
            insertedText: insertedText,
            fullField: snapshot,
            now: Date().timeIntervalSince1970
          )
    else { return }
    observation = session
    observationOwnerId = owner
    observationRunId = activeRequestId
    observationGeneration = hostSessionGeneration
    observationDocument = currentDocumentIdentifier
    observationPollTimer?.invalidate()
    observationPollTimer = Timer.scheduledTimer(withTimeInterval: PressayDictionaryObservation.pollSeconds, repeats: true) { [weak self] _ in
      self?.pollDictionaryObservation()
    }
  }

  /// End conditions: changes in the host/input box, the entire box is cleared, no activity for 15 seconds since the last modification; Return ends within the key press.
  private func pollDictionaryObservation() {
    guard let session = observation else { return }
    guard keyboardVisible, hostSessionGeneration == observationGeneration,
          currentDocumentIdentifier == observationDocument, observationOwnerId == ownerId(),
          PressayStore.hasDataSendingConsent(ownerId: observationOwnerId)
    else {
      endDictionaryObservation()
      return
    }
    // If the sampling fails once (cannot be read, selection exceeds limit), this window will end. The learning results will be calculated based on the last valid snapshot, consistent with Typeless.
    guard let snapshot = readFieldSnapshot() else {
      endDictionaryObservation()
      return
    }
    if snapshot.isEmpty {
      // Clearing may mean pressing the host's send button: After clearing the words, the last non-empty snapshot will be settled. Observe and confirm whether to keep it as it is.
      endDictionaryObservation()
      return
    }
    if session.observe(content: snapshot, now: Date().timeIntervalSince1970) {
      endDictionaryObservation(confirmed: true)
    }
  }

  /// End of the process means settlement: Observe and confirm independent supplementary reports; no changes or major changes will not be submitted for learning words. Other modifications will only be judged once.
  private func endDictionaryObservation(confirmed: Bool = false) {
    guard let session = observation else { return }
    observation = nil
    observationPollTimer?.invalidate()
    observationPollTimer = nil
    observationDocument = nil
    let observedRunId = observationRunId
    observationRunId = nil
    if confirmed, !session.lastContent.isEmpty, let observedRunId, observationOwnerId == ownerId() {
      reportRunTerminal(name: "run_editable_inserted", observedRunId: observedRunId,
                        dictationObservation: PressayDictionaryObservation.containsInserted(session.lastContent, session.insertedText)
                          ? "unmodified" : "modified")
    }
    guard session.outcome() == .upload, let owner = observationOwnerId else { return }
    judgeDictionaryCandidates(session, ownerId: owner)
  }

  /// Request once. Only committed changes produce a receipt.
  private func judgeDictionaryCandidates(_ session: PressayDictionaryObservation, ownerId owner: String) {
    guard rebindOwnerIfNeeded(), let auth = PressayStore.authSnapshot(), auth.ownerId == owner,
          PressayStore.hasDataSendingConsent(ownerId: owner) else { return }
    let accessToken = auth.accessToken
    let generation = observationGeneration
    let body = PressayWirePayloads.dictionaryCandidates(
      requestId: UUID().uuidString.lowercased(),
      insertedText: session.insertedText,
      fullFieldBefore: session.fullFieldBefore,
      fullFieldAfter: session.lastContent
    )
    guard let apiBaseURL = Self.apiBaseURL, let url = URL(string: "\(apiBaseURL)/api/v1/dictionary/candidates"),
          let payload = try? JSONSerialization.data(withJSONObject: body) else { return }
    guard !Self.versionBlocked else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.httpBody = payload
    request.timeoutInterval = 30
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    request.setValue("pressay-ios/\(version)", forHTTPHeaderField: "X-DF-Client")
    request.setValue("application/json", forHTTPHeaderField: "accept")
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "authorization")
    // Extended network sessions do not use disk caching; the content is only present in this single request.
    URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] data, response, _ in
      if let reply = response as? HTTPURLResponse, reply.statusCode == 401 {
        PressayStore.invalidateSession(accessToken, deleted: reply.value(forHTTPHeaderField: "X-Pressay-Account-Deleted") == "1")
        return
      }
      Self.recordVersionRejection(data, response)
      guard let data, (response as? HTTPURLResponse)?.statusCode == 200,
            let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let raw = object["candidates"] as? [[String: Any]]
      else { return }
      let candidates: [(word: String, heardAs: String)] = raw.compactMap { item in
        guard let word = (item["word"] as? String)?.trimmingCharacters(in: .whitespaces), !word.isEmpty,
              let heardAs = (item["heardAs"] as? String)?.trimmingCharacters(in: .whitespaces), !heardAs.isEmpty
        else { return nil }
        return (word, heardAs)
      }
      DispatchQueue.main.async {
        guard PressayStore.authSnapshot() == auth else { return }
        self?.learnCandidates(candidates, ownerId: owner, generation: generation)
      }
    }.resume()
  }

  private func learnCandidates(_ candidates: [(word: String, heardAs: String)], ownerId owner: String, generation: Int) {
    guard owner == ownerId(), !candidates.isEmpty else { return }
    let url = PressayStore.keyboardDictionaryLogURL(ownerId: owner)
    var entries = KeyboardLearning.snapshot(owner)
    var changes: [KeyboardLearning.Change] = []
    for candidate in candidates {
      guard let change = KeyboardLearning.prepare(candidate.word, candidate.heardAs, entries: &entries),
            PressayStore.appendLine(change.line, to: url) else { continue }
      changes.append(change)
    }
    guard let first = changes.first, !secureInput, generation == hostSessionGeneration else { return }
    let many = changes.count > 1
    let values = ["count": String(changes.count), "word": KeyboardLearning.short(first.word)]
    let title = many
      ? localized(changes.contains { $0.previous != nil } ? "learn_changes" : "learn_many", values: values)
      : localized(first.previous == nil ? "learn_one" : "learn_reading", values: values)
    let detail = many || first.previous != nil ? "\n" + changes.map { $0.label }.joined(separator: " · ") : ""
    let key = "learn:" + first.id
    showNotice(.learning, text: title + detail, action: localized(many ? "learn_all" : "learn_undo"), seconds: 5, key: key) { [weak self] in
      guard let self, !self.secureInput, owner == self.ownerId() else { return }
      let current = KeyboardLearning.snapshot(owner)
      let ok = changes.allSatisfy { $0.matches(current) } && PressayStore.appendLine(
        ["op": "undo", "id": UUID().uuidString.lowercased(), "targets": changes.map { $0.id },
         "createdAt": PressayRunStore.isoNow()], to: url)
      self.showNotice(.learning, text: self.localized(ok ? "learn_done" : "learn_failed"),
                      action: nil, seconds: ok ? 2.4 : 5, key: key)
    }
  }

  override func textWillChange(_ textInput: UITextInput?) { super.textWillChange(textInput) }
  override func selectionDidChange(_ textInput: UITextInput?) {
    super.selectionDidChange(textInput)
    hostChangeCount &+= 1
    hostSelectionChangeCount &+= 1
  }

  override func textDidChange(_ textInput: UITextInput?) {
    super.textDidChange(textInput)
    hostChangeCount &+= 1
    if currentDocumentIdentifier != dictationDeclaredDocument { declareDictationKey() }
    // The observation window ends and settlement is performed when the focus moves to another input box.
    if observation != nil, currentDocumentIdentifier != observationDocument { endDictionaryObservation() }
    // The focus shifts to another input box: The old group characters are no longer in the current host, and the buffer is discarded according to the new level.
    let document = currentDocumentIdentifier
    if document != lastDocument {
      if keyboardVisible, document != nil, lastDocument != nil, activeRequestId != nil { abortActiveRun() }
      clearNotices()
      // Another input field: the latest dictation is not undoable here.
      dictationUndo.clear()
      hostSessionGeneration &+= 1
      defaults.set(hostSessionGeneration, forKey: "keyboard_host_session_generation")
      // UIKit can briefly report nil while changing editors. Wait for an attached document.
      if document != nil, keyboardVisible {
        roster.reload(fullAccess: hasFullAccess, systemLocale: Self.systemLocale)
      }
      lastDocument = document
      inputGeneration &+= 1
    }
    // Switch from regular input box to password field within the same host: immediately stop voice output and only retain the local typing interface.
    let before = secureInput
    let wasKnown = secureInputState != nil
    refreshSecureInputState()
    if secureInput != before || (!wasKnown && secureInputState != nil) {
      var showSecureDiscard = false
      if secureInput {
        showSecureDiscard = enterSecureInput()
      } else {
        dropNotice(.secureDiscard)
        restorePendingRequestIfNeeded()
      }
      publishModel()
      showSecureDiscardNoticeOnce(hadConfirmedRun: showSecureDiscard)
    }
    // When the focus moves to another input box, the returnKeyType and initial case may change; if the model remains unchanged, the bridging layer does not send a duplicate.
    publishModel()
  }

  deinit {
    if let levelToken { PressayLevelSignal.stopObserving(levelToken) }
    holdHintWorkItem?.cancel()
    resultTimer?.invalidate()
    noticeDismissWorkItem?.cancel()
    quotaNoticeTargetClearWorkItem?.cancel()
    quotaNoticePollTimer?.invalidate()
  }
}
