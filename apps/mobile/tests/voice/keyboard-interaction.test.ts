import { CLIENT_ASR_DIAGNOSTICS_SCHEMA } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  keyboardSources,
  surfaceSources,
} from '../support/mobile-source';

describe('iOS 键盘 run 终态事件携带宿主 App 的 ASR 诊断', () => {
  it('诊断随结果元数据交给键盘，终态事件只复制契约信封里的诊断字段', () => {
    const keyboard = keyboardSources();
    const payloads = read('ios/Shared/PressayWirePayloads.swift');

    expect(keyboard).toContain('runMetadata[runId]?["asrDiagnostics"] as? [String: Any]');
    expect(keyboard).toContain('asrDiagnostics: target.asrDiagnostics');
    for (const field of Object.keys(CLIENT_ASR_DIAGNOSTICS_SCHEMA.shape))
      expect(payloads).toContain(`"${field}",`);
    expect(payloads.match(/^ {4}"\w+",$/gmu)).toHaveLength(
      Object.keys(CLIENT_ASR_DIAGNOSTICS_SCHEMA.shape).length,
    );
  });
});

describe('移动端语音键与宿主编辑', () => {
  it('滑动切换不改写语音门槛', () => {
    const voice = code(read('src/keyboard/VoiceFace.tsx'));
    const app = code(read('src/keyboard/KeyboardApp.tsx'));
    const gestures = code(read('src/keyboard/gestures.ts'));
    // The touch that starts on the capsule does not participate in the sliding motion: The bubbles arrive at the capsule first, and the capsule is registered first. The determination of the surface is thus excluded.
    // Otherwise, a single swipe could be mistaken for a tap to start recording.
    expectAppearsBefore(voice, 'claim(event);', 'onPressIn(timestamp(event));');

    expect(voice).toContain('!capsuleTouches.current.has(id)');
    // run: In progress; does not apply when safe input is used and there is only one keyboard.
    expectSourceToContain(
      app,
      '!current.voice.runActive && !current.secureInput && current.keyboards.length > 1',
    );
    // Non-cycling: No actions taken at the end, no backtracking.
    expect(gestures).toContain('return keyboards[index + offset] ?? null;');
  });

  it('Android 打字触觉从共享键盘桥接一次，语音生命周期和交付不追加震动', () => {
    const base = 'android/app/src/main/java/com/deepflywheel/pressay';
    const bridge = code(read(`${base}/PressayKeyboardModules.kt`));
    const service = code(read(`${base}/PressayKeyboardService.kt`));
    expectSourceToContain(bridge, '@ReactMethod fun haptic() = onMain(actions::haptic)');
    expect(bridge.match(/actions::haptic/gu)).toHaveLength(1);
    expect(service).toContain('override fun haptic()');
    expect(service.match(/\bhaptic\s*\(/gu)).toHaveLength(1);
  });

  it('鸿蒙打字触觉从共享键盘桥接一次，语音生命周期和交付不追加震动', () => {
    const base = 'harmony/entry/src/main/ets/ime';
    const bridge = code(read(`${base}/KeyboardHostModule.ts`));
    const service = code(read(`${base}/ImeController.ts`));
    expectSourceToContain(bridge, 'haptic(): void { keyboardBridge.actions?.haptic(); }');
    expect(bridge.match(/actions\?\.haptic\(/gu)).toHaveLength(1);
    expect(service).toContain('haptic(): void');
    expect(service.match(/\bhaptic\s*\(/gu)).toHaveLength(1);
  });

  it('iOS 键盘单一点按语义：动作由点按当刻的选区冻结，长按只提示不起 run', () => {
    const keyboard = keyboardSources();

    // The pressing and lifting of the capsule occur from the surface of RN. The timestamp is the startup monotonic clock inherent to the touch event.
    expect(keyboard).toContain('func surfaceVoicePressIn(_ timestampMs: Double)');
    expect(keyboard).toContain('func surfaceVoicePressOut(_ timestampMs: Double, cancelled: Bool)');
    expect(keyboard).toContain('voicePressedAtTicks = ticks');
    expect(keyboard).toContain(
      'confirmPendingPress(atTicks: Self.machTicks(fromUptimeMs: timestampMs))',
    );
    // The long-press threshold is unique to the entire product: 400ms.
    expect(keyboard).toContain('holdHintSeconds: TimeInterval = 0.4');
    expect(keyboard).toContain('asyncAfter(deadline: .now() + Self.holdHintSeconds');
    expect(keyboard).toContain('postRequest(action: "commit"');
    // Holding never records: the press only checks the account and freezes the material; the start is written
    // at the confirmation, immediately followed by the commit.
    const candidate = keyboard.split('private func beginVoiceCandidate(')[1]!.split('\n  }\n')[0]!;

    expect(candidate).toMatch(
      /hasDataSendingConsent[\s\S]*readSelection:[\s\S]*pendingPressAuth = auth/,
    );
    expect(candidate).not.toContain('startRecording(');
    const confirm = keyboard.split('private func confirmPendingPress(')[1]!.split('\n  }\n')[0]!;
    expectAppearsBefore(confirm, 'startPendingPress()', 'commitRecording(atTicks: ticks)');
    expect(keyboard.split('private func startPendingPress()')[1]!.split('\n  }\n')[0]).toContain(
      'startRecording(auth: auth)',
    );
    expect(keyboard).toContain('finishRecording(atTicks: ticks)');
    expect(keyboard).not.toContain('toggleRecording');
    // Unique Voice Surface: Action occurs when T_press is pressed with or without a selection frozen.
    // Final state automatically writes to the host and reports the delivery event based on the actual direction.
    expect(keyboard).toContain('enum VoiceMode');
    expect(keyboard).not.toContain('VoiceDestination');
    expect(keyboard).toContain('PressayCommandModePolicy.modeAtPress(');
    expect(keyboard).toContain('reportRunTerminal(name: "run_editable_inserted"');
    expect(keyboard).toContain('saved ? "run_editable_history" : "run_editable_failed"');
    expect(keyboard).toContain('reason: copied || saved ? nil : "clipboard_write_failed"');
    // Hold down to cross the prompt threshold: In-place prompt, run without confirmation; release to silently cancel the pre-recorded content.
    expect(keyboard).toContain('transitionVoicePanel(to: .hinting)');
    expect(keyboard).not.toContain('localized("hold_hint")');
    expect(keyboard).toContain('voicePanelState == .hinting');
    // "Help me write" held: the rewrite range picker; releasing on a range freezes it at T_confirm and confirms the run.
    expect(keyboard).toContain(
      'if self.voiceMode == .command || !self.translationLanguages().isEmpty {',
    );
    expect(keyboard).toContain('presentation["picker"] = "rewrite"');
    expect(keyboard).toContain('func surfaceCommandRange(_ timestampMs: Double, scope: String)');
    expect(keyboard).toContain('localized("rewrite_range_empty")');
    // The command mode result is written back only when the reread selection and freeze value are the same; otherwise, it is saved in history and given a reread receipt.
    expect(keyboard).toContain('applyCommandModeResult(');
    expect(keyboard).not.toContain('composerArmed');
    expect(keyboard).not.toContain('commitComposerToHost');
    // Write directly without adding a carriage return: The only place where a line break is required is where the user manually presses the return key.
    const outsideReturn = keyboard.replace(
      /func surfacePerformReturn\(\) \{[\s\S]*?\n {2}\}\n/u,
      '',
    );

    expect(outsideReturn).not.toContain('textDocumentProxy.insertText("\\n")');
  });

  it('Android 使用正式身份，单一点按语义：动作由点按当刻的选区冻结，长按只提示', () => {
    const gradle = read('android/app/build.gradle');
    const packageJson = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const productionQaScript = read('scripts/build-android-production-qa.mjs');
    const keyboard = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );
    const voiceClient = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt',
    );
    const runtime = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayMobileRuntimeModule.kt',
    );
    const prepareFunction = voiceClient
      .split('fun prepare(')[1]
      .split('fun confirm(outputLanguage: String? = null, practice: Boolean = false) {')[0];

    expect(gradle).toContain('applicationId "com.deepflywheel.pressay"');
    expect(gradle).not.toContain('signingConfig signingConfigs.debug\n            minifyEnabled');
    expect(gradle).toContain('productionQa {');
    expect(gradle).toContain('initWith release');
    expect(gradle).toContain('applicationIdSuffix ".qa"');
    // The name is only provided by the build type: QA has the same name as the official version, while Debug has a suffix. No other elements are allowed in the language resources, otherwise the build type will be overwritten.
    expect(gradle).not.toContain('"Pressay QA"');
    expect(gradle).toContain('resValue "string", "app_name", "Pressay"');
    expect(gradle).toContain('resValue "string", "app_name", "Pressay Dev"');
    for (const values of ['values', 'values-zh-rCN', 'values-zh-rTW']) {
      expect(read(`android/app/src/main/res/${values}/strings.xml`)).not.toMatch(
        /name="(?:app|keyboard)_name"/u,
      );
    }

    expectSourceToContain(productionQaScript, "labels.some((label) => label !== 'Pressay')");
    expect(gradle).toContain('signingConfig signingConfigs.debug');
    expect(packageJson.scripts['android:qa']).toBe('node scripts/build-android-production-qa.mjs');
    expectSourceToContain(productionQaScript, 'assembleProductionQa');
    expectSourceToContain(productionQaScript, "package: name='com.deepflywheel.pressay.qa'");
    expectSourceToContain(
      productionQaScript,
      'Verified using v2 scheme (APK Signature Scheme v2): true',
    );
    expectSourceToContain(productionQaScript, "process.argv.slice(2).includes('--install')");
    // The capsule is pressed and lifted from the RN surface, with a timestamp of `MotionEvent.eventTime`.
    expect(keyboard).toContain('override fun voicePressIn(timestampMs: Long)');
    expect(keyboard).toContain('override fun voicePressOut(timestampMs: Long, cancelled: Boolean)');
    expect(keyboard).toContain('pressStartedAt = touchClock(timestampMs)');
    expect(keyboard).toContain('finishRecording(touchClock(timestampMs))');
    // The long-press threshold is unique to the entire product, at 400ms; the 220ms decision window is abolished along with the long-press semantics.
    expect(keyboard).toContain('HOLD_HINT_MS = 400L');
    // Holding never records: the voice client is prepared only when the candidate is confirmed.
    const confirmAndroid = keyboard
      .split('private fun confirmRecording()')[1]!
      .split('\n  }\n')[0]!;
    expectAppearsBefore(
      confirmAndroid,
      'start()',
      'voiceClient?.confirm(translationLanguage, practice = hostIsSelf && PressayOnboardingCoach.current() != null)',
    );
    expect(keyboard).not.toContain('VOICE_COMMIT_DELAY_MS');
    expect(keyboard).not.toContain('VOICE_LOCK_TAP_MS');
    // Unique Voice Surface: Actions and freeze selection are frozen in one T_press; the final state automatically commits commitText
    // Fulfill the three-value reporting obligation (success/failed/historical).
    expect(keyboard).toContain('voiceRunMode');
    expect(keyboard).toContain('frozenSelection');
    expect(keyboard).not.toContain('voiceRunDestination');
    expect(keyboard).toContain('reportRunTerminal("run_editable_inserted"');
    expect(keyboard).toContain('reportRunTerminal(event, reason =');
    expect(keyboard).toContain(
      'reason = if (event == "run_editable_failed") "clipboard_write_failed" else null',
    );
    // Hold down to cross the prompt threshold: In-place prompt, no confirmation; Release cancelPreparedRecording to silently terminate the pre-recording.
    expect(keyboard).not.toContain('R.string.hint_no_hold');
    expect(keyboard).toContain('holdHintShowing');
    // "Help me write" held: the rewrite range picker instead of a hint; an empty range says so and cancels.
    expect(keyboard).toContain('voiceRunMode == PressayRunMode.COMMAND -> rewriteChoosing = true');
    expect(keyboard).toContain('override fun commandRange(timestampMs: Long, scope: String)');
    expect(keyboard).toContain('R.string.rewrite_range_empty');
    expect(keyboard).toContain('cancelPreparedRecording()');
    expect(keyboard).toContain('ensureWarmVoiceClient()');
    expect(keyboard).toContain('client.prewarm()');
    expect(keyboard).toContain(
      'val client = ensureWarmVoiceClient() ?: PressayVoiceClient(this, this)',
    );
    expect(keyboard).toContain(
      'client.prepare(auth, SystemClock.uptimeMillis(), capturedRunId, capturedMode, envelope)',
    );
    const prepare = keyboard.split('private fun prepareRecording(')[1]!.split('\n  }\n')[0]!;

    expect(prepare).toMatch(
      /hasDataSendingConsent[\s\S]*PressayCapturePrerequisites[\s\S]*readSelectionOnce\(\)[\s\S]*pendingCapture = \{[\s\S]*client\.prepare/,
    );
    // T_confirm is frozen and handed over to the voice task upon confirmation; normal clicks will pass null.
    expect(keyboard).toContain(
      'voiceClient?.confirm(translationLanguage, practice = hostIsSelf && PressayOnboardingCoach.current() != null)',
    );
    expect(prepareFunction).not.toContain('createTicket(');
    expect(prepareFunction).not.toContain('openWebSocket(');
    // Host writing is only performed during oral narration and when instructions are properly delivered; the fallback is only a copy.
    expect(keyboard).toContain('connection?.commitText(refinedText, 1)');
    expect(keyboard).toContain('connection?.commitText(result, 1)');
    expect(keyboard).not.toContain('connection.commitText(landing.text, 1)');
    // Dictation and translation use the same direct delivery path. History records the current run mode, and translation entries also record inputMode.
    expect(keyboard).toContain('landInHistory(id, refinedText, mode)');
    expect(keyboard).not.toContain('commitComposerToHost');
    expect(keyboard).not.toContain('toggleRecording');
    // The voice surface is independent, with six states rendered in the capsule position; the capsule does not have a label, and the text is displayed on a line directly above the capsule (rendered on the RN surface).
    expect(keyboard).toContain('private fun voicePresentation(): JSONObject');
    expect(keyboard).not.toContain('setOnTouchListener');
    // During recording, the letter area is no longer replaced with transcription, timing, and large waveforms: transcription is only in the top bar, while the waveforms remain within the circles formed by the capsules.
    expect(keyboard).not.toContain('buildRecordingFeedback');
    expect(keyboard).toContain('override fun onLevel(level: Float)');
    expect(keyboard).not.toContain('toggleComposer');
    expect(keyboard).toContain('private fun isSecureInput(attribute: EditorInfo?)');
    expect(keyboard).toContain('InputType.TYPE_TEXT_VARIATION_PASSWORD');
    expect(keyboard).toContain('if (secureInput) return');
    // Secure input only allows local typing: native detection, model extraction, top bar description by surface drawing.
    expect(keyboard).toContain('.put("secureInput", secureInput)');
    expect(surfaceSources()).toContain('{strings.secureLocalOnly}');
    // Draft has been retired with the editing area: IME does not persist any pending text.
    expect(keyboard).not.toContain('draftFile(');
    expect(keyboard).not.toContain('DRAFT_MAX_AGE_MS');
    expect(keyboard).not.toContain('MAX_COMPOSER_HOSTS');
    expect(keyboard).not.toContain('getJSONObject("hosts")');
    expect(voiceClient).toContain('Provider-Direct voice client for the Android IME');
    expect(voiceClient).toContain('private var pressaySocket');
    expect(voiceClient).toContain('private var providerSocket');
    // Provider agreement mapping is implemented in the mirror adapter; VoiceClient only retains provider-neutral event distribution.
    const providerAdapters = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayProviderAdapters.kt',
    );

    expect(voiceClient).toContain(
      'if (event.isFinal) "transcript_final" else "transcript_partial"',
    );
    expect(providerAdapters).toContain('if (input.languageHints.length() > 0)');
    expect(providerAdapters).toContain('put("language_hints_strict", false)');
    expect(providerAdapters).toContain('provider-conformance.json');
    expect(voiceClient).toContain(
      'failedProvider != null && !providerReady && !sentAnyAudio && !fallbackAttempted',
    );
    expect(voiceClient).toContain('asrDiagnostics.connectionAttemptEnded(providerFailure, retry)');
    expect(voiceClient).toContain(
      'PressayConnectionFailurePolicy.cooldownProvider(online, providerFailure, currentProvider)',
    );
    expect(voiceClient).not.toContain('MultipartBody');
    expect(voiceClient).not.toContain('createPersistentCapture');
    expect(voiceClient).not.toContain('.put("audioPath"');
    // The old automatic continuation has been removed; the complete recording is restored using explicit files, without reverting the old run or cursor.
    expect(voiceClient).not.toContain('recoverPending');
    expect(voiceClient).not.toContain('voice-recovery');
    // The keyboard retracts and only pauses the preheat, retaining unexpired tickets: No need to re-sign credentials every time it appears.
    expect(voiceClient).toContain('fun pauseWarm()');
    expect(voiceClient).toContain('providerFinalized && preReadyAudio.size() == 0');
    expect(voiceClient).toContain('capturedAudioBytes == sentAudioBytes');
    expect(voiceClient).toContain('drainAudio(includeTail = true)');
    expect(voiceClient).toContain('PRE_READY_AUDIO_MAX_MS = 20 * 1_000L');
    // The ticket budget is the generated shared one (10 s, hedged); no private copy in the IME.
    expect(voiceClient).toContain('.callTimeout(PressaySpeechTicket.TIMEOUT_MS');
    expect(voiceClient).not.toContain('TICKET_TIMEOUT_MS = 10 * 1_000L');
    expect(keyboard).not.toContain('setLocalComposerContext');
    // The keyboard has been folded but the confirmed oral statements have not been terminated; the input method will stop and organize the data instead of being discarded.
    const hide =
      keyboard
        .split('override fun onFinishInputView(finishingInput: Boolean) {')[1]
        ?.split('\n  }\n')[0] ?? '';

    expect(hide).toMatch(/if \(recording && voiceConfirmed\)\s*\{\s*voiceDetachedFromUi = true/u);
    expect(hide).not.toContain('voiceClient?.stop()');
    expect(hide).toContain('voiceClient?.pauseWarm()');
    // Entering the secure input during idle time also only pauses without losing tickets; only ongoing tasks are locally silenced.
    expect(keyboard).toContain('if (!recording) voiceClient?.pauseWarm()');
    // An unconfirmed candidate never started a capture: the idle client is only paused.
    expect(keyboard).toMatch(
      /if \(recording && pendingCapture == null\) \{\s+voiceClient\?\.abortForSecureInput\(\)/,
    );
    const destroy = keyboard.split('override fun onDestroy() {')[1]?.split('\n  }\n')[0] ?? '';

    expect(destroy).toContain('voiceClient?.stop()');
    expect(keyboard).toContain('ACTION_SCREEN_OFF');
    // Same rules for Android: IME only adds its own logs, and the host app module only adds its own logs.
    expectSourceToContain(runtime, 'it.write(JSONObject(line), policy)');
    expect(runtime).not.toContain('keyboardHistoryFile(ownerId), ');
    expect(runtime).not.toContain('mergeHistory');
    expect(runtime).not.toContain('SharedPreferences');
  });

  it('鸿蒙在清理录音状态前保留指令上下文，供请求和写回复核使用', () => {
    const command =
      read('harmony/entry/src/main/ets/ime/ImeController.ts').split('private runCommand(')[1] ?? '';
    expect(command).toMatch(
      /const writingContext = this.writingContext;\s*this.clearFrozenMaterial\(\);/,
    );
    expect(command).toMatch(/rewriteSelection\([^)]*this.locale\(\),\s*writingContext,/);
    expect(command).toContain(
      'JSON.stringify(writingContext) !== JSON.stringify(this.readWritingContext())',
    );
  });

  it('宿主正文读取限于选区、改写范围、指令前后文、口述旁证和写后观察', () => {
    const iosKeyboard = keyboardSources();
    const androidKeyboard = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );
    const androidVoice = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt',
    );
    const voiceFlow = read('src/services/voice-flow.ts');
    const apiClient = read('src/services/api-client.ts');

    // Undo / redo of the latest voice write is the one extra entry: at the tap only, the text before the cursor and
    // whether anything is selected, checked on device against what that run wrote. Never the text after the cursor.
    const iosUndo =
      iosKeyboard.split('func surfaceUndoDictation()')[1]?.split('func surfaceSetComposition')[0] ??
      '';
    expect(iosUndo.match(/documentContextBeforeInput/g)).toHaveLength(2);
    expect(iosUndo.match(/textDocumentProxy\.selectedText/g)).toHaveLength(2);
    expect(iosUndo).not.toContain('documentContextAfterInput');
    const androidUndo =
      androidKeyboard
        .split('override fun undoDictation()')[1]
        ?.split('override fun performReturn()')[0] ?? '';
    expect(androidUndo).toContain('getTextBeforeCursor(dictationUndo.undoWindow(), 0)');
    expect(androidUndo).toContain('getTextBeforeCursor(dictationUndo.redoWindow(), 0)');
    expect(androidUndo.match(/getSelectedText\(0\)/g)).toHaveLength(2);
    expect(androidUndo).not.toContain('getTextAfterCursor');

    // Besides that, context entry points: oral requests, written observations, and the rewrite range. The rewrite
    // range reader walks the cursor through the field (at T_confirm, again at write-back, and to check the cursor
    // before replacing), always through the single `rewriteWindow()` accessor. The main voice app does not read
    // from the host on its own. The walk trace (`proxyTrace()`) reads both windows once more, logging only their lengths
    // and a six-character edge.
    const iosWriting =
      iosKeyboard
        .split('private func readWritingContext()')[1]
        ?.split('private var frozenScope')[0] ?? '';
    expect(iosWriting).toContain('guard !secureInput');
    expect(iosWriting).toContain('suffix(PressayWritingWindow.before)');
    expect(iosWriting).toContain('prefix(PressayWritingWindow.after)');
    expect(androidKeyboard).toContain('connection.getTextBeforeCursor(beforeLimit, 0)');
    expect(androidKeyboard).toContain('connection.getTextAfterCursor(afterLimit, 0)');
    expect(androidKeyboard).toContain('commandHost == hostSessionGeneration');
    expect(androidKeyboard).toContain('commandCursor == hostSelectionStart');
    expect(androidKeyboard).toContain('writingContext == readWritingContext()');
    expect(iosKeyboard.match(/documentContextBeforeInput/g)).toHaveLength(3 + 2 + 1 + 1);
    expect(iosKeyboard.match(/documentContextAfterInput/g)).toHaveLength(3 + 1 + 1);
    const iosProxyTrace =
      iosKeyboard.split('private func proxyTrace() -> String {')[1]?.split('\n  }\n')[0] ?? '';
    expect(iosProxyTrace).toContain('String($0.suffix(6))');
    expect(iosProxyTrace).toContain('String($0.prefix(6))');
    expect(iosKeyboard).toContain('private func readFieldSnapshot()');
    expect(iosKeyboard).toContain('private func rewriteWindow() -> RewriteContext');
    // The selection area: T_press, write-back comparison, bounded snapshot from post-writing observation, and the
    // rewrite window, plus undo / redo.
    expect(iosKeyboard.match(/textDocumentProxy\.selectedText/g)).toHaveLength(4 + 2);
    const iosSnapshot =
      iosKeyboard
        .split('private func readFieldSnapshot()')[1]
        ?.split('private func startDictionaryObservation')[0] ?? '';

    expect(iosSnapshot).toContain('selected: textDocumentProxy.selectedText');
    expect(iosSnapshot).toContain('PressayDictionaryObservation.snapshot(');
    expect(iosKeyboard).not.toContain('contextPayload');
    expect(androidKeyboard.match(/getTextBeforeCursor\(1000, 0\)/g)).toHaveLength(1);
    expect(androidKeyboard.match(/getTextAfterCursor\(1000, 0\)/g)).toHaveLength(1);
    // The observation window of Android only reads bounded preconditions and postconditions and a complete selection area.
    expect(androidKeyboard).not.toContain('getExtractedText(');
    expect(androidKeyboard.match(/getTextBeforeCursor\(5000, 0\)/g)).toHaveLength(1);
    expect(androidKeyboard.match(/getTextAfterCursor\(5000, 0\)/g)).toHaveLength(1);
    const androidSnapshot =
      androidKeyboard
        .split('private fun readFieldSnapshot()')[1]
        ?.split('private fun startDictionaryObservation')[0] ?? '';

    expect(androidSnapshot).toContain('getSelectedText(0)');
    expect(androidSnapshot).toContain(
      'PressayDictionaryObservation.snapshot(before, selected, after)',
    );
    expect(androidKeyboard).toContain('private fun readFieldSnapshot()');
    // Both readSelectionOnce and writeAfterObservation have a single selection reading entry; the rewrite range
    // reuses the first. Undo / redo adds two.
    expect(androidKeyboard.match(/getSelectedText\(0\)/g)).toHaveLength(2 + 2);
    expect(androidKeyboard).toContain('readSelectionOnce()');
    // The rewrite range reads both sides of the cursor only through one bounded helper.
    expect(androidKeyboard.match(/getTextBeforeCursor\(limit, 0\)/g)).toHaveLength(1);
    expect(androidKeyboard.match(/getTextAfterCursor\(limit, 0\)/g)).toHaveLength(1);
    expect(androidKeyboard).toContain('val limit = PressayRewriteRangePolicy.CONTEXT_LIMIT');
    expect(androidVoice).not.toContain('getTextBeforeCursor');
    expect(androidVoice).not.toContain('context.toString()');
    // The `context` field is optional. In the case of old clients, the original path will still be used; no new protocol version number will be added.
    expect(androidVoice).not.toContain('protocolVersion');
    expect(voiceFlow).not.toContain('protocolVersion');
    expect(voiceFlow).toContain('context: encryptedContext');
    expect(apiClient).not.toContain("body.append('context'");
  });

  it('指令模式走 commands 契约：Android IME 自己请求，iOS 由主 App 请求；写回前重读比对', () => {
    const iosKeyboard = keyboardSources();
    const iosRuntime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const androidKeyboard = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );
    const androidRewrite = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayRewriteClient.kt',
    );
    const androidWire = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayWirePayloads.kt',
    );
    const appProvider = read('src/app/AppProvider.tsx');
    const apiClient = read('src/services/api-client.ts');

    // iOS keyboard does not change writing requests: actions and frozen selection are included in request.json, with the host app using stable transcription as the instruction request rewrite.
    expect(iosKeyboard).not.toContain('/api/v1/commands');
    expect(iosKeyboard).not.toContain('performRewrite');
    expect(iosRuntime).toContain('request["runMode"] = request.removeValue(forKey: "mode")');
    expect(appProvider).toContain("event.runMode === 'command'");
    expect(appProvider).toContain('executeCommand(');
    expect(apiClient).toContain('commandContract');
    // The Android IME has its own run, and the rewritten version is only registered in the wire serializer once.
    expect(androidRewrite).toContain('/api/v1/commands');
    expect(androidRewrite).not.toContain('editBody(');
    expect(androidWire).toContain('fun command(');
    expect(androidKeyboard).toContain('rewriteSelection(');
    expect(androidKeyboard).toContain('writeBackCommandModeResult(');
    expect(androidKeyboard).toContain('PressayCommandModePolicy.canWriteBack(');
    expect(androidKeyboard).not.toContain('performRewrite');
  });

  it('语音面单一点按语义与录音让位', () => {
    const voice = code(read('src/keyboard/VoiceFace.tsx'));
    const keyboard = keyboardSources();
    // There are no microphone capsules on the keyboard: Capsules are only located on the voice surface.
    expect(code(read('src/keyboard/TypingFace.tsx'))).not.toContain('voicePressIn');
    // The pressing and lifting of the capsule are left to the native implementation. The timestamp is taken from the clock provided by the touch event. Whether it is a single press or a long press is determined only in the native implementation.
    expectSourceToContain(voice, 'onPressIn(timestamp(event));');
    // Lift the additional keyboard coordinates: The translation target is selected based on this to determine which language it falls under.
    expectSourceToContain(voice, 'onPressOut(timestamp(event), false, ...point(event));');
    expectSourceToContain(voice, 'onPressOut(timestamp(event), true, ...point(event));');
    // The "Help Me Write" key is the unique entry point for the command mode: pressing and releasing the key results in the same action being handed over to the native system, without any touch detection in RN.
    // Wrap a layer to record "the key remains pressed without movement", and transfer the timestamp and cancellation flag as they are.
    expectSourceToContain(voice, 'props.onCommandPressIn(timestamp);');
    expectSourceToContain(voice, 'props.onCommandPressOut(timestamp, cancelled, x, y);');
    // Confirm the translation only after releasing from a certain language; all other actions are subject to native adjudication. Choose either one, and do not cancel before confirming.
    const app = code(read('src/keyboard/KeyboardApp.tsx'));

    expect(app).toContain('if (language) host.voiceTranslate(timestamp, language);');
    expect(app).toContain('else host.voicePressOut(timestamp, cancelled);');
    // Same for the rewrite range: a range confirms, anything else is a plain release adjudicated natively.
    expect(app).toContain('if (scope) host.commandRange(timestamp, scope);');
    expect(app).toContain('else host.commandPressOut(timestamp, cancelled);');
    // The voice interface has only one main button: return. Use a neutral keycap for this button, avoiding using dark primary keys on the touch surface.
    const returnKey = voice.split('onTap={props.onReturn}')[0].split('<RoundKey').at(-1) ?? '';

    expect(returnKey).not.toContain('returnFill');
    // During the preparation, recording, and organization phase, the return, ⌫, and @ symbols fade out completely without any movement. That line is reserved for the recording prompt.
    expectSourceToContain(voice, "pointerEvents={voice.runActive ? 'none' : 'box-none'}");
    expectSourceToContain(
      voice,
      'keys.interpolate({inputRange: [0, 0.5, 1], outputRange: [1, 0, 0]})',
    );
    expectSourceToContain(voice, '{promptOf(voice)}');
    // The recording capsule grows into a large circle with the center as the core, while the vertical lines remain inside the circle; the halo only appears after the large circle is formed.
    expectSourceToContain(voice, "overflow: 'hidden'");
    expectSourceToContain(
      voice,
      'const targetHeight = recording ? VOICE_RECORDING_DIAMETER : VOICE_CAPSULE_HEIGHT;',
    );
    expectSourceToContain(
      voice,
      "buttonBox: {position: 'absolute', left: 0, height: VOICE_BUTTON_BOX, alignItems: 'center', justifyContent: 'center'}",
    );
    expectSourceToContain(voice, '{recording && grown ? (');
    // The large circle moves with the sound: the vertical bars, the body's magnification, and the halo are all calculated from the volume using the same algorithm (voice-level.ts).
    expectSourceToContain(voice, 'const values = latest.current;');
    expect(code(read('src/keyboard/KeyboardApp.tsx'))).toContain(
      'bars.current = nextBars(bars.current, level, elapsed);',
    );
    expectSourceToContain(
      voice,
      'Animated.timing(pulse, {toValue: pulseScale(center), duration: VOICE_PULSE_MS, useNativeDriver: true})',
    );
    expectSourceToContain(
      voice,
      'Animated.timing(glow, {toValue: glowScale(center), duration: VOICE_GLOW_MS, useNativeDriver: true})',
    );
    // Text position: The title line contains text only when the capsule is not deformed. The recording prompt and the maximum outer edge of the glow are spaced at the same distance as the title line. The organized text is written on the capsule.
    // The edit layout (command with material) writes its own title and hint next to the small circle instead.
    expectSourceToContain(
      voice,
      'top: layout.promptTop, width, opacity: editing ? 0 : promptOpacity',
    );
    expectSourceToContain(
      voice,
      "const UNTITLED: readonly VoicePresentation['state'][] = ['listening', 'refining', 'connecting', 'choosing'];",
    );
    expectSourceToContain(voice, "return UNTITLED.includes(voice.state) ? '' : voice.text;");
    expectSourceToContain(voice, "return voice.state === 'listening' ? voice.text : '';");
    expectSourceToContain(voice, '{titleOf(voice)}');
    // The organized capsule follows Pressay's own form: standby size, a line of text, a progress bar from left to right at the bottom, without added glow.
    expectSourceToContain(
      voice,
      'const targetWidth = recording ? VOICE_RECORDING_DIAMETER : VOICE_CAPSULE_WIDTH;',
    );
    expectSourceToContain(
      voice,
      '<KText numberOfLines={1} style={[styles.capsuleLabel, {color: content}]}>{label.current}</KText>',
    );
    expectSourceToContain(
      voice,
      'transform: [{translateX: progress.interpolate({inputRange: [0, 1], outputRange: [0, VOICE_CAPSULE_WIDTH]})}]',
    );
    expectSourceToContain(
      voice,
      'return Animated.timing(progress, {toValue: ratio, duration, useNativeDriver: true});',
    );
    expectSourceToContain(
      voice,
      'Animated.timing(bars[index]!, {toValue: barHeight(value), duration: VOICE_BAR_MS, easing: Easing.linear, useNativeDriver: true})',
    );
    expectSourceToContain(
      voice,
      'transform: [{scaleY: height.interpolate({...range, outputRange: [0, VOICE_BAR_MAX - VOICE_BAR_MIN]})}]',
    );
    // Success reports without any output, progress is recorded completely, and it serves as a confirmation: both ends report success; failures are handled by reading the prompt in the top bar.
    expectSourceToContain(voice, "if (before === 'refining' && state === 'success') {");
    // Return to standby is a gradual transition: after walking full, the two sets of content—arrangement and standby—transition smoothly, with only the transparency changing.
    expectSourceToContain(
      voice,
      'Animated.timing(settle, {toValue: 1, duration: VOICE_SETTLE_MS, useNativeDriver: true})',
    );
    expect(keyboard).toContain('case .success:\n      state = "success"');
    const iosTransition =
      keyboard
        .split('private func transitionVoicePanel(')[1]
        ?.split('voiceFeedbackWorkItem?.cancel()')[0] ?? '';

    expect(iosTransition).toContain(
      'showFailureNotice(message, opensApp: opensApp, upgrade: upgrade)',
    );
    const androidStatus =
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt')
        .split('private fun setStatus(')[1]
        ?.split('\n  }\n')[0] ?? '';

    expect(androidStatus).toContain(
      'showNotice(NoticeKind.FAILURE, failure, null, FAILURE_NOTICE_MS)',
    );
    const iosRefining =
      keyboard.split('case .stopping, .refining:')[1]?.split('case .needsApp:')[0] ?? '';

    expect(iosRefining).toContain('text = localized("refining")');
    const androidVoice =
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt')
        .split('private fun voicePresentation(): JSONObject {')[1]
        ?.split('\n  }\n')[0] ?? '';

    expect(androidVoice.match(/state = "refining"/gu)).toHaveLength(1);
    expect(androidVoice).toContain('text = tr(R.string.status_refining)');
    // @ Long press to extend a punctuation bar to the left from the original position; clicking still allows input of @.
    expectSourceToContain(voice, 'PUNCTUATION_HOLD_MS = 300');
    expectSourceToContain(voice, "} else onText('@');");
    // "return" is a text key, not an icon key. "label" follows the host's returnKeyType; there are only eight possible values.
    expect(keyboard).toContain('textDocumentProxy.returnKeyType');
    expect(keyboard).toContain('case .send: return "send"');
    // The host must acknowledge the self-defined height (stack repair); long oral presentations are not fixed by a deadline, and the deadline is postponed as activities progress.
    expect(keyboard).toContain('inputView?.allowsSelfSizing = true');
    expect(keyboard).toContain('extendResultDeadline');
    // Empty transcription is not a failure: when pressed without a response, it returns to standby silently, without reporting errors or recording history. Decision-making is based on semantic testing and JSON-based locking.
    // (NSNull is read back as null; any attempt to use nil will result in all failures.) Only the wiring is locked here.
    expect(keyboard).toContain(
      'PressayKeyboardRunResultPolicy.isEmptyTerminal(text: result["text"], error: result["error"])',
    );
    expect(keyboard).not.toContain('result["error"] == nil');
    expect(keyboard).toContain('self.resetVoiceControls(feedback: .idle)');
    // Testing cases are a type of command rewriting: without a language panel, nor action bars.
    expect(keyboard).not.toContain('presentLanguageList');
    expect(surfaceSources()).not.toContain('search_language');
  });

  it('没有完全访问时点语音键不进入准备，就地提示去开启', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    const pressIn = keyboard.slice(
      keyboard.indexOf('func surfaceVoicePressIn'),
      keyboard.indexOf('func surfaceVoicePressOut'),
    );
    expectAppearsBefore(pressIn, 'guard hasFullAccess else', 'transitionVoicePanel(to: .arming)');

    expect(keyboard).toContain('self.openAppFromNotice("app-settings:")');
    for (const locale of ['en', 'zh-Hans', 'zh-Hant']) {
      const strings = read(`ios/PressayKeyboard/${locale}.lproj/Localizable.strings`);
      expect(strings).toContain('"full_access_required_notice"');
      expect(strings).toContain('"open_settings_action"');
    }
  });
});
