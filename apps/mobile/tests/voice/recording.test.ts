import { existsSync } from 'node:fs';
import path from 'node:path';
import { SPEECH_FLOW_MAX_RUN_MS } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  keyboardSources,
  mobileRoot,
} from '../support/mobile-source';

describe('移动端录音与语音任务', () => {
  it('原生侧消费生成时长边界；采音不建实时活动，锁屏与灵动岛只有系统麦克风指示', () => {
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const generated = read('ios/Shared/PressayRunPhase.generated.swift');
    const semantics = read('ios/Shared/PressayMobileSemantics.swift');
    const project = read('ios/PressayMobile.xcodeproj/project.pbxproj');

    expect(generated).toContain(`maxRunMs: Int64 = ${SPEECH_FLOW_MAX_RUN_MS}`);
    expect(runtime).toContain('TimeInterval(PressaySpeechTiming.maxRunMs) / 1_000');
    expect(runtime).not.toMatch(/addingTimeInterval\(\s*20 \* 60\s*\)/);
    // The entire ActivityKit chain is retired: extensions, the host app controller, the pure state model, system settings declarations, and device capability markers will not be reintroduced.
    for (const retired of [
      'ios/PressayStandbyWidget',
      'ios/PressayMobile/PressayStandbyActivityController.swift',
      'ios/PressayMobile/PressayStandbyAttributes.swift',
    ]) {
      expect(existsSync(path.join(mobileRoot, retired))).toBe(false);
    }
    for (const name of [
      'PressayStandbyWidget',
      'PressayStandbyActivityController',
      'PressayStandbyAttributes',
    ]) {
      expect(project).not.toContain(name);
    }

    expect(read('ios/PressayMobile/Info.plist')).not.toContain('NSSupportsLiveActivities');
    expect(read('ios/Config/Pressay.xcconfig')).not.toContain('WIDGET');
    expect(runtime).not.toContain('ActivityKit');
    expect(runtime).not.toContain('standbyActivity');
    expect(runtime).not.toContain('live_activity_unavailable');
    expect(runtime).not.toContain('ai.pressay.standby.stop');
    expect(semantics).not.toContain('PressayStandbyPresentation');
    expect(semantics).not.toContain('PressayLatestUpdatePump');
    expect(read('src/native/mobile-runtime.ts')).not.toContain('liveActivity');
    for (const screen of [
      'src/app/features/home/HomeScreen.tsx',
      'src/app/features/settings/SettingsScreen.tsx',
    ]) {
      expect(read(screen)).not.toContain('mobile.live_activity');
    }
  });

  it('相位与剩余时间桥接都在主线程写 phase.json', () => {
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const phaseBridge = runtime.slice(
      runtime.indexOf('func updateKeyboardVoiceRequest'),
      runtime.indexOf('@objc(updateKeyboardVoiceTiming'),
    );
    const timingBridge = runtime.slice(
      runtime.indexOf('func updateKeyboardVoiceTiming'),
      runtime.indexOf('/**\n   * 逐句实时中继'),
    );

    expect(phaseBridge).toContain('performOnMain {');
    expect(timingBridge).toContain('performOnMain {');
    expect(timingBridge).toContain(
      'PressayRunStore.writePhase(phase.rawValue, requestId: requestId, remainingMs: value)',
    );
  });

  it('Android 开录只要求麦克风权限，通知只作展示（android，与 Typeless 同逻辑）', () => {
    const semantics = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceSemantics.kt',
    );
    const prerequisites = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayCapturePrerequisites.kt',
    );
    const blocker =
      semantics.split('fun blocker(): PressayCaptureBlocker? =')[1]?.split('\n}')[0] ?? '';
    // Determine to only listen through the microphone: notifications for authorization, the App notification switch, and the recording channel will no longer prevent recording.
    expect(blocker).toContain('microphoneGranted');
    expect(blocker).not.toMatch(/notification|channel/iu);
    expect(semantics).not.toContain('NOTIFICATION_DISCLOSURE');
    // Notification status can still be queried, only for display on the setup page and guidance.
    expect(prerequisites).toContain('fun notificationState(context: Context): NotificationState');
    expect(prerequisites).not.toContain('ACTION_CHANNEL_NOTIFICATION_SETTINGS');
  });

  it('联网只能与拾音并行，不能成为拾音前置条件', () => {
    const voiceFlow = read('src/services/voice-flow.ts');

    expectAppearsBefore(voiceFlow, 'mobileRuntime.startAudioCapture()', 'this.connect()');

    expect(voiceFlow).toContain('AudioPrebuffer');
    expect(voiceFlow).toContain('this.prebuffer.flush');
  });

  it('键盘请求不会让 stop 覆盖 start，并区分首次交付与进程中断', () => {
    const keyboard = keyboardSources();
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    // The run command is only available in the `runs/<requestId>/` directory: Users can input request/commit/stop/cancel via the keyboard.
    // Host app writing phase/live/result/abort; UserDefaults no longer holds any run keys.
    expect(keyboard).toContain('PressayRunStore.write(.request, requestId: requestId');
    expect(keyboard).toContain('PressayRunStore.mark(.stop, requestId: requestId');
    expect(keyboard).toContain('PressayRunStore.mark(.commit, requestId: requestId');
    expect(keyboard).not.toContain('keyboard_request_');
    expect(keyboard).not.toContain('keyboard_stop_');
    expect(keyboard).not.toContain('keyboard_active_request_id');
    expect(keyboard).not.toContain('writeKeyboardMailbox');
    expect(keyboard).toContain('resultDeadline');
    expect(keyboard).toContain('stopWakeDeadline');
    expect(keyboard).toContain('requestHostAppAttention(requestId)');
    expect(keyboard).not.toContain('extensionContext?.open');
    expect(keyboard).toContain('restorePendingRequestIfNeeded');
    expect(keyboard).toContain('keyboard_service_heartbeat_at');
    expect(keyboard).toContain('RunLoop.main.add(timer, forMode: .common)');
    expect(runtime).toContain('start → stop/cancel');
    expect(runtime).toContain('"action": "commit"');
    expect(runtime).toContain('publishKeyboardServiceHeartbeat');
    expect(runtime).toContain('startKeyboardControlTimer');
    expect(runtime).toContain('beginBackgroundTask(withName: "PressayVoiceFinalization"');
    expect(runtime).toContain('endVoiceFinalizationTask');
    expect(runtime).toContain('PressayRunStore.read(.request, requestId: requestId)');
    expect(runtime).toContain(
      'guard PressayRunStore.write(\n      .result,\n      requestId: requestId',
    );
    // result.json: Written and deleted. live.json: The unfrozen transcription is not used more than once during the run.
    expect(runtime).toContain('PressayRunStore.remove(.live, requestId: requestId)');
    expect(runtime).toContain('persistKeyboardPhase');
    // The ongoing runs are obtained from the enumeration runs/ and the current requestId is not saved.
    expect(runtime).toContain('PressayRunStore.activeRequestId()');
    expect(runtime).not.toContain('keyboard_active_request_id');
    expect(runtime).not.toContain('KeyboardMailbox');
    expect(runtime).not.toContain('voice-recovery');
    expect(runtime).toContain('failInterruptedKeyboardRequestIfNeeded()');
    expect(runtime).toContain('a request with a phase but no result');
    expect(runtime).toContain('persistKeyboardPhase(.failed, requestId: requestId)');
    expect(runtime).toContain('PressayRunStore.sweep()');
    expect(runtime).toContain('processDidServeKeyboardRun');
    expect(runtime).toContain('orphaned in phase');
    expect(runtime).toContain('alreadyCompleted');
    expectAppearsBefore(
      runtime,
      'seedStandbyFixtureIfRequested()',
      'failInterruptedKeyboardRequestIfNeeded()',
    );
    expectAppearsBefore(
      runtime,
      'failInterruptedKeyboardRequestIfNeeded()',
      'NotificationCenter.default.addObserver',
    );

    expect(runtime).not.toContain('captureFileHandle');
  });

  it('被遗弃的 run 不会把键盘锁死', () => {
    const keyboard = keyboardSources();

    // When the host app is killed, no one implements the recording duration limit; this run is resumed every time the keyboard appears, and due to
    // The activeRequestId guard of startRecording prevents the voice button from being fully pressed.
    expect(keyboard).toContain('isAbandonedRun(requestId)');
    expect(keyboard).toContain('discardAbandonedRun(requestId)');
    // The starting time is derived from the startedAt in request.json (wall clock, suitable for cross-restarts); if it cannot be read, it is considered abandoned.
    expect(keyboard).toContain(
      'guard let startedAt = PressayRunStore.startedAt(requestId: requestId) else { return true }',
    );
    expect(keyboard).not.toContain('keyboard_run_started_at_');
    // Both abandonment and consumption involve directory deletion: The directory belongs to the run, not to the writer of a specific file.
    expect(keyboard).toContain('PressayRunStore.removeDirectory(requestId: requestId)');
  });

  it('已完成的 run 不会在主 App 重启后被当成新请求重放', () => {
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    // emittedKeyboardStarts is only valid within the process; without this guard, the setting will be reset or lost after reinstallation or restart.
    // Completed runs will be reissued, and the interface will directly route to a slide-back prompt.
    expect(runtime).toContain('let alreadyCompleted =');
    expect(runtime).toContain('completed: alreadyCompleted');
    // Audio capture session does not survive across processes: The unfinished run left by the previous process must be directly concluded in the new process.
    // Otherwise, it will be replayed as a false listening.
    expect(runtime).toContain('processDidServeKeyboardRun');
    expect(runtime).toContain('orphaned in phase');
  });

  it('已取消或中止的 run 只剩取消投递，主 App 不再开录', () => {
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const emitter = runtime.slice(
      runtime.indexOf('private func emitPendingKeyboardRequest'),
      runtime.indexOf('private func emitPendingQuotaNoticeAck'),
    );
    // Do not write the result for the termination; such runs are always considered ongoing in the host app. The decision logic is locked by semantic testing, and this is the locking mechanism here.
    expect(emitter).toContain('PressayRunStore.exists(.cancel, requestId: requestId)');
    expect(emitter).toContain('PressayRunStore.exists(.abort, requestId: requestId)');
    expect(emitter).toContain('PressayKeyboardStartEmissionPolicy.mayEmitStart(');
    expect(emitter).toContain('tombstoned: tombstoned');
    // Canceling the ending does not clear the delivered markers: The tombstone directory remains, and the markers are re-delivered every second after being canceled (verified on actual device).
    const completion = runtime.slice(
      runtime.indexOf('func completeKeyboardVoiceRequest'),
      runtime.indexOf('func completeKeyboardQuotaNoticeAck'),
    );

    expect(completion).toContain(
      'PressayKeyboardRunCompletionPolicy.clearsEmittedControls(completionDecision)',
    );
  });

  it('采音截断是 warning，fallback 交付回执不被失败提示覆盖', () => {
    const ios = code(keyboardSources());
    const android = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    // Truncated text has been delivered as usual: both ends are concluded successfully, followed by an independent reminder.
    expect(ios).not.toContain('.failure(self.localized("microphone_truncated"))');
    expect(ios.match(/self\.localized\("microphone_truncated"\)/gu)).toHaveLength(1);
    expectAppearsBefore(
      ios,
      `self.textDocumentProxy.insertText(text)
       self.dictationUndo.recorded(text)
       self.reportRunTerminal(name: "run_editable_inserted")
       let truncated = (metadata?["truncation"] as? String) == "microphone_busy"`,
      'if truncated { self.showNotice(.truncated, text: self.localized("microphone_truncated")',
    );
    expect(android.match(/R\.string\.status_microphone_truncated/gu)).toHaveLength(1);
    expectSourceToContain(
      android,
      `connection?.commitText(refinedText, 1) == true
       if (committed) { reportRunTerminal("run_editable_inserted")`,
    );
    expectSourceToContain(
      android,
      `if (outcome.microphoneTruncated && surfaceVisible) {
        showNotice(NoticeKind.TRUNCATED, tr(R.string.status_microphone_truncated), null, FAILURE_NOTICE_MS)
       }
       return
       }
       val target = runTerminalTarget()`,
    );
    // The fallback provides a copy location that is not overwritten by failure prompts that are reset.
    expect(android).toContain('resetVoice(null)');
    expect(android).toContain('finishEdit(null)');
  });

  it.each([
    ['zh-Hans', 'values-zh-rCN', '录音中断，已写入中断前的内容'],
    ['zh-Hant', 'values-zh-rTW', '錄音中斷，已寫入中斷前的內容'],
    ['en', 'values', 'Recording interrupted. Text captured so far was inserted.'],
  ])('采音中断回执明确已写入的范围（%s）', (ios, android, receipt) => {
    expect(read(`ios/PressayKeyboard/${ios}.lproj/Localizable.strings`)).toContain(
      `"microphone_truncated" = "${receipt}";`,
    );
    expect(read(`android/app/src/main/res/${android}/strings.xml`)).toContain(
      `<string name="status_microphone_truncated">${receipt}</string>`,
    );
  });

  it('实时识别排空与文件恢复各有入口，完整录音由原生保全', () => {
    const voiceFlow = read('src/services/voice-flow.ts');
    const apiClient = code(read('src/services/api-client.ts'));
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const bridge = read('ios/PressayMobile/PressayMobileRuntimeBridge.m');

    expect(voiceFlow).toContain('SPEECH_FLOW_REFINE_TIMEOUT_MS');
    expect(voiceFlow).toContain('SPEECH_FALLBACK.automaticAsrMs');
    expect(voiceFlow).toContain('await stream.finish(');
    expect(voiceFlow).toContain("type: 'stop'");
    expect(voiceFlow).not.toContain('transcript_end');
    expect(read('src/services/voice-channel.ts')).toContain('语音服务暂时不可用，请重试');
    expect(voiceFlow).toContain('mobileRuntime.finishAudioCapture()');
    expect(voiceFlow).not.toContain('recoverVoiceRun');
    expect(voiceFlow).not.toContain('audioFileUri');
    // Two metadata endpoints reuse existing contracts; audio is directly uploaded by the native uploader to the fixed provider.
    expect(apiClient).toContain('grantSpeechFileContract');
    expect(apiClient).toContain('completeSpeechFileContract');
    expect(runtime).toContain('PressayRecordingStore.shared.appendActive(data)');
    expect(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt'),
    ).toContain('recordings.append(runId, buffer, keptCount)');
    expect(apiClient).not.toContain('recover');
    expect(apiClient).not.toContain('multipart');
    expect(runtime).not.toContain('captureFileQueue');
    expect(runtime).not.toContain('captureFileHandle');
    expect(runtime).toContain('data.base64EncodedString()');
    expect(runtime).not.toContain('data.map { Int($0) }');
    expectSourceToContain(bridge, 'finishAudioCapture:');
    expectSourceToContain(bridge, 'confirmAudioCapture:');
    expect(voiceFlow).toContain('mobileRuntime.confirmAudioCapture(confirmedAtTicks)');
    expect(runtime).toContain('private var captureHardStopTimer: DispatchSourceTimer?');
    expect(runtime).toContain('private func reachCaptureHardStop()');
    expect(runtime).toContain('stopEngineAsync("hard-stop")');
    expect(runtime).toContain(
      'PressayRunStore.mark(.stop, requestId: requestId, atTicks: stoppedAt)',
    );
    expect(bridge).not.toContain('preservePendingAudioCapture:');
  });

  it('待命采音由前台武装的可混音会话承接，空闲零采样且没有租约', () => {
    const provider = read('src/app/AppProvider.tsx');
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const infoPlist = read('ios/PressayMobile/Info.plist');
    const project = read('ios/PressayMobile.xcodeproj/project.pbxproj');
    const androidRuntime = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayMobileRuntimeModule.kt',
    );

    // PiP is the sole bearer of audio qualification:
    // Must be explicitly initiated when the scene is active in the foreground, continuously retried until control is taken, and remain sub-pixelly invisible.
    const pip = read('ios/PressayMobile/PictureInPictureStandby.swift');

    expect(
      existsSync(path.join(mobileRoot, 'ios/PressayMobile/PictureInPictureStandby.swift')),
    ).toBe(true);
    expect(project).toContain('PictureInPictureStandby');
    expect(project).toContain('PictureInPictureAppearance.swift in Sources');
    // Appearance settings follow public property settings and cannot be separated by DEBUG or startup parameters.
    expect(pip).toContain(
      'controller.requiresLinearPlayback = true\n    let controlsStyleApplied = PictureInPictureAppearance.applyControlsStyle(',
    );
    expect(pip).toContain('carrierInstalled: carrierContentTypeInstalled && carrierStyleInstalled');
    expectAppearsBefore(
      pip,
      'PictureInPictureAppearance.applyControlsStyle(',
      'possibleObservation = controller.observe(',
    );
    // The type and style of content to be carried is delivered to the system only upon initialization by the proxy: It must be created before the controller, and is also not separated by DEBUG.
    expectAppearsBefore(
      pip,
      'PictureInPictureAppearance.installCarrierContentType()',
      'AVPictureInPictureController(contentSource: source)',
    );
    expectAppearsBefore(
      pip,
      'PictureInPictureAppearance.installCarrierStyle()',
      'AVPictureInPictureController(contentSource: source)',
    );

    expect(pip).toContain('controller.canStartPictureInPictureAutomaticallyFromInline = true');
    expect(pip).toContain('UIApplication.shared.applicationState == .active');
    // The carrying frame must maintain a ratio of 5280:1; once the ratio drops, the system will revert to the default square window and block the host.
    const width = Number(/frameWidth = (\d+)/.exec(pip)?.[1]);
    const height = Number(/frameHeight = (\d+)/.exec(pip)?.[1]);

    expect(width / height).toBe(5280);
    // After startup, the screen cannot be cleared: If isPlaying is set to NO, the system will detect a prohibited action and revoke the assertion.
    expect(pip).not.toMatch(/DidStartPictureInPicture[\s\S]{0,240}flushAndRemoveImage/);
    expect(runtime).not.toContain('startFromBackground');
    expect(runtime).toContain('.playAndRecord,');
    expect(runtime).toContain('options: [.mixWithOthers, .allowBluetooth, .defaultToSpeaker]');
    expect(runtime).toContain('setPreferredSampleRate(16_000)');
    expect(runtime).toContain('guard microphonePermissionGranted else');
    expect(runtime).toContain('session.availableInputs ?? []');
    expect(runtime).toContain('simulatorAudioFixtureActive = true');
    expect(runtime).toContain('#if targetEnvironment(simulator)');
    expect(runtime).toContain('setPreferredIOBufferDuration(0.08)');
    expect(runtime).toContain('DispatchQueue(label: "ai.pressay.audio-control"');
    expect(runtime).toContain('private func startEngineAsync');
    expect(runtime).toContain('deadline: .now() + 5');
    expect(runtime).toContain(
      'guard (captureEnabled || captureStoppedAtHostTime > 0), let converter else { return }',
    );
    expectAppearsBefore(
      runtime,
      'guard (captureEnabled || captureStoppedAtHostTime > 0)',
      'converter.convert(to: output',
    );
    const audioCallback = runtime.slice(
      runtime.indexOf('private func handleAudio'),
      runtime.indexOf('private func stopEngine()'),
    );

    expect(audioCallback).not.toContain('defaults.synchronize()');
    // No lease: No 12-hour (43_200 seconds) field or low battery fusing can occur.
    expect(runtime).not.toContain('43_200');
    expect(runtime).not.toContain('ProcessInfo.processInfo.isLowPowerModeEnabled');
    expect(runtime).not.toContain('keyboard_service_requested');
    // The system has stopped writing abort.json (the host app is its writer, runs).
    expect(runtime).toContain(
      'PressayRunStore.mark(.abort, requestId: requestId, atTicks: mach_absolute_time())',
    );
    // UserDefaults only retains heartbeat and standby markers (four keys) and a one-time transfer of the host identity.
    for (const key of [
      '"voice_standby_recovery_requested_at"',
      '"keyboard_service_active"',
      '"keyboard_service_heartbeat_at"',
      '"standby_pip_active"',
    ]) {
      expect(runtime).toContain(key);
    }

    expect(runtime).not.toMatch(
      /forKey: "keyboard_(?:phase|request|stop|result|active_request_id|run_started_at)/u,
    );
    expect(runtime).not.toContain('.playback');
    expect(runtime).not.toContain('.moviePlayback');
    expect(runtime).toContain('performOnMain');
    // Rebuilds are only initiated when the native didBecomeActive state is reached; JavaScript is no longer involved in the recovery process.
    expect(provider).not.toContain('resumeVoiceStandbyIfNeeded');
    expect(runtime).toContain('private func armStandbySession()');
    expect(runtime).toContain('private func configureAndActivateSession() throws');
    expect(runtime).toContain('publishStandbyAvailability()');
    expect(runtime).toContain('standbyGraceTask');
    expect(runtime).toContain('stopActiveRunFromSystem()');
    // The idle engine stops, but the session remains active—this is a legitimate premise for background recording.
    const engineStop = runtime.slice(
      runtime.indexOf('private func stopEngine()'),
      runtime.indexOf('private func stopEngineAsync('),
    );

    expect(engineStop).not.toContain('setActive(false');
    expect(androidRuntime).not.toContain('voiceStandbyRequested');
    expect(runtime).toContain('UIApplication.didBecomeActiveNotification');
    expect(runtime).toContain('UIApplication.didEnterBackgroundNotification');
    expect(runtime).toContain('pendingMicrophonePermissionResult');
    expect(runtime).toContain('finishPendingMicrophonePermissionIfPossible()');
    expect(runtime).toContain('AVAudioSession.interruptionNotification');
    expect(runtime).toContain('AVAudioSession.mediaServicesWereResetNotification');
    expect(runtime).toContain('restartAudioAfterSystemInterruption');
    expect(runtime).toContain('#if targetEnvironment(simulator)');
    expect(runtime).toContain('PRESSAY_QA_STANDBY_FIXTURE');
    expect(runtime).toContain('UIApplication.shared.applicationState == .active');
    expect(runtime).not.toContain('voice_standby_stop_requested');
    const simulatorQa = read('scripts/build-ios-simulator-qa.mjs');

    expect(simulatorQa).not.toContain('PressayStandbyWidget');
    // The expected value must be derived from the build output and cannot be hardcoded in the company App Group: Local.xcconfig
    // When DF_BUNDLE_PREFIX is replaced with a personal prefix, the pre-written access control will report false positives for legitimate products.
    expect(simulatorQa).toContain("['-extract', 'DFAppGroup', 'raw', '-o', '-'");
    expect(simulatorQa).not.toContain("payload.includes('group.");
    expect(infoPlist).toContain('<string>audio</string>');
    expect(infoPlist).not.toContain('<string>picture-in-picture</string>');
  });

  it('待命采音一次设置即用：没有开关与租约仪式，恢复只提示切回原 App', () => {
    const home = read('src/app/features/home/HomeScreen.tsx');
    const settings = read('src/app/features/settings/SettingsScreen.tsx');

    expect(existsSync(path.join(mobileRoot, 'src/ui/VoiceStandbySheet.tsx'))).toBe(false);
    expect(home).not.toContain('VoiceStandbySheet');
    expect(settings).not.toContain('VoiceStandbySheet');
    expect(home).not.toContain('随时语音');
    expect(settings).not.toContain('随时语音');
    // home: The top bar of the homepage only displays a logo, without showing whether the voice function is ready; the bridge no longer reports this status.
    expect(home).not.toContain('语音已就绪');
    expect(read('src/native/mobile-runtime.ts')).not.toContain('keyboardServiceActive');
    expect(home).toContain('麦克风已就绪');
    expect(home).toContain('voiceStandbyRecoveryRequestedAt');
  });

  it('未上线候选不保留多模式、租约偏好或迁移分支', () => {
    const state = read('src/domain/mobile-state.ts');
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    expect(state).not.toContain('skipAppSwitchMode');
    expect(state).not.toContain('keepActiveSeconds');
    expect(state).not.toContain('voiceStandbyEnabled');
    expect(state).not.toContain('voiceStandbyPromptSeen');
    // Product not launched: No migration path available, old key names will disappear completely from the code.
    expect(runtime).not.toContain('voice_standby_consent_version');
    expect(runtime).not.toContain('keyboard_service_requested');
  });

  it('iOS 键盘语音提示由单一状态机驱动且终态自动复位', () => {
    const keyboard = keyboardSources();

    expect(keyboard).toContain('private enum VoicePanelState: Equatable');
    expect(keyboard).toContain('private func transitionVoicePanel(to state: VoicePanelState');
    expect(keyboard).toContain('private func voicePresentation() -> [String: Any]');
    expect(keyboard).toContain('self.resetVoiceControls(feedback: .idle)');
    expect(keyboard).toContain('resetAfter: 3');
    expect(keyboard).toContain('self.voicePanelState = .idle');
  });
});
