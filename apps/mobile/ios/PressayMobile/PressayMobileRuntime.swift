import AVFoundation
import CoreTelephony
import Darwin
import React
import StoreKit
import UIKit
import os

/**
 * Development phase diagnosis for standby link (development phase channel not connected to the runtime).
 *
 * Only in DEBUG build output, `#if` directly empties the function body in Release, and the call points are eliminated by the compiler.
 * Each call point retains the printf format string; formatting within the process is performed, and then the entire line is passed as a public variable to os_log.
 * When output via NSLog, dynamic parameters are uniformly displayed as `<private>` in the real device log, indicating a failure in recording.
 * The error code is therefore invisible, and the hot start is stuck at the root of the brand page, with no identifiable cause.
 */
private func standbyLog(_ format: String, _ arguments: CVarArg...) {
  #if DEBUG || PRESSAY_TRACE
    let line = withVaList(arguments) { NSString(format: format, arguments: $0) as String }
    os_log("%{public}@", line)
  #endif
}

@objc(PressayMobileRuntime)
final class PressayMobileRuntime: RCTEventEmitter {
  @objc(manageAppleSubscriptions:rejecter:)
  func manageAppleSubscriptions(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Task { @MainActor in
      guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
        .first(where: { $0.activationState == .foregroundActive }) else {
        reject("subscription_management_unavailable", "No active window scene", nil)
        return
      }
      do {
        try await AppStore.showManageSubscriptions(in: scene)
        resolve(nil)
      } catch {
        reject("subscription_management_unavailable", "Could not open subscription management", nil)
      }
    }
  }

  private let defaults = PressayAppGroup.defaults
  private let audioControlQueue = DispatchQueue(label: "ai.pressay.audio-control", qos: .userInitiated)
  private var engine = AVAudioEngine()
  /**
   * PiP Carrier: PiP allows the system to mark the host app as FGActive.
   * Therefore, it can be legally launched for audio capture while the user is using another App; it does not sample or record videos.
   */
  private let pictureInPicture = PictureInPictureStandby()
  /** Settings Guide Pop-up: Disconnect from the load, go to "Settings" before exiting, and close when returning to the foreground. */
  private let settingsGuide = PictureInPictureGuide()
  /// Guidelines have been established for going back to the front, but the actual departure from the front has not yet occurred: the "return to the front" during this period is not a return from the settings, no guidance is allowed, and no re-establishment is possible.
  private var settingsGuideDeparting = false
  /**
   * "Wireless Data" permission: On the National Line iPhone, users can turn off networking for a single app.
   * The system is only informed through this callback, without synchronous reading; objects must be resident, and updates are not received upon release.
   */
  private let cellularData = CTCellularData()
  /// Before the system makes its first callback, the value is `pending`. During these initial milliseconds after startup, there is no data available, so it cannot be treated as “unknown” and thus ignored.
  private var wirelessDataState = "pending"
  /** System authorization page for website login; only one session is allowed at the same time. */
  private let browserSignIn = BrowserSignIn()
  private var converter: AVAudioConverter?
  private var captureEnabled = false
  /** The six-state sustained mode only starts from "User Confirmed + First Compliant PCM", and does not use the engine to impersonate. */
  private var emittedFirstCompliantPCM = false
  /** Has audio capture been confirmed by the user (confirmAudioCapture); unconfirmed candidates remain in the preparing phase. */
  private var captureConfirmed = false
  private let recordingCandidateLock = NSLock()
  private var recordingCandidate = Data()
  /** The input method shares the same mach absolute clock with the host app, used for sample-level trimming. */
  private var capturePressedAtHostTime: UInt64 = 0
  private var captureStoppedAtHostTime: UInt64 = 0
  /** The end of the latest sample written by the recording thread; the stoppage is used to determine whether the block covering `T_stop` has been delivered. */
  private var lastCaptureBlockEndHostTime: UInt64 = 0
  /** The number of samples that have been handed over to JS for recording has been returned with the stop-pickup notification. JS will then reconcile the in-transit blocks based on this information. */
  private var emittedCaptureSamples = 0
  private var pendingCaptureDrain: (() -> Void)?
  private var captureDrainGeneration = 0
  private var engineStopQueued = false
  /** The maximum duration for suspending mining and waiting for the `T_stop` blocks to be covered. This value is equivalent to the time required for desktop-based closure notifications. */
  private static let captureDrainTimeoutSeconds: TimeInterval = 1
  /// The end of the audio capture block that last time handed the volume to the keyboard (host ticks); only read and write in the capture callback thread.
  private var levelPostedAtHostTime: UInt64 = 0
  /// Approximately every 50 milliseconds: For a 48kHz sampling rate, the next 2048 frames take approximately 43 milliseconds. A threshold of 40 milliseconds is set, meaning each frame is processed once every 40 milliseconds.
  private static let levelIntervalHostTicks = AVAudioTime.hostTime(forSeconds: 0.04)
  /// The volume is only taken at the end of each block.
  private static let levelTailSeconds = 0.04
  /**
   * Privacy hard boundaries do not depend on the JS event loop: Starting from user confirmation, the native monotonic clock ensures independence.
   * AVAudioEngine stops when the recording duration reaches the limit, and continues the refinement process normally for the same run.
   */
  private var captureHardStopTimer: DispatchSourceTimer?
  private var captureHardStopRequestId: String?
  /**
   * Standby session has been activated on the front end and remains active. iOS prohibits creating new recording sessions entirely in the background.
   * Front-end activation and maintenance are the only legitimate conditions for background recording via keyboard; the engine does not run during idle periods, and there is zero sampling.
   */
  private var sessionArmed = false
  private var keyboardControlTimer: Timer?
  private var voiceFinalizationTask: UIBackgroundTaskIdentifier = .invalid
  /** Short reach window after entering the backend: Enables "speaking on the keyboard immediately after exiting" without the need for a jump back. */
  private var standbyGraceTask: UIBackgroundTaskIdentifier = .invalid
  private var hasListeners = false
  /**
   * Has JS subscribed to the recording request event? `hasListeners` simply indicates that "someone has subscribed to an event of this module".
   * Events such as version rejections are subscribed to before the interface is ready. At that time, when the persistent start/commit is sent out, no one is available to receive it.
   * And they only participate once per process—cold start does not start a conversation or jump back, the keyboard remains in false listening mode (verified on real devices).
   */
  private var keyboardRequestListening = false
  private var lastHeartbeatAt = 0.0
  /** Has the keyboard run been processed in this process: used to identify the unfinished run left by the "previous process". */
  private var processDidServeKeyboardRun = false
  private var emittedKeyboardStarts = Set<String>()
  private var emittedKeyboardCommits = Set<String>()
  private var emittedKeyboardStops = Set<String>()
  private var emittedKeyboardCancels = Set<String>()
  private var emittedQuotaNoticeAckId: String?
  private var audioRestartWorkItem: DispatchWorkItem?
  private var audioSessionIsInterrupted = false
  private var audioOperationGeneration = 0
  private var audioStartsInFlight = Set<Int>()
  /**
   * iOS may invoke the microphone-permission completion while the app is still
   * inactive behind the system alert. Resolving the JS promise at that instant
   * lets the next standby call race the active-state guard and fail even though
   * the user tapped Allow. Hold the result until UIKit reports an active scene.
   */
  private var pendingMicrophonePermissionResult: (granted: Bool, resolve: RCTPromiseResolveBlock)?
  #if targetEnvironment(simulator)
    /** Offline QA validates lifecycle/UI without touching Simulator's crash-prone CoreAudio route. */
    private var simulatorAudioFixtureActive = false
  #endif
  #if DEBUG
    private let acceptanceMicrophone = AcceptanceMicrophoneFile()
  #endif

  override init() {
    super.init()
    #if targetEnvironment(simulator)
      seedStandbyFixtureIfRequested()
    #endif
    // Writer starts cleaning up: Residual `.tmp` semi-finished products of the host app's own files.
    PressayStore.sweepAppTemporaries()
    failInterruptedKeyboardRequestIfNeeded()
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(applicationDidBecomeActive),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(applicationDidEnterBackground),
      name: UIApplication.didEnterBackgroundNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(audioSessionInterrupted(_:)),
      name: AVAudioSession.interruptionNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(audioMediaServicesWereReset),
      name: AVAudioSession.mediaServicesWereResetNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(protectedDataWillBecomeUnavailable),
      name: UIApplication.protectedDataWillBecomeUnavailableNotification,
      object: nil
    )
    cellularData.cellularDataRestrictionDidUpdateNotifier = { [weak self] state in
      let value: String
      switch state {
      case .restricted: value = "restricted"
      case .notRestricted: value = "allowed"
      default: value = "unknown"
      }
      DispatchQueue.main.async {
        guard let self else { return }
        let wasRestricted = self.wirelessDataState == "restricted"
        self.wirelessDataState = value
        // The user turned on wireless data in the settings: the instructions were completed, and the small window was closed on the spot.
        if wasRestricted, value == "allowed" { self.settingsGuide.stop() }
      }
    }
    pictureInPicture.onUserStopped = { [weak self] in
      DispatchQueue.main.async { self?.stopActiveRunFromSystem() }
    }
    let center = CFNotificationCenterGetDarwinNotifyCenter()
    CFNotificationCenterAddObserver(
      center,
      Unmanaged.passUnretained(self).toOpaque(),
      { _, observer, _, _, _ in
        guard let observer else { return }
        let runtime = Unmanaged<PressayMobileRuntime>.fromOpaque(observer).takeUnretainedValue()
        DispatchQueue.main.async {
          if runtime.hasListeners, UIApplication.shared.isProtectedDataAvailable {
            runtime.sendEvent(withName: "PressayKeyboardPrepare", body: nil)
          }
        }
      },
      "ai.pressay.keyboard.prepare" as CFString, nil, .deliverImmediately
    )
    CFNotificationCenterAddObserver(
      center,
      Unmanaged.passUnretained(self).toOpaque(),
      { _, observer, _, _, _ in
        guard let observer else { return }
        let runtime = Unmanaged<PressayMobileRuntime>.fromOpaque(observer).takeUnretainedValue()
        DispatchQueue.main.async { runtime.emitPendingKeyboardRequest() }
      },
      "ai.pressay.keyboard.voice" as CFString,
      nil,
      .deliverImmediately
    )
    CFNotificationCenterAddObserver(
      center,
      Unmanaged.passUnretained(self).toOpaque(),
      { _, observer, _, _, _ in
        guard let observer else { return }
        let runtime = Unmanaged<PressayMobileRuntime>.fromOpaque(observer).takeUnretainedValue()
        DispatchQueue.main.async { runtime.emitPendingQuotaNoticeAck() }
      },
      "ai.pressay.keyboard.quota-notice-ack" as CFString,
      nil,
      .deliverImmediately
    )
    CFNotificationCenterAddObserver(center, Unmanaged.passUnretained(self).toOpaque(), { _, observer, _, _, _ in
      guard let observer else { return }
      let runtime = Unmanaged<PressayMobileRuntime>.fromOpaque(observer).takeUnretainedValue()
      DispatchQueue.main.async {
        if runtime.hasListeners { runtime.sendEvent(withName: "PressayKeyboardVersionRejected", body: nil) }
      }
    }, "ai.pressay.keyboard.version-rejected" as CFString, nil, .deliverImmediately)
    // A new line of history has been added to the keyboard: the host app rereads the text on the front end (the keyboard is within the host app's own input box, so there is no "return to front end" option).
    CFNotificationCenterAddObserver(
      center,
      Unmanaged.passUnretained(self).toOpaque(),
      { _, observer, _, _, _ in
        guard let observer else { return }
        let runtime = Unmanaged<PressayMobileRuntime>.fromOpaque(observer).takeUnretainedValue()
        DispatchQueue.main.async { if runtime.hasListeners { runtime.sendEvent(withName: "PressayKeyboardHistoryChanged", body: nil) } }
      },
      "ai.pressay.keyboard.history" as CFString,
      nil,
      .deliverImmediately
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque())
    let controlTimer = keyboardControlTimer
    let audioEngine = engine
    let audioQueue = audioControlQueue
    let hardStopTimer = captureHardStopTimer
    let finalizationTask = voiceFinalizationTask
    #if targetEnvironment(simulator)
      let skipAudioTeardown = simulatorAudioFixtureActive
    #else
      let skipAudioTeardown = false
    #endif
    let graceTask = standbyGraceTask
    audioRestartWorkItem?.cancel()
    hardStopTimer?.setEventHandler {}
    hardStopTimer?.cancel()
    DispatchQueue.main.async {
      controlTimer?.invalidate()
      if finalizationTask != .invalid {
        UIApplication.shared.endBackgroundTask(finalizationTask)
      }
      if graceTask != .invalid {
        UIApplication.shared.endBackgroundTask(graceTask)
      }
    }
    audioQueue.async {
      if skipAudioTeardown { return }
      if audioEngine.inputNode.engine != nil {
        audioEngine.inputNode.removeTap(onBus: 0)
      }
      audioEngine.stop()
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  override func constantsToExport() -> [AnyHashable: Any]! {
    return ["clientVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "",
            "clientPolicyCache": PressayAppGroup.defaults.string(forKey: "clientPolicy") ?? ""]
  }

  /** Oral context sealer (PressayContextSealer); JS's encryptContext is called synchronously on iOS, and an empty string is returned in case of failure. It is treated as absent. */
  @objc(sealContext:publicKey:)
  func sealContext(_ json: String, publicKey: String) -> String {
    PressayContextSealer.seal(Data(json.utf8), publicKey: publicKey) ?? ""
  }

  @objc func keyboardVersionRejection() -> String {
    PressayAppGroup.defaults.string(forKey: "keyboardVersionRejection") ?? ""
  }

  @objc(acknowledgeKeyboardVersionRejection:)
  func acknowledgeKeyboardVersionRejection(_ token: String) {
    if keyboardVersionRejection() == token {
      PressayAppGroup.defaults.removeObject(forKey: "keyboardVersionRejection")
    }
  }

  @objc(writeClientPolicy:)
  func writeClientPolicy(_ json: String) {
    PressayAppGroup.defaults.set(json, forKey: "clientPolicy")
  }

  @objc override static func requiresMainQueueSetup() -> Bool { true }

  override func supportedEvents() -> [String]! {
    ["PressayKeyboardPrepare", "PressayKeyboardVersionRejected", "PressayAudioChunk", "PressayVoiceTicketsInvalidated", "PressayAudioCaptureTerminal", "PressayKeyboardVoiceRequest", "PressayKeyboardQuotaNoticeAck", "PressayKeyboardHandoff", "PressayKeyboardHistoryChanged"]
  }

  @objc private func protectedDataWillBecomeUnavailable() {
    if hasListeners { sendEvent(withName: "PressayVoiceTicketsInvalidated", body: [:]) }
  }

  override func startObserving() {
    hasListeners = true
    standbyLog("PressayStandby: runtime listeners ready")
    emitPendingQuotaNoticeAck()
    performOnMain {
      // "Go to Frontend" is based on application status rather than events: After the JS package is loaded during cold start, this module
      // Just created, didBecomeActive was already posted, the observers didn't get to see it. Now it's been done in the front end.
      // The first thing to do – claim, establish a PiP, start consumption; if you skip it, the keyboard will jump, and it will be wasted.
      // Mobile test: After the cold start, if no PiP is established, the system jumps back to the previous state. Users need to click twice to start recording.
      if UIApplication.shared.applicationState == .active {
        self.applicationDidBecomeActive()
      } else {
        self.emitPendingKeyboardRequest()
        self.armStandbySession()
      }
    }
  }

  override func stopObserving() {
    hasListeners = false
    keyboardRequestListening = false
  }

  /**
   * The delivery starts only when the consumer requesting the recording is in position: The delivery timing is determined by this event.
   * Subscription determination, not dependent on the order in which JS subscriptions are made. Claiming does not equal PiP; it still occurs at `startObserving` and when it becomes active.
   */
  override func addListener(_ eventName: String!) {
    super.addListener(eventName)
    guard eventName == "PressayKeyboardVoiceRequest" else { return }
    performOnMain {
      self.keyboardRequestListening = true
      standbyLog("PressayStandby: keyboard request listener ready")
      self.emitPendingKeyboardRequest()
    }
  }

  #if targetEnvironment(simulator)
    private func seedStandbyFixtureIfRequested() {
      let environment = ProcessInfo.processInfo.environment
      let fixture = environment["PRESSAY_QA_STANDBY_FIXTURE"]
      guard fixture != nil || environment["PRESSAY_OFFLINE_QA"] == "1" else { return }
      let now = Date().timeIntervalSince1970
      for key in [
        "voice_standby_recovery_requested_at",
        "keyboard_service_active",
        "keyboard_service_heartbeat_at",
        "standby_pip_active",
      ] {
        defaults.removeObject(forKey: key)
      }
      if fixture == "ready" {
        defaults.set(true, forKey: "keyboard_service_active")
        defaults.set(now, forKey: "keyboard_service_heartbeat_at")
        // The qualification for READY comes from PiP; the simulator does not have a real PiP, so the fixture must explicitly address this issue.
        // Otherwise, the keyboard will be correctly detected as UNREADY, and the QA will not see the path as "ready".
        defaults.set(true, forKey: "standby_pip_active")
      } else if fixture == "unready" {
        defaults.set(false, forKey: "keyboard_service_active")
        defaults.set(0, forKey: "keyboard_service_heartbeat_at")
        defaults.set(false, forKey: "standby_pip_active")
      } else if fixture == "pending-request" {
        // Identical to the request.json written on the keyboard (contract RUN_REQUEST_SCHEMA).
        let requestId = "qa-pending-request"
        PressayRunStore.removeDirectory(requestId: requestId)
        PressayRunStore.write(.request, requestId: requestId, object: [
          "requestId": requestId,
          "ownerId": "offline-qa-user",
          "startedAt": PressayRunStore.isoNow(),
          "timeSourceId": "mach-absolute",
          "pressedAtTicks": "0",
        ])
      }
      defaults.synchronize()
    }
  #endif

  // MARK: - Local storage
  //
  // The host app includes auth.json, device.json, accounts/<id>/{account,dictionary,vocabulary}.json, and
  // The sole author of history.app.jsonl; the logs of the keyboard extension are never touched here, unlike those in keyboard.json.
  // Native layer only moves bytes: no validation of JSON, no renaming, no deletion; container determination and merging are all done in JS (contracts src/local).
  // Account-level files and auth.json should be protected (protection level + excluded from backup, security).

  private func nullable(_ value: String?) -> Any { value ?? NSNull() }

  @objc(readStore:resolver:rejecter:)
  func readStore(_ ownerId: String?, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    let owner = (ownerId?.isEmpty == false ? ownerId : nil) ?? PressayStore.storedOwnerId()
    var result: [String: Any] = [
      "device": nullable(PressayStore.readText(PressayStore.deviceURL())),
      "auth": nullable(PressayStore.readText(PressayStore.authURL())),
      "keyboard": nullable(PressayStore.readText(PressayStore.keyboardURL())),
      "account": NSNull(),
      "dictionary": NSNull(),
      "historyApp": NSNull(),
      "historyKeyboard": NSNull(),
      "dictionaryKeyboard": NSNull(),
    ]
    if let owner, PressayStore.hasPendingDeletion(ownerId: owner) {
      result["confirmedDeletion"] = true
    } else if let owner {
      result["account"] = nullable(PressayStore.readText(PressayStore.accountURL(ownerId: owner)))
      result["dictionary"] = nullable(PressayStore.readText(PressayStore.dictionaryURL(ownerId: owner)))
      do { result["historyApp"] = try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: owner)) { try $0.history() } }
      catch { result["historyReadFailed"] = true }
      result["dictionaryKeyboard"] = nullable(PressayStore.readText(PressayStore.keyboardDictionaryLogURL(ownerId: owner)))
    }
    resolve(result)
  }

  @objc(writeDevice:resolver:rejecter:)
  func writeDevice(_ json: String, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard PressayStore.writeAtomic(json, to: PressayStore.deviceURL()) else {
      reject("state_write_failed", "state_write_failed", nil)
      return
    }
    performOnMain {
      self.emitPendingQuotaNoticeAck()
      resolve(nil)
    }
  }

  @objc(writeAuth:resolver:rejecter:)
  func writeAuth(_ json: String?, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    func binding(_ value: [String: Any]?) -> String? {
      guard let owner = value?["userId"] as? String, let token = (value?["session"] as? [String: Any])?["accessToken"] as? String else { return nil }
      return owner + "\n" + token
    }
    let next = json.flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    if binding(PressayStore.readObject(PressayStore.authURL())) != binding(next) {
      PressayRecordings.cancelUploads(); PressayRecordingStore.shared.invalidate()
    }
    if let json, !json.isEmpty {
      // Token sharing with the keyboard is a structural fact; protection is provided by file protection classes and exclusion of backups.
      PressayStore.writeAtomic(json, to: PressayStore.authURL(), protect: true)
    } else {
      // Log out and delete auth.json; runs/ is called clearTransient by JS to clear the transient data.
      PressayStore.remove(PressayStore.authURL())
    }
    performOnMain {
      self.emitPendingQuotaNoticeAck()
      resolve(nil)
    }
  }

  @objc(writeAccount:json:resolver:rejecter:)
  func writeAccount(_ ownerId: String, json: String, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    PressayStore.writeAtomic(json, to: PressayStore.accountURL(ownerId: ownerId), protect: true)
    if let data = json.data(using: .utf8), let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
       (value["preferences"] as? [String: Any])?["historyRetention"] as? String == "none" { PressayRecordings.cancelUploads() }
    PressayRecordingStore.shared.applyRetention(ownerId)
    resolve(nil)
  }

  @objc(writeDictionary:fileJson:vocabularyJson:resolver:rejecter:)
  func writeDictionary(_ ownerId: String, fileJson: String, vocabularyJson: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    // Derive vocabulary first, authoritative dictionary last; no successful acknowledgment is allowed if any step fails.
    guard PressayStore.writeAtomic(vocabularyJson, to: PressayStore.vocabularyURL(ownerId: ownerId), protect: true),
          PressayStore.writeAtomic(fileJson, to: PressayStore.dictionaryURL(ownerId: ownerId), protect: true) else {
      reject("state_write_failed", "state_write_failed", nil)
      return
    }
    resolve(nil)
  }

  @objc(appendHistory:lineJson:resolver:rejecter:)
  func appendHistory(_ ownerId: String, lineJson: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    mutateHistory(ownerId, lineJson, "append", resolve, reject)
  }

  @objc(replaceHistoryEntry:lineJson:resolver:rejecter:)
  func replaceHistoryEntry(_ ownerId: String, lineJson: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    mutateHistory(ownerId, lineJson, "update", resolve, reject)
  }

  private func mutateHistory(_ ownerId: String, _ line: String, _ policy: String, _ resolve: RCTPromiseResolveBlock, _ reject: RCTPromiseRejectBlock) {
    do {
      guard let entry = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { throw NSError(domain: "PressayHistory", code: 1) }
      try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: ownerId)) { try $0.write(entry, policy: policy) }
      resolve(nil)
    } catch { reject("state_write_failed", "state_write_failed", error) }
  }

  @objc(pruneHistory:retention:resolver:rejecter:)
  func pruneHistory(_ ownerId: String, retention: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      if let value = PressayStore.HistoryRetention(rawValue: retention) {
        try PressayAccountDatabase.access(PressayStore.accountDirectory(ownerId: ownerId)) { try $0.applyRetention(value) }
      }
      resolve(nil)
    } catch { reject("state_write_failed", "state_write_failed", error) }
  }

  /// Container-level damage isolation is only performed by the writer: Only files owned by the host app are allowed; it returns whether the name has actually been changed.
  @objc(quarantineFile:ownerId:resolver:rejecter:)
  func quarantineFile(_ name: String, ownerId: String?, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    let owner = (ownerId?.isEmpty == false ? ownerId : nil)
    let url: URL?
    switch name {
    case PressayStore.FileName.device: url = PressayStore.deviceURL()
    case PressayStore.FileName.account: url = owner.flatMap(PressayStore.accountURL(ownerId:))
    case PressayStore.FileName.dictionary: url = owner.flatMap(PressayStore.dictionaryURL(ownerId:))
    case PressayStore.FileName.vocabulary: url = owner.flatMap(PressayStore.vocabularyURL(ownerId:))
    default: url = nil
    }
    guard let url else {
      resolve(false)
      return
    }
    resolve(PressayStore.quarantine(url))
  }

  @objc(deleteAccountData:resolver:rejecter:)
  func deleteAccountData(_ ownerId: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      try PressayStore.deleteConfirmedAccountData(ownerId: ownerId)
      resolve(nil)
    } catch {
      reject("account_delete_failed", "account_delete_failed", nil)
    }
  }

  /// After logging out and receiving confirmation from the server, remove the "Pending Deletion" marker from the directory. Upon startup, complete the deletion process accordingly (orphan directories should not be retained permanently).
  @objc(markAccountPendingDeletion:resolver:rejecter:)
  func markAccountPendingDeletion(_ ownerId: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard PressayStore.writeAtomic("{}", to: PressayStore.pendingDeletionURL(ownerId: ownerId), protect: true) else {
      reject("state_write_failed", "state_write_failed", nil)
      return
    }
    resolve(nil)
  }

  @objc(listPendingAccountDeletions:rejecter:)
  func listPendingAccountDeletions(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do { resolve(try PressayStore.pendingDeletionOwnerIds()) }
    catch { reject("account_delete_failed", "account_delete_failed", nil) }
  }

  /// When logging out and deleting the account, clear the entire `runs/`.
  @objc(clearTransient:rejecter:)
  func clearTransient(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    PressayRunStore.removeAll()
    PressayQuotaNoticeAckStore.removeAll()
    PressayQuotaNoticeStore.removeAll()
    defaults.removeObject(forKey: "keyboard_quota_notice_request_id")
    emittedKeyboardStarts.removeAll()
    emittedKeyboardCommits.removeAll()
    emittedKeyboardStops.removeAll()
    emittedKeyboardCancels.removeAll()
    emittedQuotaNoticeAckId = nil
    resolve(nil)
  }

  /**
   * Whether the keyboard is enabled in the system: Check the system input mode list, not saved to disk. For third-party keyboards:
   * `UITextInputMode` Uses the extended bundle id as the identifier; if it cannot be obtained, returns `AppleKeyboards` from the global preferences.
   */
  private func keyboardExtensionEnabled() -> Bool {
    let prefix = (Bundle.main.bundleIdentifier ?? "") + ".keyboard"
    let selector = NSSelectorFromString("identifier")
    for mode in UITextInputMode.activeInputModes {
      guard mode.responds(to: selector),
            let identifier = mode.perform(selector)?.takeUnretainedValue() as? String else { continue }
      if identifier == prefix || identifier.hasPrefix(prefix + ".") || identifier.hasPrefix(prefix + ":") { return true }
    }
    if let keyboards = UserDefaults.standard.array(forKey: "AppleKeyboards") as? [String] {
      return keyboards.contains { $0 == prefix || $0.hasPrefix(prefix + ".") || $0.hasPrefix(prefix + ":") }
    }
    return false
  }

  @objc(getPlatformInfo:rejecter:)
  func getPlatformInfo(resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      let keyboardEnabled = self.keyboardExtensionEnabled()
      // The last appearance time of the keyboard is recorded in the keyboard.json file.
      let keyboardFile = PressayStore.readObject(PressayStore.keyboardURL()) ?? [:]
      // Full access direct query system: The newly created keyboard controller in the host app reads the authorization from the custom keyboard extension (true device testing shows consistent switch states).
      // The manually written `fullAccessGranted` cannot be written into the shared container after it is closed. The host app always reads as "open" from the previous state.
      let keyboardFullAccess = UIInputViewController().hasFullAccess
      let keyboardLastSeenAt = (keyboardFile["lastSeenAt"] as? String)
        .flatMap(PressayStore.parseISO8601)
        .map { $0.timeIntervalSince1970 * 1_000 } ?? 0
      #if targetEnvironment(simulator)
        let offlineQaFixture = ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA"] == "1"
        let offlineQaOnboardingStep = Int(ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA_ONBOARDING_STEP"] ?? "") ?? -1
        let qaURL = URLComponents(string: ProcessInfo.processInfo.environment["PRESSAY_TICKET_LIFECYCLE_QA_URL"] ?? "")
        let ticketLifecycleQaUrl = offlineQaFixture && qaURL?.scheme == "http"
          && qaURL?.host == "127.0.0.1" && qaURL?.port != nil
          && qaURL?.user == nil && qaURL?.password == nil && qaURL?.query == nil
          && qaURL?.fragment == nil && (qaURL?.path ?? "").isEmpty
          ? qaURL?.string ?? "" : ""
      #else
        let offlineQaFixture = false
        let offlineQaOnboardingStep = -1
        let ticketLifecycleQaUrl = ""
      #endif
      let microphone: String
      if #available(iOS 17.0, *) {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: microphone = "granted"
        case .denied: microphone = "denied"
        default: microphone = "not-determined"
        }
      } else {
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: microphone = "granted"
        case .denied: microphone = "denied"
        default: microphone = "not-determined"
        }
      }
      resolve([
        "keyboardEnabled": keyboardEnabled,
        "keyboardSelected": keyboardEnabled,
        "keyboardFullAccess": keyboardFullAccess,
        "keyboardLastSeenAt": keyboardLastSeenAt,
        "microphone": microphone,
        "wirelessData": self.wirelessDataState,
        "voiceStandbyRecoveryRequestedAt": self.defaults.double(forKey: "voice_standby_recovery_requested_at"),
        "offlineQaFixture": offlineQaFixture,
        "offlineQaOnboardingStep": offlineQaOnboardingStep,
        "ticketLifecycleQaUrl": ticketLifecycleQaUrl,
      ])
    }
  }

  @objc(openKeyboardSettings:rejecter:)
  func openKeyboardSettings(resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    #if targetEnvironment(simulator)
      // The Apps settings index in the iOS 18.3 Simulator may be permanently blank; navigate to the settings homepage via guidance.
      // "General > Keyboard" can be used for stable testing. This private scheme will not be included in the final product.
      let url = URL(string: "App-Prefs:")
    #else
      let url = URL(string: UIApplication.openSettingsURLString)
    #endif
    guard let url else { resolve(nil); return }
    DispatchQueue.main.async { UIApplication.shared.open(url) { _ in resolve(nil) } }
  }

  /**
   * Guide to "Settings": First, open a guide window on the front end. Once it is up or the time limit has passed, immediately open the settings.
   * Only one can carry and guide at the same time: first carry, and when returning to the front, `applicationDidBecomeActive` will carry and guide, re-establishing the carry.
   * Oral instruction in progress—no guidance provided—the collection of data is equivalent to terminating this recording.
   */
  @objc(openSettingsWithGuide:resolver:rejecter:)
  func openSettingsWithGuide(scriptJson: String, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      let open = { self.openKeyboardSettings(resolve: resolve, reject: { _, _, _ in }) }
      guard !self.captureEnabled,
            UIApplication.shared.applicationState == .active,
            let script = PictureInPictureGuideScript.parse(scriptJson) else {
        open()
        return
      }
      // The carrier is being established (a few seconds after returning to the foreground). It is necessary to receive it: if not, it will rise in front of the guide, and the user will see a small window with no buttons on the carrier.
      self.settingsGuideDeparting = true
      // The setting is not turned on (very rare), and this marker cannot remain permanently.
      DispatchQueue.main.asyncAfter(deadline: .now() + 8) { self.settingsGuideDeparting = false }
      let carrierRunning = self.pictureInPicture.isRunning
      standbyLog("PressayStandby: settings guide requested carrierRunning=%d sessionArmed=%d", carrierRunning ? 1 : 0, self.sessionArmed ? 1 : 0)
      if carrierRunning {
        self.pictureInPicture.stop()
        // The loading is asynchronous: wait until it actually stops before releasing it. Only then can the keyboard detect that "loading is not available" and switch to a jump instead of waiting in place.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.publishStandbyAvailability() }
      }
      // When the standby session is not configured (microphone not authorized), use a video-enabled session to guide yourself, and return it when it is dismissed.
      // The small window must wait until the system has actually taken it away before the guidance can be initiated. Wait a little longer in such situations.
      let limit = carrierRunning ? PictureInPictureGuide.startLimitAfterCarrierSeconds : PictureInPictureGuide.startLimitSeconds
      self.settingsGuide.start(script: script, borrowsAudioSession: !self.sessionArmed, startLimit: limit) { active in
        standbyLog("PressayStandby: settings guide active=%d", active ? 1 : 0)
        open()
      }
    }
  }

  @objc(showKeyboardPicker:rejecter:)
  func showKeyboardPicker(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(nil)
  }

  /**
   * Practice page detects the current input method: Reads the input mode of the first responder (input box in the practice box or switch page).
   * Identified as `keyboardExtensionEnabled`, starting with the extended bundle id "Pressay". If there is no first responder or the identifier cannot be read.
   * To `unknown`, the practice page does not interrupt the user.
   */
  @objc(currentKeyboard:rejecter:)
  func currentKeyboard(resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      let selector = NSSelectorFromString("identifier")
      guard let mode = PressayFirstResponder.current()?.textInputMode, mode.responds(to: selector),
            let identifier = mode.perform(selector)?.takeUnretainedValue() as? String else {
        resolve("unknown")
        return
      }
      let prefix = (Bundle.main.bundleIdentifier ?? "") + ".keyboard"
      resolve(identifier == prefix || identifier.hasPrefix(prefix + ".") || identifier.hasPrefix(prefix + ":") ? "pressay" : "other")
    }
  }

  /**
   * Position on the keyboard along the main window: Reference line for the system keyboard layout in the root view.
   * System maintains the relative position of the keyboard and window—for iPad "full-screen apps," windowed mode, and floating keyboards, it uses this as the reference, without calculating coordinates itself.
   * This reference line is only maintained by the system when the page is first read, so it needs to be read once when the page is mounted. If the window cannot be read, it returns nil.
   */
  @objc(keyboardGuide:rejecter:)
  func keyboardGuide(resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first
      guard let view = scene?.windows.first(where: \.isKeyWindow)?.rootViewController?.view else {
        resolve(nil)
        return
      }
      let frame = view.keyboardLayoutGuide.layoutFrame
      resolve(["top": frame.minY, "height": frame.height, "viewHeight": view.bounds.height])
    }
  }

  /**
   * Guided Teaching Marker: The practice page refreshes every second, and the keyboard recognizes only markers that have been refreshed within five seconds.
   * Even if the host app exits unexpectedly, the teaching mask will not appear in other hosts. An empty string means the mask is removed.
   */
  @objc(setOnboardingCoach:resolver:rejecter:)
  func setOnboardingCoach(mode: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    if mode.isEmpty {
      defaults.removeObject(forKey: "onboarding_coach")
      defaults.removeObject(forKey: "onboarding_coach_at")
    } else {
      defaults.set(mode, forKey: "onboarding_coach")
      defaults.set(Date().timeIntervalSince1970, forKey: "onboarding_coach_at")
    }
    resolve(nil)
  }

  @objc(requestMicrophonePermission:rejecter:)
  func requestMicrophonePermission(resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      if #available(iOS 17.0, *) {
        AVAudioApplication.requestRecordPermission { [weak self] granted in
          self?.resolveMicrophonePermissionWhenActive(granted, resolve: resolve)
        }
      } else {
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
          self?.resolveMicrophonePermissionWhenActive(granted, resolve: resolve)
        }
      }
    }
  }

  @objc(startAudioCapture:rejecter:)
  func startAudioCapture(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    performOnMain {
      self.endVoiceFinalizationTask()
      self.cancelCaptureHardStop()
      self.completeCaptureDrain()
      self.captureEnabled = true
      self.emittedCaptureSamples = 0
      self.lastCaptureBlockEndHostTime = 0
      self.emittedFirstCompliantPCM = false
      self.captureConfirmed = false
      self.recordingCandidateLock.lock(); self.recordingCandidate.removeAll(); self.recordingCandidateLock.unlock()
      // The request.json from the run directory was received at the press of a button; no ongoing runs were detected, so the process started from the block's beginning.
      self.capturePressedAtHostTime = PressayRunStore.activeRequestId()
        .flatMap { PressayRunStore.read(.request, requestId: $0)?["pressedAtTicks"] as? String }
        .flatMap(UInt64.init) ?? 0
      self.captureStoppedAtHostTime = 0
      self.startEngineAsync { result in
        switch result {
        case .success:
          self.startKeyboardControlTimer()
          self.publishKeyboardServiceHeartbeat(force: true)
          // Sound capture has actually started running. It is only now allowed to leave the foreground: jump back to the host.
          // Does not trigger when host identity cannot be obtained or the host is not installed; falls back to bootstrapping.
          // The next thing on the main thread is the return: any cross-process creation that comes before it will delay the return.
          // (Actual testing showed a delay of 636ms). Recording has been confirmed; the only remaining wait is for this PiP to be established.
          // (It often lags behind the start recording during the cold start.)
          self.returnToHostWhenCarrierSettled()
          resolve(nil)
        case .failure(let error):
          self.captureEnabled = false
          self.cancelCaptureHardStop()
          standbyLog(
            "PressayStandby: capture start failed state=%ld domain=%@ code=%ld err=%@",
            UIApplication.shared.applicationState.rawValue,
            (error as NSError).domain,
            (error as NSError).code,
            error.localizedDescription
          )
          // Still unable to start recording after retrying: The pending facts have become inaccurate. Report UNREADY as the actual status, and proceed with the keyboard operation.
          // Next click will perform a jump and restore, instead of repeated failures; the next time, the system will automatically re-arm in the foreground.
          self.sessionArmed = false
          self.publishStandbyAvailability()
          // The startup timeout does not mean that the CoreAudio working thread has returned; this operation will be invalidated.
          // Queue stop, avoid late arrival success engine continues to occupy the microphone after the user has seen the failure.
          self.stopEngineAsync("capture-start-failed")
          reject("audio_start_failed", PressayAppStrings.text("error.microphone.start"), error)
        }
      }
    }
  }

  /**
   * Maximum single recording duration, in seconds. The source of the information is `SPEECH_FLOW_MAX_RUN_MS` from `@pressay/contracts`;
   * Swift cannot import TS. The file tests/voice/recording.test.ts is verified to be consistent on both sides, and writing additional text on the surface is prohibited.
   */
  static let maxRunSeconds: TimeInterval = TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000

  @objc(confirmAudioCapture:resolver:rejecter:)
  func confirmAudioCapture(
    _ confirmedAtTicks: String?,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    performOnMain {
      guard self.captureEnabled else {
        reject("audio_not_capturing", PressayAppStrings.text("error.microphone.start"), nil)
        return
      }
      // T_speak refers to the later of "confirmation + first compliant PCM": the sample will be added here if it arrives first.
      self.recordingCandidateLock.lock()
      self.captureConfirmed = true
      let savedCandidate = self.recordingCandidate
      self.recordingCandidate.removeAll()
      do { try PressayRecordingStore.shared.appendActive(savedCandidate) }
      catch { self.recordingCandidateLock.unlock(); self.captureEnabled = false; reject("recording_failed", "Recording unavailable", nil); return }
      self.recordingCandidateLock.unlock()
      if self.emittedFirstCompliantPCM {
        if let requestId = PressayRunStore.activeRequestId() {
          self.persistKeyboardPhase(.sustained, requestId: requestId)
        }
      }
      let now = mach_absolute_time()
      let confirmed = confirmedAtTicks.flatMap(UInt64.init) ?? now
      let elapsed = confirmed <= now ? AVAudioTime.seconds(forHostTime: now - confirmed) : 0
      let remaining = PressayCaptureHardStopPolicy.remainingSeconds(
        elapsedSinceConfirm: elapsed,
        maximum: Self.maxRunSeconds
      )
      self.armCaptureHardStop(after: remaining)
      resolve(nil)
    }
  }

  private func armCaptureHardStop(after seconds: TimeInterval) {
    cancelCaptureHardStop()
    captureHardStopRequestId = PressayRunStore.activeRequestId()
    let timer = DispatchSource.makeTimerSource(queue: .main)
    timer.schedule(deadline: .now() + max(0, seconds))
    timer.setEventHandler { [weak self] in self?.reachCaptureHardStop() }
    captureHardStopTimer = timer
    timer.resume()
  }

  private func cancelCaptureHardStop() {
    captureHardStopTimer?.setEventHandler {}
    captureHardStopTimer?.cancel()
    captureHardStopTimer = nil
    captureHardStopRequestId = nil
  }

  /**
   * Reaching the hard limit means the user stops normally, not canceling: immediately shut down the native engine, retaining authorized items.
   * PCM, write "stop tombstone" and let JS handle the existing stop/refine/terminal pipeline.
   */
  private func reachCaptureHardStop() {
    guard captureEnabled else { cancelCaptureHardStop(); return }
    let stoppedAt = mach_absolute_time()
    let requestId = captureHardStopRequestId
    cancelCaptureHardStop()
    captureStoppedAtHostTime = stoppedAt
    captureEnabled = false
    beginVoiceFinalizationTask()
    // This is the privacy boundary; the engine must be truly stopped even in the background, not just dropping samples.
    stopEngineAsync("hard-stop")
    if let requestId, PressayRunStore.activeRequestId() == requestId {
      PressayRunStore.mark(.stop, requestId: requestId, atTicks: stoppedAt)
      emittedKeyboardStops.remove(requestId)
      persistKeyboardPhase(.refining, requestId: requestId)
      emitPendingKeyboardRequest()
    }
    if hasListeners {
      sendEvent(withName: "PressayAudioCaptureTerminal", body: ["reason": "user_stopped"])
    }
  }

  @objc(stopAudioCapture:rejecter:)
  func stopAudioCapture(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    performOnMain {
      self.cancelCaptureHardStop()
      self.completeCaptureDrain()
      let stoppedAt = PressayRunStore.activeRequestId()
        .flatMap { PressayRunStore.read(.stop, requestId: $0)?["atTicks"] as? String }
        .flatMap(UInt64.init) ?? mach_absolute_time()
      self.captureStoppedAtHostTime = stoppedAt
      self.captureEnabled = false
      // First, apply for a limited ending time recognized by the system to ensure that JS can send the stop signal to the server and receive the final state.
      self.beginVoiceFinalizationTask()
      let settle = { [weak self] in
        guard let self else { return }
        if UIApplication.shared.applicationState == .active {
          self.stopEngineAsync("capture-stopped")
        }
        // Background continuous engine: The continuation window runs based on continuous input to maintain the background operation qualification and recording eligibility.
        // The sample is discarded immediately with captureEnabled=false at the handleAudio entry.
      }
      // The sampling block that covers T_stop may still be in the process: We will wait for it to be cut and delivered before sending a response; otherwise, the tail sound will not be recognized in real-time.
      // The engine has stopped or the block has been delivered without any samples in transit.
      let lastBlockEnd = self.lastCaptureBlockEndHostTime
      let emittedAtStop = self.emittedCaptureSamples
      // Milliseconds since the last delivered block's endpoint: A positive value indicates that samples within the authorized interval are still in transit.
      let gapMs = stoppedAt >= lastBlockEnd
        ? AVAudioTime.seconds(forHostTime: stoppedAt - lastBlockEnd) * 1_000
        : -AVAudioTime.seconds(forHostTime: lastBlockEnd - stoppedAt) * 1_000
      let waits = self.engine.isRunning && !self.engineStopQueued && lastBlockEnd < stoppedAt
      standbyLog("PressayStandby: capture stop gapMs=%.1f wait=%d emitted=%ld", gapMs, waits ? 1 : 0, emittedAtStop)
      guard waits else {
        settle()
        resolve(NSNumber(value: self.emittedCaptureSamples))
        return
      }
      self.captureDrainGeneration += 1
      let generation = self.captureDrainGeneration
      let waitStartedAt = mach_absolute_time()
      self.pendingCaptureDrain = { [weak self] in
        settle()
        let emitted = self?.emittedCaptureSamples ?? 0
        standbyLog(
          "PressayStandby: capture drain done waitedMs=%.1f tailSamples=%ld emitted=%ld",
          AVAudioTime.seconds(forHostTime: mach_absolute_time() - waitStartedAt) * 1_000,
          emitted - emittedAtStop,
          emitted
        )
        resolve(NSNumber(value: emitted))
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.captureDrainTimeoutSeconds) { [weak self] in
        guard let self, self.captureDrainGeneration == generation, self.pendingCaptureDrain != nil else { return }
        self.pendingCaptureDrain = nil
        standbyLog("PressayStandby: capture drain timed out")
        settle()
        // Input without final sounds shall not be considered complete recordings: a true rejection will be handled by JS to proceed with recovery or fail the process.
        reject("audio_drain_timeout", PressayAppStrings.text("error.microphone.start"), nil)
      }
    }
  }

  /** The block covering `T_stop` has been delivered (or a new recording has been taken over): the pending stop recording acknowledgment is fulfilled. Only called in the main thread. */
  private func completeCaptureDrain() {
    guard let drained = pendingCaptureDrain else { return }
    pendingCaptureDrain = nil
    drained()
  }

  @objc(finishAudioCapture:rejecter:)
  func finishAudioCapture(resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      self.cancelCaptureHardStop()
      self.completeCaptureDrain()
      self.captureEnabled = false
      self.captureStoppedAtHostTime = 0
      self.settleRunSurface()
      self.endVoiceFinalizationTask()
      resolve(nil)
    }
  }

  /** Surface handling after termination of run: disconnecting the microphone and returning to zero sampling; the system microphone indication follows only the actual audio recording. */
  private func settleRunSurface() {
    stopEngineAsync("run-settled")
    // PiP Retention: It is the source of eligibility for the next in-situ recording. It does not sample or record videos.
    pictureInPicture.update(.standby)
  }

  @objc private func applicationDidBecomeActive() {
    standbyLog("PressayStandby: application did become active")
    // Return from "Settings": The guide window should be closed first, and the carrier can be rebuilt.
    // The small window itself may also cause the system to report an "return to foreground" error: It doesn't count as a return unless it has left the previous state; otherwise, the guidance is immediately dismissed and the top layer is applied.
    standbyLog("PressayStandby: guide departing=%d running=%d active=%d", settingsGuideDeparting ? 1 : 0, settingsGuide.isRunning ? 1 : 0, settingsGuide.isActive ? 1 : 0)
    if !settingsGuideDeparting { settingsGuide.stop() }
    // Back to the foreground to clean the instant directory: the state has not been consumed for more than 10 minutes, or the run has been created for more than 12 hours.
    PressayRunStore.sweep()
    let activeRequestId = PressayRunStore.activeRequestId()
    if let activeRequestId {
      // phase.json=Preparing is the atomic claim that the host app has taken over the request, prior to handing it over to JS for writing:
      // The keyboard stops jumping to reconfirmation, waiting for JS to start.
      claimKeyboardWakeRequest(activeRequestId)
    }
    finishPendingMicrophonePermissionIfPossible()
    endStandbyGraceTask()
    if !captureEnabled, audioEngineIsReady { stopEngineAsync("became-active-idle") }
    armPictureInPictureIfNeeded()
    // The first thing to do in the foreground: consume the keyboard and start recording immediately.
    emitPendingKeyboardRequest()
    armStandbySession()
  }

  @objc private func applicationDidEnterBackground() {
    settingsGuideDeparting = false
    // After the process is suspended, Darwin notifies that no more deliveries will be sent, and the keyboard will correctly transition to UNREADY.
    // The system grants a limited amount of background time for finalizing pending cross-process transactions.
    guard standbyGraceTask == .invalid, sessionArmed else { return }
    standbyGraceTask = UIApplication.shared.beginBackgroundTask(withName: "PressayStandbyGrace") { [weak self] in
      self?.endStandbyGraceTask()
    }
  }

  private func endStandbyGraceTask() {
    guard standbyGraceTask != .invalid else { return }
    let task = standbyGraceTask
    standbyGraceTask = .invalid
    UIApplication.shared.endBackgroundTask(task)
  }

  private func resolveMicrophonePermissionWhenActive(
    _ granted: Bool,
    resolve: @escaping RCTPromiseResolveBlock
  ) {
    performOnMain {
      if UIApplication.shared.applicationState == .active {
        resolve(granted)
        return
      }
      self.pendingMicrophonePermissionResult = (granted, resolve)
    }
  }

  private func finishPendingMicrophonePermissionIfPossible() {
    guard
      UIApplication.shared.applicationState == .active,
      let pending = pendingMicrophonePermissionResult
    else { return }
    pendingMicrophonePermissionResult = nil
    pending.resolve(pending.granted)
  }

  @objc private func audioSessionInterrupted(_ notification: Notification) {
    guard
      let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: rawType)
    else { return }
    standbyLog("PressayStandby: session interruption %@", type == .began ? "began" : "ended")
    if type == .began {
      performOnMain {
        self.audioSessionIsInterrupted = true
        self.publishStandbyAvailability()
        self.audioRestartWorkItem?.cancel()
        self.audioRestartWorkItem = nil
        // The ongoing oral narration will resume after the interruption using the existing retry strategy; the standby session will be taken back by the system.
        // The heartbeat becomes distorted immediately, and the keyboard displays “UNREADY”. The process will resume after an interruption occurs, or when the next foreground operation is completed.
        self.stopEngineAsync("interruption-began")
      }
      return
    }
    performOnMain {
      self.audioSessionIsInterrupted = false
      if self.captureEnabled {
        self.restartAudioAfterSystemInterruption()
      } else {
        self.armStandbySession()
      }
    }
  }

  @objc private func audioMediaServicesWereReset() {
    performOnMain {
      let shouldRestart = self.captureEnabled
      self.audioOperationGeneration += 1
      standbyLog("PressayStandby: engine reset by media services gen=%ld", self.audioOperationGeneration)
      self.audioControlQueue.async { [weak self] in
        guard let self else { return }
        if self.engine.inputNode.engine != nil { self.engine.inputNode.removeTap(onBus: 0) }
        self.engine.stop()
        self.converter = nil
        self.engine = AVAudioEngine()
        DispatchQueue.main.async {
          if shouldRestart {
            self.restartAudioAfterSystemInterruption()
          } else {
            self.armStandbySession()
          }
        }
      }
    }
  }

  private func restartAudioAfterSystemInterruption(attempt: Int = 0) {
    guard captureEnabled else { return }
    audioRestartWorkItem?.cancel()
    audioRestartWorkItem = nil
    startEngineAsync { result in
      switch result {
      case .success:
        self.startKeyboardControlTimer()
        self.publishKeyboardServiceHeartbeat(force: true)
      case .failure:
        guard attempt < 3 else {
          // Irreversible audio capture failure: Immediately force termination of the current run, without any false listening.
          self.stopActiveRunFromSystem()
          return
        }
        let work = DispatchWorkItem { [weak self] in
          self?.restartAudioAfterSystemInterruption(attempt: attempt + 1)
        }
        self.audioRestartWorkItem = work
        DispatchQueue.main.asyncAfter(
          deadline: .now() + 0.4 * Double(attempt + 1),
          execute: work
        )
      }
    }
  }

  /**
   * Standby Rebuild: Configure and activate the mixed recording session in the foreground each time, then keep it active but with zero samples.
   * No switches, no leases, no user rituals required; failures are reported as UNREADY.
   */
  private func armStandbySession() {
    guard microphonePermissionGranted else {
      sessionArmed = false
      publishStandbyAvailability()
      return
    }
    #if targetEnvironment(simulator)
      if ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA"] == "1" {
        sessionArmed = true
        publishStandbyAvailability()
        startKeyboardControlTimer()
        return
      }
    #endif
    audioControlQueue.async { [weak self] in
      guard let self else { return }
      let result = Result { try self.configureAndActivateSession() }
      DispatchQueue.main.async {
        switch result {
        case .success:
          standbyLog("PressayStandby: armed ok state=%ld", UIApplication.shared.applicationState.rawValue)
          self.sessionArmed = true
          self.audioSessionIsInterrupted = false
          self.defaults.set(0, forKey: "voice_standby_recovery_requested_at")
          self.publishStandbyAvailability()
          self.publishKeyboardServiceHeartbeat(force: true)
          self.startKeyboardControlTimer()
        case .failure(let error):
          standbyLog("PressayStandby: arm failed %@", error.localizedDescription)
          self.sessionArmed = false
          self.publishStandbyAvailability()
        }
      }
    }
  }

  /**
   * Can recording start now: iOS only allows microphone activation during the foreground period (background with a grace period is denoted as 'what')
   * Rejection, real device confirmation); the engine is running (audio capture or continuation window), it can be done at any time.
   */
  private var captureCapableNow: Bool {
    audioEngineIsReady
      || UIApplication.shared.applicationState == .active
      || pictureInPicture.isActive
  }

  /**
   * Launch PiP on the front end: AVKit only accepts launch requests when the scene is set to foregroundActive.
   * And it is required that the source view be displayed in a visible window. Once active, PiP ensures that the host app remains FGActive.
   * Keyboard click to start recording without navigating to another page.
   */
  private func armPictureInPictureIfNeeded(then settled: (() -> Void)? = nil) {
    guard microphonePermissionGranted, !pictureInPicture.isActive, !settingsGuide.isRunning else {
      settled?()
      return
    }
    // When the keyboard is not fully accessible, the host app cannot be reached, and the carrier is unavailable. This is also the stage when users need to repeatedly set it up.
    // A picture-in-picture feature that is established and set up simultaneously with the system's guidance.
    guard UIInputViewController().hasFullAccess else {
      standbyLog("PressayStandby: pip arm skipped without full access")
      settled?()
      return
    }
    pictureInPicture.update(.standby)
    pictureInPicture.start { [weak self] result in
      guard let self else { return }
      if case .failure(let error) = result {
        standbyLog("PressayStandby: pip arm failed %@", error.localizedDescription)
      } else {
        standbyLog("PressayStandby: pip armed")
      }
      self.publishStandbyAvailability()
      self.publishKeyboardServiceHeartbeat(force: true)
      self.startKeyboardControlTimer()
      settled?()
    }
  }

  /** The cold start of PiP usually takes 0.5 to 1.5 seconds; if this time limit is exceeded, it will not wait any longer, and the return journey cannot be delayed in the foreground. */
  private static let carrierSettleLimitSeconds: TimeInterval = 2

  /**
   * The return journey only occurs after the PiP is established (Establish PiP → Confirm recording start → Leave foreground).
   *
   * When in normal mode, the PiP appears before the recording starts. In this case, it can be skipped directly. In cold start situations, the recording often starts before the PiP appears. In such cases, once
   * After leaving the foreground, the PiP cannot be established again (AVKit only accepts foreground startup). The next click will have to be performed an additional time—this is exactly the situation.
   * The difference between Typeless, which is done in one go, and Pressay, which requires three key operations. Even if the setup fails or times out, it will still abort: the recording is already in progress.
   * A lack of qualification is only manifested as an additional click next time, and it is not possible to keep the user in the host app.
   */
  private func returnToHostWhenCarrierSettled() {
    guard PressayHostReturn.hasPendingHost,
          !pictureInPicture.isActive,
          UIApplication.shared.applicationState == .active else {
      PressayHostReturn.returnToHostIfRequested { opened in self.publishKeyboardHandoff(returned: opened) }
      return
    }
    var returned = false
    let returnOnce = {
      guard !returned else { return }
      returned = true
      PressayHostReturn.returnToHostIfRequested { opened in self.publishKeyboardHandoff(returned: opened) }
    }
    armPictureInPictureIfNeeded(then: returnOnce)
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.carrierSettleLimitSeconds, execute: returnOnce)
  }

  /**
   * Return result to interface: Navigation succeeded, but only the brand page was displayed during the transition; scheme failed to return.
   * Only when the host identity is not readable, will the interface switch to a sliding back guidance. Only here is known whether the return journey has actually occurred.
   */
  private func publishKeyboardHandoff(returned: Bool) {
    standbyLog("PressayStandby: handoff returned=%d", returned ? 1 : 0)
    guard hasListeners else { return }
    var body: [String: Any] = ["returned": returned]
    if let requestId = PressayRunStore.activeRequestId() { body["requestId"] = requestId }
    sendEvent(withName: "PressayKeyboardHandoff", body: body)
  }

  /**
   * One of the factual sources for the keyboard READY status: the active flag with a second-level heartbeat. If there is any distortion, it is marked as UNREADY.
   *
   * PiP eligibility is released separately: `keyboard_service_active` will also be true when the host app is in the foreground, and the keyboard
   * Appears only in other hosts; the true value of "frontend but no PiP" will remain after the app goes to the background.
   * Heartbeat cycle, causing the keyboard to misjudge READY and delay the start to a dry wait. The keyboard follows `standby_pip_active`.
   * Decide whether to record in place or jump to.
   */
  private func publishStandbyAvailability() {
    let available = sessionArmed
      && !audioSessionIsInterrupted
      && microphonePermissionGranted
      && captureCapableNow
    defaults.set(available, forKey: "keyboard_service_active")
    defaults.set(pictureInPicture.isActive, forKey: "standby_pip_active")
    if !available { defaults.set(0, forKey: "keyboard_service_heartbeat_at") }
    defaults.synchronize()
  }

  @objc(completeKeyboardVoiceRequest:text:error:metadataJson:resolver:rejecter:)
  func completeKeyboardVoiceRequest(_ requestId: String, text: String, error: String?, metadataJson: String?, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    performOnMain {
      // Terminal metadata is handed over to the keyboard with the results: The historical lines are written into one's own log by the keyboard at the exit point.
      let metadata = metadataJson.flatMap { $0.data(using: .utf8) }
        .flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
      let completionDecision = PressayKeyboardRunCompletionPolicy.decision(
        cancelMarkerExists: PressayRunStore.exists(.cancel, requestId: requestId)
      )
      if completionDecision == .discardCancelled {
        // Secure transition / User cancel has already been persisted in control markers: The actual result cannot be stored even in an instant.
        PressayRunStore.remove(.live, requestId: requestId)
        self.persistKeyboardPhase(.idle, requestId: requestId)
      } else {
        // result.json = {text, error, metadata}; Only when fsync+rename is successful can the final state be declared.
        guard self.writeRunResult(requestId: requestId, text: text, error: error, metadata: metadata) else {
          reject("run_result_write_failed", "run_result_write_failed", nil)
          return
        }
        let terminalPhase: PressayRunPhase = error != nil ? .failed : text.isEmpty ? .idle : .succeeded
        self.persistKeyboardPhase(terminalPhase, requestId: requestId)
      }
      // The directory is retained until it is actually consumed by the keyboard and then deleted by it; the host app and keyboard process may be
      // If the app is rebuilt during the round-trip period, deleting it prematurely will cause the generated text to be permanently lost.
      // Canceling the monument without a result still counts as ongoing. The marker must be left in place until it is cleaned; otherwise, the cancelation will be re-rolled every second.
      if PressayKeyboardRunCompletionPolicy.clearsEmittedControls(completionDecision) {
        self.emittedKeyboardStarts.remove(requestId)
        self.emittedKeyboardCommits.remove(requestId)
        self.emittedKeyboardStops.remove(requestId)
        self.emittedKeyboardCancels.remove(requestId)
      }
      self.settleRunSurface()
      self.endVoiceFinalizationTask()
      if completionDecision == .writeResult {
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("ai.pressay.keyboard.result" as CFString), nil, nil, true)
      }
      resolve(nil)
    }
  }

  @objc(completeKeyboardQuotaNoticeAck:resolver:rejecter:)
  func completeKeyboardQuotaNoticeAck(_ commandId: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let command = PressayQuotaNoticeAckStore.read(),
          command["commandId"] as? String == commandId,
          command["ownerId"] as? String == PressayStore.ownerId() else { resolve(nil); return }
    PressayQuotaNoticeAckStore.remove(commandId: commandId)
    if emittedQuotaNoticeAckId == commandId { emittedQuotaNoticeAckId = nil }
    resolve(nil)
  }

  @objc(presentKeyboardQuotaNotice:resolver:rejecter:)
  func presentKeyboardQuotaNotice(_ commandJson: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard defaults.bool(forKey: "keyboard_visible"),
          let data = commandJson.data(using: .utf8),
          var command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          command["action"] as? String == "present-quota-notice",
          let requestId = command["requestId"] as? String,
          defaults.string(forKey: "keyboard_quota_notice_request_id") == requestId,
          let ownerId = command["ownerId"] as? String,
          ownerId == PressayStore.ownerId() else { resolve(nil); return }
    command["hostSessionGeneration"] = defaults.integer(forKey: "keyboard_host_session_generation")
    if PressayQuotaNoticeStore.write(command) {
      CFNotificationCenterPostNotification(
        CFNotificationCenterGetDarwinNotifyCenter(),
        CFNotificationName("ai.pressay.keyboard.quota-notice" as CFString),
        nil,
        nil,
        true
      )
    }
    resolve(nil)
  }

  @discardableResult
  private func writeRunResult(requestId: String, text: String, error: String?, metadata: [String: Any]?) -> Bool {
    let errorValue: Any = error.map { $0 as Any } ?? NSNull()
    let metadataValue: Any = metadata.map { $0 as Any } ?? NSNull()
    guard PressayRunStore.write(
      .result,
      requestId: requestId,
      object: ["text": text, "error": errorValue, "metadata": metadataValue]
    ) else { return false }
    PressayRunStore.remove(.live, requestId: requestId)
    return true
  }

  @objc(updateKeyboardVoiceRequest:phase:serverRunId:resolver:rejecter:)
  func updateKeyboardVoiceRequest(_ requestId: String, phase: String, serverRunId: String?, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let runPhase = PressayRunPhase(rawValue: phase) else { resolve(nil); return }
    performOnMain {
      PressayRunStore.writePhase(runPhase.rawValue, requestId: requestId, serverRunId: serverRunId)
      switch runPhase {
      case .preparing:
        self.pictureInPicture.update(.connecting)
      case .sustained:
        self.pictureInPicture.update(.sustained)
      case .refining:
        self.pictureInPicture.update(.refining)
      case .idle, .succeeded, .failed:
        self.settleRunSurface()
      }
      resolve(nil)
    }
  }

  @objc(updateKeyboardVoiceTiming:remainingMs:resolver:rejecter:)
  func updateKeyboardVoiceTiming(_ requestId: String, remainingMs: NSNumber, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      guard requestId == PressayRunStore.activeRequestId() else { resolve(nil); return }
      let value = remainingMs.int64Value
      guard value > 0, value <= PressaySpeechTiming.maxRunMs - PressaySpeechTiming.warningAtMs else {
        resolve(nil)
        return
      }
      let phase = PressayRunStore.phase(requestId: requestId).flatMap(PressayRunPhase.init(rawValue:)) ?? .sustained
      PressayRunStore.writePhase(phase.rawValue, requestId: requestId, remainingMs: value)
      resolve(nil)
    }
  }

  /**
   * Real-time relay: Write {liveText, partialText} into live.json in the run directory.
   * The keyboard editing area renders frozen sentences (main text color) and unfrozen transcripts (secondary text color) accordingly.
   */
  @objc(updateKeyboardVoiceLive:payload:resolver:rejecter:)
  func updateKeyboardVoiceLive(_ requestId: String, payload: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    // The finalized run no longer writes live:result.json; after writing it, live.json cannot be revived.
    // cancel/abort and result go through the same gate (completeKeyboardVoiceRequest):
    // After secure transition or cancellation, the text should not be further recorded; any hits will be cleared immediately.
    // The host app may be killed, so cleanup cannot depend on the normal teardown path.
    if PressayKeyboardLiveWritePolicy.allowsWrite(
      resultExists: PressayRunStore.exists(.result, requestId: requestId),
      cancelExists: PressayRunStore.exists(.cancel, requestId: requestId),
      abortExists: PressayRunStore.exists(.abort, requestId: requestId)
    ) {
      PressayStore.writeAtomic(payload, to: PressayRunStore.url(.live, requestId: requestId), protect: true)
    } else {
      PressayRunStore.remove(.live, requestId: requestId)
    }
    resolve(nil)
  }

  // MARK: Website login
  //
  // The native component only handles two things in system interactions: retrieving the PKCE secret, opening the system authorization page, and returning it to its original state.
  // Backtracking comparison, ticket exchange, and session logging are all handled in JS (services/browser-login.ts).

  @objc(createOAuthSecrets:rejecter:)
  func createOAuthSecrets(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      let proof = try BrowserSignInSecrets.make()
      resolve(["verifier": proof.verifier, "challenge": proof.challenge, "flowId": proof.flowId])
    } catch {
      reject("oauth_secrets_unavailable", "secure random unavailable", error)
    }
  }

  /** When the user closes the authorization page, resolve(nil); when the system refuses to open, reject. */
  @objc(openBrowserSignIn:callbackScheme:resolver:rejecter:)
  func openBrowserSignIn(_ url: String, callbackScheme: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let target = URL(string: url) else {
      reject("browser_sign_in_failed", "invalid authorization url", nil)
      return
    }
    performOnMain {
      self.browserSignIn.start(url: target, callbackScheme: callbackScheme) { result in
        switch result {
        case .success(let callback): resolve(callback)
        case .failure(let error): reject("browser_sign_in_failed", "browser sign-in unavailable", error)
        }
      }
    }
  }

  @objc(countWords:resolver:rejecter:)
  func countWords(_ text: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) { resolve(PressayWordCount.count(text)) }

  @objc(copyText:resolver:rejecter:)
  func copyText(_ text: String, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    performOnMain {
      UIPasteboard.general.string = text
      resolve(nil)
    }
  }

  @objc(shareText:text:resolver:rejecter:)
  func shareText(_ title: String, text: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let controller = RCTPresentedViewController() else { resolve(nil); return }
      controller.present(UIActivityViewController(activityItems: [text], applicationActivities: nil), animated: true) { resolve(nil) }
    }
  }

  private var isKeyboardServiceActive: Bool {
    // The host app only displays real pending facts; the keyboard extension still determines based on a fresh heartbeat.
    // Can we start in place?
    sessionArmed && !audioSessionIsInterrupted && microphonePermissionGranted && captureCapableNow
  }

  private var microphonePermissionGranted: Bool {
    if #available(iOS 17.0, *) {
      return AVAudioApplication.shared.recordPermission == .granted
    }
    return AVAudioSession.sharedInstance().recordPermission == .granted
  }

  private var audioEngineIsReady: Bool {
    #if targetEnvironment(simulator)
      if simulatorAudioFixtureActive { return true }
    #endif
    return engine.isRunning
  }

  private func performOnMain(_ work: @escaping () -> Void) {
    if Thread.isMainThread {
      work()
    } else {
      DispatchQueue.main.async(execute: work)
    }
  }

  /**
   * Standby Session: Activated only, no sampling. playAndRecord + mixWithOthers does not interrupt the user's current activity.
   * Playing music or podcasts; defaultToSpeaker prevents other apps from taking over the speaker sound when headphones are not in use.
   * Bluetooth HFP will retain the external microphone selected by the user. The session remains active after activation.
   * This is the only legitimate condition for triggering background recording via keyboard; the input engine only operates within the authorized range.
   */
  private func configureAndActivateSession() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(
      .playAndRecord,
      mode: .default,
      options: [.mixWithOthers, .allowBluetooth, .defaultToSpeaker]
    )
    #if targetEnvironment(simulator)
      guard !(session.availableInputs ?? []).isEmpty else {
        // Exist only in simulator builds, not delivered with the App Store: Keep the English diagnostic, not included in the three-language glossary.
        throw NSError(domain: "PressayAudio", code: 6, userInfo: [NSLocalizedDescriptionKey: "Simulator has no microphone input"])
      }
    #endif
    try? session.setPreferredSampleRate(16_000)
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
    try session.setPreferredIOBufferDuration(0.08)
    try session.setActive(true, options: [])
  }

  private func startEngineIfNeeded() throws {
    if audioEngineIsReady { return }
    #if targetEnvironment(simulator)
      if ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA"] == "1" {
        // This path never emits PCM. It exists only in a Simulator-only binary so UI
        // and lifecycle tests are deterministic when host CoreAudio is absent.
        simulatorAudioFixtureActive = true
        return
      }
    #endif
    // When the standby session is activated and remains active, it cannot be set active again: setActive:
    // iOS rejects activating recording sessions in the background. Repeated attempts to activate will turn legitimate background recording attempts into failures.
    if !sessionArmed {
      try configureAndActivateSession()
    }
    let input = engine.inputNode
    // Do not enable system voice processing (ios, same as Typeless): It switches the conversation to VoiceChat, and the automatic gain will amplify the soft sound into a waveform fluctuation.
    let inputFormat = input.inputFormat(forBus: 0)
    standbyLog(
      "PressayStandby: engine start armed=%d rate=%.0f ch=%u",
      sessionArmed ? 1 : 0,
      inputFormat.sampleRate,
      inputFormat.channelCount
    )
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      throw NSError(domain: "PressayAudio", code: 7, userInfo: [NSLocalizedDescriptionKey: PressayAppStrings.text("error.microphone.route_unavailable")])
    }
    guard let targetFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
          let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
      throw NSError(domain: "PressayAudio", code: 1, userInfo: [NSLocalizedDescriptionKey: PressayAppStrings.text("error.microphone.format_unsupported")])
    }
    self.converter = converter
    input.removeTap(onBus: 0)
    // 2048 frames take approximately 43ms with a common 48kHz input. This is still below the 64ms upper limit for the first frame, while also reducing the time required.
    // React Native bridge event frequency: Avoid using scheduling overhead to occupy the main thread during continuous recording.
    // Record only the first sound capture block each time the engine is started: distinguish between "the engine is running but no sound is produced" and "sound is produced but not recognized".
    var firstTapLogged = false
    input.installTap(onBus: 0, bufferSize: 2048, format: inputFormat) { [weak self] buffer, time in
      if !firstTapLogged {
        firstTapLogged = true
        standbyLog("PressayStandby: first tap buffer frames=%u", buffer.frameLength)
      }
      self?.handleAudio(buffer, capturedAt: time, targetFormat: targetFormat)
    }
    engine.prepare()
    do {
      try engine.start()
    } catch {
      // CoreAudio may lose its input capability ('what'). The process is still running in the background at this time.
      // Perform a complete cycle of deactivation → reconfiguration → activation → restart; if still failed, escalate to the upper level for proper degradation.
      standbyLog(
        "PressayStandby: engine start retry after %@",
        error.localizedDescription
      )
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      try configureAndActivateSession()
      try engine.start()
    }
  }

  /** CoreAudio may synchronously wait for a broken route. Never let it freeze RN/UI. */
  private func startEngineAsync(_ completion: @escaping (Result<Void, Error>) -> Void) {
    audioOperationGeneration += 1
    engineStopQueued = false
    let generation = audioOperationGeneration
    audioStartsInFlight.insert(generation)
    audioControlQueue.async { [weak self] in
      guard let self else { return }
      let result = Result { try self.startEngineIfNeeded() }
      DispatchQueue.main.async {
        guard self.audioStartsInFlight.remove(generation) != nil else {
          return
        }
        guard generation == self.audioOperationGeneration else {
          standbyLog(
            "PressayStandby: engine start cancelled gen=%ld current=%ld",
            generation,
            self.audioOperationGeneration
          )
          completion(.failure(NSError(domain: "PressayAudio", code: 3, userInfo: [NSLocalizedDescriptionKey: PressayAppStrings.text("error.microphone.start_cancelled")])))
          return
        }
        completion(result)
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      guard let self, self.audioStartsInFlight.remove(generation) != nil else { return }
      if self.audioOperationGeneration == generation { self.audioOperationGeneration += 1 }
      standbyLog("PressayStandby: engine start timed out gen=%ld", generation)
      completion(.failure(NSError(domain: "PressayAudio", code: 4, userInfo: [NSLocalizedDescriptionKey: PressayAppStrings.text("error.microphone.start_timeout")])))
    }
  }

  private func handleAudio(_ buffer: AVAudioPCMBuffer, capturedAt time: AVAudioTime, targetFormat: AVAudioFormat) {
    // The real-time audio thread only performs the cutting and conversion required by the current key press. Heartbeat, control mailbox, and
    // UserDefaults synchronization is handled by a 1s timer on the main thread to prevent I/O operations from disrupting the stability of the recording.
    guard (captureEnabled || captureStoppedAtHostTime > 0), let converter else { return }
    #if DEBUG
      let buffer = acceptanceMicrophone.substitute(for: buffer, press: capturePressedAtHostTime) ?? buffer
    #endif
    let ratio = targetFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
    guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
    var consumed = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      if consumed { status.pointee = .noDataNow; return nil }
      consumed = true
      status.pointee = .haveData
      return buffer
    }
    guard error == nil, output.frameLength > 0, let pointer = output.int16ChannelData?.pointee else { return }
    let sampleCount = Int(output.frameLength)
    let blockDuration = AVAudioTime.hostTime(forSeconds: Double(sampleCount) / targetFormat.sampleRate)
    let blockStart = time.isHostTimeValid ? time.hostTime : mach_absolute_time() - blockDuration
    let blockEnd = blockStart + blockDuration
    lastCaptureBlockEndHostTime = blockEnd
    var firstSample = 0
    var sampleEnd = sampleCount
    if capturePressedAtHostTime > blockStart {
      let seconds = AVAudioTime.seconds(forHostTime: capturePressedAtHostTime - blockStart)
      firstSample = max(0, min(sampleCount, Int(ceil(seconds * targetFormat.sampleRate))))
    }
    if captureStoppedAtHostTime > 0, captureStoppedAtHostTime < blockEnd {
      if captureStoppedAtHostTime <= blockStart { sampleEnd = 0 }
      else {
        let seconds = AVAudioTime.seconds(forHostTime: captureStoppedAtHostTime - blockStart)
        sampleEnd = max(0, min(sampleCount, Int(floor(seconds * targetFormat.sampleRate))))
      }
    }
    guard sampleEnd > firstSample else {
      if captureStoppedAtHostTime > 0, blockStart >= captureStoppedAtHostTime {
        captureStoppedAtHostTime = 0
        DispatchQueue.main.async { [weak self] in self?.completeCaptureDrain() }
      }
      return
    }
    // The volume level during listening is controlled by the keyboard: Only 40 milliseconds at the end of this block, the same formula as in Android;
    // Only the latest small portion is shown. A slight sound at the beginning of the block, such as a screen pointer click, will not be displayed (the same as when Typeless selects the latest block).
    if blockEnd >= levelPostedAtHostTime &+ Self.levelIntervalHostTicks {
      levelPostedAtHostTime = blockEnd
      let tailStart = max(firstSample, sampleEnd - Int(targetFormat.sampleRate * Self.levelTailSeconds))
      var sumSquares = 0.0
      for index in tailStart ..< sampleEnd {
        let sample = Double(pointer[index]) / 32_767
        sumSquares += sample * sample
      }
      PressayLevelSignal.post(PressayLevelSignal.level(meanSquare: sumSquares / Double(sampleEnd - tailStart)))
    }
    let data = Data(
      bytes: pointer.advanced(by: firstSample),
      count: (sampleEnd - firstSample) * MemoryLayout<Int16>.size
    )
    recordingCandidateLock.lock()
    do {
      if captureConfirmed { try PressayRecordingStore.shared.appendActive(data) }
      else if recordingCandidate.count + data.count <= 320000 { recordingCandidate.append(data) }
      recordingCandidateLock.unlock()
    } catch {
      recordingCandidateLock.unlock()
      captureEnabled = false
      DispatchQueue.main.async { [weak self] in self?.sendEvent(withName: "PressayAudioCaptureTerminal", body: ["reason": "recording_failed"]) }
    }
    // Provider audio remains independent of the complete local Ogg stream.
    let base64 = data.base64EncodedString()
    let emittedSamples = sampleEnd - firstSample
    DispatchQueue.main.async { [weak self] in
      guard let self, self.hasListeners else { return }
      self.emittedCaptureSamples += emittedSamples
      if !self.emittedFirstCompliantPCM {
        self.emittedFirstCompliantPCM = true
        standbyLog("PressayStandby: first compliant pcm confirmed=%d", self.captureConfirmed ? 1 : 0)
        // Unconfirmed candidates are not run: The samples are processed first, and only facts are recorded. The sustained process will be completed by confirmAudioCapture.
        if self.captureConfirmed {
          if let requestId = PressayRunStore.activeRequestId() {
            self.persistKeyboardPhase(.sustained, requestId: requestId)
          }
        }
      }
      self.sendEvent(withName: "PressayAudioChunk", body: ["base64": base64])
    }
    if captureStoppedAtHostTime > 0, blockEnd >= captureStoppedAtHostTime {
      captureStoppedAtHostTime = 0
      // After the sample event above: The footer has been sent when the receipt arrives in JS.
      DispatchQueue.main.async { [weak self] in self?.completeCaptureDrain() }
    }
  }

  private func stopEngine() {
    #if targetEnvironment(simulator)
      if simulatorAudioFixtureActive {
        simulatorAudioFixtureActive = false
        converter = nil
        return
      }
    #endif
    if engine.inputNode.engine != nil { engine.inputNode.removeTap(onBus: 0) }
    engine.stop()
    converter = nil
    // Session remains active: This is a valid prerequisite for the next background recording. The system microphone will stop after the engine is turned off.
    // The indication disappears, with zero sampling during the idle period; standby status is only reclaimed in case of interruption or privilege revocation.
  }

  /** `reason` Only during development phase diagnostics: When the recording process is stopped and canceled, the log can identify which path interrupted it. */
  private func stopEngineAsync(_ reason: String) {
    audioOperationGeneration += 1
    engineStopQueued = true
    standbyLog("PressayStandby: engine stop reason=%@ gen=%ld", reason, audioOperationGeneration)
    audioControlQueue.async { [weak self] in self?.stopEngine() }
  }

  /**
   * `start` No phase is performed before the first delivery; the host app will first perform the persistence phase once it takes over.
   * At cold start, a request with a phase but no result can only come from a process that has already terminated.
   * The original PCM does not persistently store data, so such requests cannot be replayed as a new recording without a header.
   * Start cleaning the instant directory simultaneously.
   */
  private func failInterruptedKeyboardRequestIfNeeded() {
    PressayRunStore.sweep()
    for requestId in PressayRunStore.allRequestIds()
      where PressayRunStore.exists(.request, requestId: requestId)
      && !PressayRunStore.exists(.result, requestId: requestId)
      && PressayRunStore.phase(requestId: requestId) != nil {
      if writeRunResult(requestId: requestId, text: "", error: nil, metadata: nil) {
        persistKeyboardPhase(.failed, requestId: requestId)
      }
    }
  }

  private func emitPendingKeyboardRequest() {
    // The directory is the source of facts: the ongoing run = there is request.json but no result.json in the directory.
    guard let requestId = PressayRunStore.activeRequestId(),
          var request = PressayRunStore.read(.request, requestId: requestId) else { return }
    let owner = request["ownerId"] as? String
    #if targetEnvironment(simulator)
      let fixture = requestId == "qa-pending-request" && owner == "offline-qa-user"
        && ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA"] == "1"
    #else
      let fixture = false
    #endif
    guard let owner, fixture || (owner == PressayStore.authSnapshot()?.ownerId && PressayStore.hasDataSendingConsent(ownerId: owner)) else {
      let wasEmitted = emittedKeyboardStarts.contains(requestId)
      discardAbandonedKeyboardRun(requestId)
      if wasEmitted && keyboardRequestListening {
        sendEvent(withName: "PressayKeyboardVoiceRequest", body: ["action": "cancel", "requestId": requestId])
      }
      return
    }
    // The App has already been active and will no longer receive didBecomeActive; it is prompted by Darwin.
    // Also, claim the resource before preparing for the JS listener. Regular background processes cannot claim the resource; they must not do so.
    // Otherwise, the keyboard assumes control and stops the redirection confirmation.
    if captureCapableNow { claimKeyboardWakeRequest(requestId) }
    guard keyboardRequestListening else { return }
    if !processDidServeKeyboardRun {
      processDidServeKeyboardRun = true
      // Process just started: Any runs that have been advanced but have not resulted in any output will die along with the previous process—sound collection.
      // Conversations and engines do not survive across processes. Keeping them would only result in a false listening experience in a new process (on the actual device).
      // Empirical evidence: After killing the host app, it reopens with a direct slide back to the boot screen. iOS requires that the disconnection must be concluded.
      if let phase = PressayRunStore.phase(requestId: requestId), phase != PressayRunPhase.preparing.rawValue {
        standbyLog("PressayStandby: discarding run %@ orphaned in phase %@", requestId, phase)
        discardAbandonedKeyboardRun(requestId)
        return
      }
    }
    if isAbandonedKeyboardRun(requestId) {
      // There are already the same guards on the keyboard side, but when they are missing on the host app side, the outdated run will be consumed every time it starts.
      // Based on this, a voice conversation is established and the interface is routed to a slide-back guide—the reinstallation will not be lost.
      // App Group data does not clear upon reinstallation (verified on real devices).
      standbyLog("PressayStandby: discarding abandoned run %@", requestId)
      discardAbandonedKeyboardRun(requestId)
      return
    }
    // The runs that have produced results will not appear in activeRequestId (which contains result.json), therefore they will not be included
    // After the app restarts, it is treated as a new request for replay; `emittedKeyboardStarts` is only valid within the process.
    let alreadyCompleted = PressayRunStore.exists(.result, requestId: requestId)
    // After the keyboard is canceled or the system is terminated, only cancellation delivery remains. Real device verification: After cancellation, the recording will still be completed as usual.
    // The control timer restarts this run repeatedly per second, and the host app fails to record once per second on the brand page.
    let tombstoned = PressayRunStore.exists(.cancel, requestId: requestId)
      || PressayRunStore.exists(.abort, requestId: requestId)
    if PressayKeyboardStartEmissionPolicy.mayEmitStart(
      alreadyEmitted: emittedKeyboardStarts.contains(requestId),
      completed: alreadyCompleted,
      tombstoned: tombstoned
    ) {
      // iOS only allows audio capture when the app is in the foreground: Any start requests received in the background will be delayed and will not fail here.
      // The keyboard jump will bring the app to the foreground, and the didBecomeActive method will handle this request later.
      if captureCapableNow {
        emittedKeyboardStarts.insert(requestId)
        persistKeyboardPhase(.preparing, requestId: requestId)
        // The `action` of the event is a control action (start/commit/stop/cancel); it runs its own mode (dictation/command)
        // Transfer the frozen selection from request.json to `runMode`/`selection`. If it is missing, do not include it.
        request["runMode"] = request.removeValue(forKey: "mode")
        request["action"] = "start"
        request["requestId"] = requestId
        if request["runMode"] == nil { request.removeValue(forKey: "runMode") }
        // Whether the host is the host app is determined by this interface: if yes, then neither the brand page nor the slide-back guidance will be displayed.
        request["hostKind"] = PressayHostReturn.hostKind
        standbyLog("PressayStandby: emit start %@ gen=%ld", requestId, audioOperationGeneration)
        sendEvent(withName: "PressayKeyboardVoiceRequest", body: request)
      } else {
        standbyLog("PressayStandby: deferring start until foreground")
      }
    }
    if let commit = PressayRunStore.read(.commit, requestId: requestId),
       !emittedKeyboardCommits.contains(requestId) {
      emittedKeyboardCommits.insert(requestId)
      var body: [String: Any] = [
        "action": "commit", "requestId": requestId,
        "confirmedAtTicks": (commit["atTicks"] as? String) ?? "0",
      ]
      body["ownerId"] = owner
      // The target language for running is determined to be `T_confirm` (or runs): It is passed directly to JS as is, without this field, meaning it is simply spoken out without this field.
      if let outputLanguage = commit["outputLanguage"] as? String, !outputLanguage.isEmpty {
        body["outputLanguage"] = outputLanguage
      }
      // A command confirmed on a rewrite range: the range frozen at `T_confirm` replaces the request's selection as the material.
      if let selection = commit["selection"] as? String, !selection.isEmpty {
        body["selection"] = selection
      }
      sendEvent(withName: "PressayKeyboardVoiceRequest", body: body)
    }
    // In the same process, only the last Darwin notification may be received, so proceed with start → stop/cancel.
    // Complete the unprocessed control events; old runs that were taken over at startup but had no results will be cleaned up first.
    if let stop = PressayRunStore.read(.stop, requestId: requestId),
       !emittedKeyboardStops.contains(requestId) {
      emittedKeyboardStops.insert(requestId)
      persistKeyboardPhase(.refining, requestId: requestId)
      sendEvent(withName: "PressayKeyboardVoiceRequest", body: [
        "action": "stop", "requestId": requestId,
        "ownerId": owner,
        "stoppedAtTicks": (stop["atTicks"] as? String) ?? "0",
      ])
    }
    // cancel.json represents the cancel button on the keyboard, while abort.json is the system stop entry for the host app; both refer to "cancel" in JavaScript.
    if PressayRunStore.exists(.cancel, requestId: requestId) || PressayRunStore.exists(.abort, requestId: requestId),
       !emittedKeyboardCancels.contains(requestId) {
      emittedKeyboardCancels.insert(requestId)
      standbyLog("PressayStandby: emit cancel %@", requestId)
      sendEvent(withName: "PressayKeyboardVoiceRequest", body: [
        "action": "cancel", "requestId": requestId,
      ])
    }
  }

  private func emitPendingQuotaNoticeAck() {
    guard hasListeners,
          let command = PressayQuotaNoticeAckStore.read(),
          let commandId = command["commandId"] as? String,
          command["ownerId"] as? String == PressayStore.ownerId(),
          emittedQuotaNoticeAckId != commandId else { return }
    emittedQuotaNoticeAckId = commandId
    sendEvent(withName: "PressayKeyboardQuotaNoticeAck", body: command)
  }

  /** Criterion consistent with keyboard side: exceeding the hard upper limit, or the host app never claiming it, and exceeding one round trip. */
  private func isAbandonedKeyboardRun(_ requestId: String) -> Bool {
    if PressayRunStore.exists(.result, requestId: requestId) { return false }
    guard let startedAt = PressayRunStore.startedAt(requestId: requestId) else { return true }
    let age = Date().timeIntervalSince(startedAt)
    if age > Self.maxRunSeconds { return true }
    let phase = PressayRunStore.phase(requestId: requestId)
    return age > 60 && (phase == nil || phase == PressayRunPhase.preparing.rawValue)
  }

  private func discardAbandonedKeyboardRun(_ requestId: String) {
    PressayRunStore.removeDirectory(requestId: requestId)
    emittedKeyboardStarts.remove(requestId)
    emittedKeyboardCommits.remove(requestId)
    emittedKeyboardStops.remove(requestId)
    emittedKeyboardCancels.remove(requestId)
  }

  private func publishKeyboardServiceHeartbeat(force: Bool = false) {
    // The heartbeat only proves that "the process is alive and the session can be recorded". The timer stops when the process is suspended.
    // The heartbeat is naturally distorted, and the keyboard accordingly turns UNREADY—not pretending to be ready.
    guard isKeyboardServiceActive else { return }
    let now = Date().timeIntervalSince1970
    guard force || now - lastHeartbeatAt >= 1 else { return }
    lastHeartbeatAt = now
    defaults.set(now, forKey: "keyboard_service_heartbeat_at")
    defaults.synchronize()
  }

  private func startKeyboardControlTimer() {
    keyboardControlTimer?.invalidate()
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      guard let self else { return }
      self.publishKeyboardServiceHeartbeat()
      self.emitPendingKeyboardRequest()
    }
    keyboardControlTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  /** User terminates the PiP or non-recoverable failure: immediately disconnects the microphone and performs an idempotent termination of the current run. */
  private func stopActiveRunFromSystem() {
    audioRestartWorkItem?.cancel()
    audioRestartWorkItem = nil
    cancelCaptureHardStop()
    if captureEnabled, let requestId = PressayRunStore.activeRequestId() {
      // The system has stopped writing to abort.json (the host app is its writer, runs). This ensures that the process can be terminated idempotently even when JS is not available.
      PressayRunStore.mark(.abort, requestId: requestId, atTicks: mach_absolute_time())
      emittedKeyboardCancels.remove(requestId)
      persistKeyboardPhase(.idle, requestId: requestId)
    }
    captureEnabled = false
    captureStoppedAtHostTime = 0
    stopEngineAsync("system-stop")
    // If users cancel the PiP, they will lose their recording qualifications: Release the information truthfully immediately, don't let the keyboard hold expired qualifications.
    // The facts continue to indicate READY.
    publishStandbyAvailability()
    emitPendingKeyboardRequest()
  }

  private func beginVoiceFinalizationTask() {
    guard voiceFinalizationTask == .invalid else { return }
    voiceFinalizationTask = UIApplication.shared.beginBackgroundTask(withName: "PressayVoiceFinalization") { [weak self] in
      self?.endVoiceFinalizationTask()
    }
  }

  private func endVoiceFinalizationTask() {
    guard voiceFinalizationTask != .invalid else { return }
    let task = voiceFinalizationTask
    voiceFinalizationTask = .invalid
    UIApplication.shared.endBackgroundTask(task)
  }

  /// phase.json contains {phase, updatedAt} as defined by RUN_PHASE_FILE_SCHEMA.
  private func persistKeyboardPhase(_ phase: PressayRunPhase, requestId: String) {
    PressayRunStore.writePhase(phase.rawValue, requestId: requestId)
  }

  /** Atomic claim: The host app native layer takes over this requestId, and the keyboard stops redirecting to reconfirm. */
  @discardableResult
  private func claimKeyboardWakeRequest(_ requestId: String) -> Bool {
    guard PressayRunStore.phase(requestId: requestId) == nil else { return false }
    persistKeyboardPhase(.preparing, requestId: requestId)
    return PressayRunStore.phase(requestId: requestId) == PressayRunPhase.preparing.rawValue
  }
}

/// Find the current first responder: Broadcast an empty action along the response chain, and the first one to receive it will be activated (no public method available in UIKit).
private enum PressayFirstResponder {
  private static weak var found: UIResponder?

  static func current() -> UIResponder? {
    found = nil
    UIApplication.shared.sendAction(#selector(UIResponder.pressayCaptureFirstResponder(_:)), to: nil, from: nil, for: nil)
    return found
  }

  fileprivate static func capture(_ responder: UIResponder) {
    found = responder
  }
}

extension UIResponder {
  @objc fileprivate func pressayCaptureFirstResponder(_ sender: Any?) {
    PressayFirstResponder.capture(self)
  }
}

#if DEBUG
  /**
   * Acceptance-only microphone substitute. Exists in Debug builds only; Release contains none of it.
   *
   * When `Documents/acceptance-microphone.wav` is present in the app container, every capture block the
   * microphone delivers is replaced by the next stretch of that file, starting from the file head on each
   * press and continuing with silence once the file ends. The audio session, the engine, the tap, the
   * trimming to press and release, encoding, and upload all run unchanged, so scripted acceptance can
   * dictate without a loudspeaker. Without the file the microphone is used as usual.
   */
  final class AcceptanceMicrophoneFile {
    private let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("acceptance-microphone.wav")
    private var file: AVAudioFile?
    private var converter: AVAudioConverter?
    private var press: UInt64 = 0
    private var ended = false

    func substitute(for microphone: AVAudioPCMBuffer, press: UInt64) -> AVAudioPCMBuffer? {
      if press != self.press {
        self.press = press
        file = try? AVAudioFile(forReading: url)
        converter = file.flatMap { AVAudioConverter(from: $0.processingFormat, to: microphone.format) }
        ended = false
        standbyLog("PressayStandby: acceptance microphone file=%d", converter == nil ? 0 : 1)
      }
      guard let file, let converter,
            let output = AVAudioPCMBuffer(pcmFormat: microphone.format, frameCapacity: microphone.frameLength)
      else { return nil }
      for part in UnsafeMutableAudioBufferListPointer(output.mutableAudioBufferList) {
        if let data = part.mData { memset(data, 0, Int(part.mDataByteSize)) }
      }
      if !ended {
        var error: NSError?
        converter.convert(to: output, error: &error) { [weak self] frames, status in
          guard let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames),
                (try? file.read(into: input, frameCount: frames)) != nil, input.frameLength > 0
          else {
            self?.ended = true
            status.pointee = .endOfStream
            return nil
          }
          status.pointee = .haveData
          return input
        }
      }
      // Frames past the end of the file stay zeroed: the block keeps the microphone's length.
      output.frameLength = microphone.frameLength
      return output
    }
  }
#endif
