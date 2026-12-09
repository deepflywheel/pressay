import colors from '../../src/ui/discord-colors.generated.json';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  hostIdentityM,
  sourcesIn,
  keyboardSources,
  surfaceSources,
} from '../support/mobile-source';

const { darkColors, lightColors } = colors;

describe('iOS 语音唤起与宿主回程', () => {
  it('键盘唤起只靠跳转与面内引导：不发系统通知，跳转未获确认即落打开引导', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const bridge = read('ios/PressayMobile/PressayMobileRuntimeBridge.m');
    const attention = keyboard.slice(
      keyboard.indexOf('private func requestHostAppAttention'),
      keyboard.indexOf('private func hostAppBundleIdentifier'),
    );
    const opener = keyboard.slice(
      keyboard.indexOf('private func openMainApp(_ raw: String'),
      keyboard.indexOf('private func hostAppBundleIdentifier'),
    );
    const didBecomeActive = runtime.slice(
      runtime.indexOf('@objc private func applicationDidBecomeActive'),
      runtime.indexOf('@objc private func applicationDidEnterBackground'),
    );
    const emitPending = runtime.slice(
      runtime.indexOf('private func emitPendingKeyboardRequest'),
      runtime.indexOf('private func discardAbandonedKeyboardRun'),
    );

    // Neither the keyboard nor the host app touches the notification center, and the host app no longer requests notification permissions.
    for (const source of [keyboard, runtime]) {
      expect(source).not.toContain('import UserNotifications');
      expect(source).not.toContain('UNUserNotificationCenter');
    }

    expect(bridge).not.toContain('requestNotificationPermission');
    expect(read('src/native/mobile-runtime.ts')).not.toContain('requestNotificationPermission');
    expect(keyboard).not.toContain('open_pressay_notification');

    // The system immediately switches to internal guidance if the system is not turned on or there is no confirmed way to turn it on in the chain; the host app takes over and does not fall back.
    expect(attention).toContain('openMainAppForRecovery { [weak self] in');
    expect(attention).toContain(
      'guard let self, self.activeRequestId == requestId, !Self.hostAppClaimed(requestId) else { return }',
    );
    expect(attention).toContain('self.transitionVoicePanel(to: .needsApp)');
    expect(opener).toContain('guard !success else { return }');
    expect(opener.match(/onUnconfirmed\(\)/gu)?.length ?? 0).toBe(3);

    // When the app becomes active, first write phase.json=preparing claim, then hand it over to JS.
    expectAppearsBefore(
      didBecomeActive,
      'claimKeyboardWakeRequest(activeRequestId)',
      'emitPendingKeyboardRequest()',
    );
    // When the App is already active, only a Darwin prompt will be received; claims cannot wait for the JS listener.
    expectAppearsBefore(
      emitPending,
      'claimKeyboardWakeRequest(requestId)',
      'guard keyboardRequestListening else',
    );

    expect(emitPending).toContain('if captureCapableNow { claimKeyboardWakeRequest(requestId) }');
    expect(runtime).toContain('persistKeyboardPhase(.preparing, requestId: requestId)');
  });

  it('唤起重申有上界，用尽后只留面内引导（standby「一次口述至多一条」的提醒次数口径）', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    // The identifier deduplication ensures that there is at most one entry in the notification center; if there is a duplicate with the same id, an additional reminder will be sent.
    // When the host app fails to respond, a non-limitative repetition will cause the user to be notified every 2.5 seconds.
    expect(keyboard).toContain('hostWakeReassertLimit');
    expect(keyboard).toContain('self.hostWakeReassertCount < Self.hostWakeReassertLimit');
    expect(keyboard).toContain('self.hostWakeReassertCount += 1');
    // Must stop in the inner guidance after exhaustion, rather than silently doing nothing.
    const loop = keyboard.slice(
      keyboard.indexOf(
        'if !self.stopRequested, self.voiceConfirmedAtTicks != 0, self.lastPhase == nil',
      ),
      keyboard.indexOf('if self.stopRequested,'),
    );

    expect(loop).toContain('transitionVoicePanel(to: .needsApp)');
    // Budget is settled per run: Each new run and the final state must be reset to zero; otherwise, the second oral statement inherits the previous balance.
    expect(keyboard.match(/hostWakeReassertCount = 0/gu)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it('冷启动的跳转在点按确认之后发出，候选未确认前不重申', () => {
    const keyboard = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));
    // Press and only remember to jump, not jump immediately: Press and jump, the keyboard cannot be released after the system switches off, and the confirmation will never be saved.
    const start = keyboard
      .split(
        'private func startRecording(auth: PressayStore.AuthSnapshot, haptics: Bool = true) {',
      )[1]!
      .split('\n  }\n')[0]!;

    expect(start).toContain('hostWakeOnCommit = true');
    expect(start).not.toContain('requestHostAppAttention(requestId)');
    // Only jump after confirmation of disk landing.
    const commit = keyboard.split('private func commitRecording(')[1]!.split('\n  }\n')[0]!;
    expectAppearsBefore(
      commit,
      'postRequest(action: "commit", requestId: requestId)',
      'requestHostAppAttention(requestId)',
    );
    // Reiterate only after confirmation; the jump marker is reset along with the run status.
    expect(keyboard).toContain(
      'if !self.stopRequested, self.voiceConfirmedAtTicks != 0, self.lastPhase == nil, Date() >= self.stopWakeDeadline {',
    );
    expect(keyboard.match(/hostWakeOnCommit = false/gu)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it('点结束后的补跳只在主 App 未推进相位时发生，空终态 idle 也算已接手', () => {
    const keyboard = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));
    // The determination is made phase by phase through semantic testing. Here, only the wiring is locked; phase-by-phase elimination is used to exclude any missed runs during idle periods. Each run is brought away from the host (verified with real devices).
    expect(keyboard).toContain(
      '!PressayKeyboardStopWakePolicy.mainAppAcknowledgedStop(lastPhase: self.lastPhase)',
    );
    expect(keyboard).not.toContain('self.lastPhase != .failed');
  });

  it('跳转判据是 PiP 采音资格，不是主 App 进程存活', () => {
    const keyboard = keyboardSources();
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    // The qualification does not apply when the host app is in the foreground but without a PiP; the keyboard determines whether to record in place or navigate based on the PiP status.
    expect(runtime).toContain(
      'defaults.set(pictureInPicture.isActive, forKey: "standby_pip_active")',
    );
    expect(keyboard).toContain('defaults.bool(forKey: "standby_pip_active")');
  });

  it('回程结果交给界面：跳成只露品牌页，品牌页与原生启动屏同构', () => {
    const runtime = code(read('ios/PressayMobile/PressayMobileRuntime.swift'));

    expect(runtime).toContain('"PressayKeyboardHandoff"');
    const settle = runtime
      .split('private func returnToHostWhenCarrierSettled')[1]
      .split('\n  }\n')[0];
    // Both return paths report "whether it was successfully jumped or not"; the slide-back guidance is triggered by it.
    expect(
      settle.match(
        /PressayHostReturn\.returnToHostIfRequested \{ opened in self\.publishKeyboardHandoff\(returned: opened\) \}/gu,
      ),
    ).toHaveLength(2);

    // During cold start, there should be no visible transition from the startup screen to the brand page: geometric and color alignment should be checked item by item in the storyboard.
    const storyboard = read('ios/PressayMobile/LaunchScreen.storyboard');

    expect(storyboard).toMatch(/<constraint firstAttribute="width" constant="82"/u);
    expect(storyboard).toMatch(
      /firstItem="launch-mark" firstAttribute="centerY"[^>]*constant="-36"/u,
    );
    expect(storyboard).toMatch(
      /firstItem="launch-wordmark" firstAttribute="top"[^>]*constant="16"/u,
    );
    // The font is a curved outline in the resource directory, not the system font used for "Pressay" (brand/logo/「consumption」).
    expect(storyboard).toContain('image="LaunchWordmark"');
    expect(storyboard).toMatch(
      /<constraint firstAttribute="width" constant="114" id="wordmark-width"/u,
    );
    expect(storyboard).toMatch(
      /<constraint firstAttribute="height" constant="28" id="wordmark-height"/u,
    );
    expect(storyboard).not.toMatch(/<label\b|fontDescription|text="Pressay"/u);
    expect(storyboard).toContain('<color key="backgroundColor" name="LaunchBackground"/>');
    const assetRoot = 'ios/PressayMobile/Images.xcassets';
    const colors = JSON.parse(read(`${assetRoot}/LaunchBackground.colorset/Contents.json`)).colors;
    const images = JSON.parse(read(`${assetRoot}/LaunchWordmark.imageset/Contents.json`)).images;
    for (const [appearance, palette, filename] of [
      [undefined, lightColors, 'LaunchWordmark.svg'],
      ['dark', darkColors, 'LaunchWordmarkDark.svg'],
    ] as const) {
      const color = colors.find(
        (entry: { appearances?: { value: string }[] }) =>
          entry.appearances?.[0].value === appearance,
      );
      const rgb = ['red', 'green', 'blue']
        .map((channel) =>
          Math.round(Number(color.color.components[channel]) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
      expect(`#${rgb}`).toBe(palette.background);
      expect(
        images.find(
          (entry: { appearances?: { value: string }[] }) =>
            entry.appearances?.[0].value === appearance,
        ).filename,
      ).toBe(filename);
      expect(read(`${assetRoot}/LaunchWordmark.imageset/${filename}`)).toContain(
        `fill="${palette.foreground.toUpperCase()}"`,
      );
    }
    const handoff = code(read('src/app/screens/KeyboardHandoffScreen.tsx'));
    for (const fact of [
      'MARK_SIZE = 82',
      'NAME_GAP = 16',
      'NAME_HEIGHT = 28',
      'NAME_WIDTH = 114',
      '-(36 -',
      'backgroundColor: theme.background',
      'tintColor: theme.foreground',
      "{uri: 'LaunchMark'}",
      "{uri: 'LaunchWordmark'}",
    ]) {
      expectSourceToContain(handoff, fact);
    }

    expect(handoff).not.toMatch(/fontSize|fontWeight|>Pressay</u);
  });

  it('强杀后的冷启动一次到位：补做到前台的第一件事，且不把新进程刚认领的 run 判成遗物', () => {
    const keyboard = keyboardSources();
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    // "Go to Frontend" based on application status rather than events: This module is delayed during cold start.
    // DidBecomeActive was created only now; it must be reclaimed in the foreground, a PiP must be established, and the consumption must be started upon readiness.
    const observing = code(runtime).split('override func startObserving()')[1].split('\n  }\n')[0];

    expect(observing).toContain('UIApplication.shared.applicationState == .active');
    expect(observing).toContain('self.applicationDidBecomeActive()');
    // Survival evidence takes heartbeats and phase writes, with the newer one taking precedence: cold start first, then heartbeats. Only looking at heartbeats would be sufficient.
    // The newly managed run was deleted (real device confirmation: deleted within 0.1 seconds after claiming).
    const ownerGone = code(keyboard).split('private func isRunOwnerGone')[1].split('\n  }\n')[0];

    expect(ownerGone).toContain('PressayRunStore.phaseUpdatedAt(requestId: requestId)');
    expect(ownerGone).toContain('max(beat, claimedAt)');
  });

  it('开录请求只在 JS 订阅了这一种事件之后投递，不依赖各处订阅的先后', () => {
    const runtime = code(read('ios/PressayMobile/PressayMobileRuntime.swift'));
    // Actual testing: The version rejection event was subscribed before the interface was ready. The module replayed the start/commit on the spot, based on "any subscriber".
    // No recipient, no re-dropping in the same process — cold start with no mic activation, no callback, keyboard remains in false listening mode until the timeout.
    const emitPending = runtime
      .split('private func emitPendingKeyboardRequest()')[1]
      .split('private func emitPendingQuotaNoticeAck()')[0];
    expect(emitPending).toContain('guard keyboardRequestListening else { return }');
    expect(emitPending).not.toMatch(/guard hasListeners\b/u);
    const addListener = runtime
      .split('override func addListener(_ eventName: String!)')[1]
      .split('\n  }\n')[0];
    expect(addListener).toContain('super.addListener(eventName)');
    expect(addListener).toContain(
      'guard eventName == "PressayKeyboardVoiceRequest" else { return }',
    );
    expectAppearsBefore(
      addListener,
      'self.keyboardRequestListening = true',
      'self.emitPendingKeyboardRequest()',
    );
    const stopObserving = runtime.split('override func stopObserving()')[1].split('\n  }\n')[0];
    expect(stopObserving).toContain('keyboardRequestListening = false');
  });

  it('键盘里的滚动视图关闭系统滚动边缘效果，候选字不被渐变模糊盖住', () => {
    const host = code(read('ios/PressayKeyboard/KeyboardSurfaceHost.mm'));
    const disable = host
      .split('static void PressayDisableScrollEdgeEffects(void)')[1]
      .split('\n}\n')[0];
    expect(disable).toContain('@available(iOS 26.0, *)');
    for (const edge of ['top', 'left', 'bottom', 'right'])
      expect(disable).toContain(`scrollView.${edge}EdgeEffect.hidden = YES;`);
    // The scroll view within the surface is dynamically established with character groups: it must be set up in the factory, rather than being configured individually for a specific view.
    const once = host.split('dispatch_once(&once, ^{')[1].split('});')[0];
    expect(once).toContain('PressayDisableScrollEdgeEffects();');
  });

  it('键盘跳来却没带宿主身份：不当成主 App 自己的输入框，回程落滑回引导', () => {
    const delegate = code(read('ios/PressayMobile/AppDelegate.swift'));
    // Device Test: After returning to the host, the host identity cannot be read from the keyboard. After the host app is killed again, pressing the voice button results in a jump without the host information.
    // Originally reported as unknown, the interface assumed that the 'host app' was in the foreground, leading to no display of the brand page or guidance. Users remained on the home page while the audio was running.
    const capture = delegate
      .split('static func captureLaunchURL(_ url: URL)')[1]
      .split('\n  }\n')[0];
    expect(capture).toContain(
      'unidentifiedJumpAt = pendingHostBundleIdentifier == nil && url.host == "standby-recovery" ? Date() : Date.distantPast',
    );
    const hostKind = delegate.split('static var hostKind: String {')[1].split('\n  }\n')[0];
    expect(hostKind).toContain(
      'if hasPendingHost || Date().timeIntervalSince(unidentifiedJumpAt) <= pendingTTL { return "other" }',
    );
    const returning = delegate
      .split('static func returnToHostIfRequested')[1]
      .split('UIApplication.shared.open')[0];
    expectAppearsBefore(returning, 'unidentifiedJumpAt = Date.distantPast', 'completion(false)');
  });

  it('指令写回：扩展重建后确认不了发起身份时只核对选区，不直接降级', () => {
    const keyboard = code(keyboardSources());
    // Actual testing on real device: After killing the host app and clicking "Help me write", the necessary jump occurred. Upon returning, the keyboard was reset, the input document identifier changed, and the host identity became empty.
    // Under the original rules, the result must be copied to the clipboard.
    const restore = keyboard
      .split('private func restorePendingRequestIfNeeded()')[1]
      .split('private func requestFile')[0];
    expect(restore).toContain('commandRunRestored = true');
    const apply = keyboard
      .split('private func applyCommandModeResult(')[1]
      .split('private func landResultInHistory')[0];
    expect(apply).toContain('PressayCommandModePolicy.originConfirmed(');
    expect(apply).toContain('rebuilt: commandRunRestored');
    expect(apply).toContain('currentSelection: secureInput ? nil : textDocumentProxy.selectedText');
    const semantics = code(read('ios/Shared/PressayMobileSemantics.swift'));
    const confirmed = semantics.split('static func originConfirmed(')[1].split('\n  }\n')[0];
    expect(confirmed).toContain(
      'if let recorded { return recorded.app == currentApp && recorded.document == currentDocument }',
    );
    expect(confirmed).toContain('return rebuilt');
  });

  it('主 App 被杀后点结束：键盘静默回待命，不报错', () => {
    const keyboard = code(keyboardSources());
    const ownerGoneBranch = keyboard
      .split('if self.isRunOwnerGone(requestId) {')[1]
      .split('return\n')[0];

    expect(ownerGoneBranch).toContain('self.resetVoiceControls(feedback: .idle)');
    expect(ownerGoneBranch).not.toContain('.failure(');
  });

  it('回到宿主只走公开降级，且不早于开录确认', () => {
    const keyboard = keyboardSources();
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const appDelegate = read('ios/PressayMobile/AppDelegate.swift');

    // Host identity comes from PressayHostIdentity.m; keyboard-side read-only result.
    expect(keyboard).toContain('forKey: "keyboard_host_bundle_id"');
    // The scope of the host identity is the process, not the order of execution: callbacks are delivered asynchronously via XPC, and the connection is established earlier than `+load`.
    // Determine by "capture time later than session start time" to randomly discard the newly obtained true identity (verified by real devices).
    expect(hostIdentityM()).toContain('forKey:@"keyboard_host_bundle_id_pid"');
    expect(code(keyboard)).toContain('capturedPid == Int(getpid())');
    expect(code(keyboard)).not.toContain('sessionStartedAt');
    const hostIdentity = hostIdentityM();
    // Drainage: The shared arbitration client is empty in the extension. It must be constructed and connected manually; otherwise, the callback will trigger zero.
    expect(hostIdentity).toContain('initWithShouldConnect:');
    expect(hostIdentity).toContain('startConnection');
    expect(hostIdentity).toContain('PressayRetainedArbiterClient = client');
    expect(hostIdentity).toContain('sourceBundleIdentifier');
    // The hook must occur during the image loading period, before any view controller.
    expect(hostIdentity).toContain('+ (void)load');
    // But Jianlian **cannot** do this in `+load`: at that moment, runloop has not been turned, the keyboard session does not exist, and what is created is...
    // Orphan client that receives no events, and the actual valid connection is blocked due to reentrancy protection.
    // (Actual device verification: Connection established successfully, zero client change callbacks triggered). The connection only hangs the keyboard during the lifecycle.
    // Only direct calls at the top level of `+load` are prohibited; using calls within the lifecycle hooks that it installs is the correct approach.
    // Therefore, indentation is used to distinguish between top-level statements, which are indented 2 spaces, and block-level statements, which are indented deeper.
    const directConnect = code(hostIdentity)
      .split('+ (void)load {')[1]
      .split('\n')
      .filter((line) => /^ {0,4}PressayEnsureArbiterConnection\(\);/.test(line));

    expect(directConnect).toEqual([]);
    expect(hostIdentity).toContain('viewWillAppear:');
    // When switching hosts, a new controller will be created for the same process, and the old connection will no longer send callbacks. Each session must be rebuilt entirely.
    // And forget the previous host: before the new callback arrives, it's better to proceed with the guidance than to make a mistake in the App.
    // (Actual testing on real device: Process 7921 is fully functional. After entering WeChat, there is no callback, and the old values are reset to the memo.)
    expect(hostIdentity).toContain('PressayRenewArbiterConnection');
    expect(hostIdentity).toContain('removeObjectForKey:PressayHostBundleIdKey');
    // The shared instance is owned by UIKit. Disabling it will affect the arbitration chain that controls the system keyboard, and you can only rebuild the custom version.
    expect(hostIdentity).toContain('if (!PressayArbiterClientIsShared');
    // Full runtime search, skipping the entire process if missing; no forced unpacking or hard chaining of private symbols.
    expect(hostIdentity).toContain('if (target == Nil)');
    expect(hostIdentity).toContain('if (method == NULL)');
    // This non-public content is only allowed to appear in this file and must not be disseminated to recording, delivery, or status release paths.
    for (const forbidden of ['_UIKeyboardArbiter', 'LSApplicationWorkspace', 'proc_pidpath']) {
      expect(code(keyboard)).not.toContain(forbidden);
      expect(code(runtime)).not.toContain(forbidden);
    }
    // The host app opens the host using only public interfaces: Non-public implementations that directly open based on the bundle id caused issues in 1.0.4 build 51.
    // Rejected by the App Store automatic scanning according to criterion 2.5.1.
    for (const file of sourcesIn('ios/PressayMobile', ['.swift', '.m', '.mm', '.h'])) {
      for (const forbidden of [
        'LSApplicationWorkspace',
        'openApplicationWithBundleID',
        'defaultWorkspace',
      ]) {
        expect(code(read(file)), `${file} 引用了 ${forbidden}`).not.toContain(forbidden);
      }
    }

    // Jumping back will cause the host app to exit the foreground; it must be done after the engine actually starts running—check it directly.
    // In the `.success` branch of startAudioCapture, instead of using the order of calls adjacent to it as a proxy:
    // That approach will lock out the irrelevant order of "the status surface before the return journey".
    expect(runtime).toContain('PressayHostReturn.returnToHostIfRequested {');
    const captureSucceeded = code(runtime)
      .split('self.startEngineAsync { result in')[1]
      .split('case .failure')[0];
    // After the recording is confirmed and the PiP is established, returning to the main thread is the next step:
    // In actual testing, placing it after cross-process creation delays it by about 1 second.
    expect(captureSucceeded).toContain('self.returnToHostWhenCarrierSettled()');
    const settle = code(runtime)
      .split('private func returnToHostWhenCarrierSettled')[1]
      .split('\n  }\n')[0];
    // Cold start recording often occurs before PiP arrives: Backoff will be initiated after this process is completed, otherwise PiP will never be able to be established again.
    // The next click requires a jump (real device evidence: after a strong kill, three clicks are needed); there is an upper limit on waiting time, and users cannot be left in the host app.
    expect(settle).toContain('armPictureInPictureIfNeeded(then: returnOnce)');
    expect(settle).toContain('Self.carrierSettleLimitSeconds');
    // To establish a re-request during an ongoing process, it cannot be interrupted and started over.
    expect(code(read('ios/PressayMobile/PictureInPictureStandby.swift'))).toContain(
      'if let pending = pendingStart',
    );
    // Whether it succeeds or not is determined by the system's reported opening result. The slide back to the guide only occurs when it is not opened.
    expect(code(appDelegate)).toContain('UIApplication.shared.open(url, options: [:]) { opened in');
  });

  it('主 App 采用场景生命周期，跳转链接冷热两条都交给宿主身份读取', () => {
    const appDelegate = code(read('ios/PressayMobile/AppDelegate.swift'));
    const infoPlist = read('ios/PressayMobile/Info.plist');

    // Apps without scene lists since the iOS 27 SDK cannot run on iOS 27 (confirmed by simulator).
    const manifest = infoPlist.slice(infoPlist.indexOf('<key>UIApplicationSceneManifest</key>'));

    expect(manifest).toContain('<key>UIWindowSceneSessionRoleApplication</key>');
    expect(manifest).toContain('<string>PressaySceneDelegate</string>');
    expect(appDelegate).toContain('@objc(PressaySceneDelegate)');
    // Window to Scene: RCTAppDelegate creates a new window without a scene, which is equivalent to two root views.
    expect(appDelegate).toContain('self.automaticallyLoadReactNativeWindow = false');
    expect(appDelegate).toContain('UIWindow(windowScene: windowScene)');

    // Under the scene lifecycle, both the app-level openURL and the links in launchOptions will no longer appear.
    // It's left behind, leading to the assumption that cold start issues have been addressed.
    expect(appDelegate).not.toContain('open url: URL');
    expect(appDelegate).not.toContain('launchOptions?[.url]');
    const connect = appDelegate
      .split('willConnectTo session: UISceneSession')[1]
      .split('\n  }\n')[0];

    expect(connect).toContain('connectionOptions.urlContexts.first?.url');
    expect(connect).toContain('PressayHostReturn.captureLaunchURL(launchURL)');
    const reopen = appDelegate.split('openURLContexts URLContexts')[1].split('\n  }\n')[0];

    expect(reopen).toContain('PressayHostReturn.captureLaunchURL(context.url)');
  });

  it('宿主 scheme 表只打开不查询，因此不受查询白名单 50 条上限约束', () => {
    const appDelegate = read('ios/PressayMobile/AppDelegate.swift');
    const infoPlist = read('ios/PressayMobile/Info.plist');

    const table = appDelegate.slice(appDelegate.indexOf('static let hostSchemes'));
    const entries = [...table.matchAll(/^\s*"([^"]+)": "([^"]+)",$/gm)];

    expect(entries.length).toBeGreaterThan(50);
    // When the same bundle id is written twice, Swift dictionary literals crash at runtime, rather than generating a compilation error.
    const bundleIds = entries.map((match) => match[1]);

    expect(new Set(bundleIds).size).toBe(bundleIds.length);

    // Queries are restricted by a whitelist and limited to 50 items; any excess will be silently ignored. The query itself is not restricted, so only queries without restrictions are performed.
    expect(code(appDelegate)).not.toContain('canOpenURL');
    expect(infoPlist).not.toContain('LSApplicationQueriesSchemes');
  });

  it('待命失效时键盘点击直接跳转打开主 App，并保留明确的打开引导降级', () => {
    const keyboard = keyboardSources();
    const entitlements = read('ios/PressayMobile/PressayMobile.entitlements');
    const keyboardZh = read('ios/PressayKeyboard/zh-Hans.lproj/Localizable.strings');
    const provider = read('src/app/AppProvider.tsx');
    const router = read('src/app/App.tsx');
    const guide = read('src/app/screens/KeyboardReturnScreen.tsx');

    expect(keyboard).not.toContain('extensionContext.open');
    expect(keyboard).not.toContain('prepareAutomaticKeyboardWarmup()');
    // Solid Microphone = The host app is ready to speak directly. Hollow = This time, it needs to be switched to the app first; the screen-reader value will be explained later.
    expect(keyboard).toContain('"micFilled": serviceActive');
    expect(keyboard).toContain('ready != lastRenderedServiceReady');
    expect(surfaceSources()).toContain("voice.micFilled ? 'mic' : 'mic-outline'");
    expect(surfaceSources()).toContain("capsuleReady: '已就绪，无需切换 App'");
    expect(surfaceSources()).toContain("capsuleSwitchRequired: '本次口述需要先切换 App'");
    expect(keyboardZh).toContain('"capsule_needs_app" = "先打开 Pressay"');
    // READY: Only the host app is on standby by default + heartbeat definition; no concept of lease expiration.
    expect(keyboard).not.toContain('keyboard_service_expires_at');
    expect(keyboard).toContain('markVoiceStandbyRecoveryRequested()');
    expect(keyboard).toContain('voice_standby_recovery_requested_at');
    expect(keyboard).not.toContain('now + 300');
    // Control Plane jump recovery: responder chain openURL opens pressay://, failure downgrade.
    expect(keyboard).toContain('openMainAppForRecovery');
    expect(keyboard).toContain('NSSelectorFromString("openURL:")');
    // iOS 26 forces the deprecated openURL to return false (real device logs confirm "BUG IN CLIENT OF")
    // UIKIT ... Force returning false", the jump must use the modern API with completion.
    expect(keyboard).toContain('application.open(url, options: [:])');
    expect(keyboard).toContain('pressay://standby-recovery');
    expect(code(keyboard)).not.toContain('sharedApplication');
    expect(code(keyboard)).not.toContain('unsafeBitCast');
    expect(entitlements).toContain('<string>applinks:pressay.ai</string>');
    expect(keyboardZh).toContain('"capsule_needs_app" = "先打开 Pressay"');
    expect(provider).toContain('keyboardVoiceSession');
    expect(router).toContain('<KeyboardReturnScreen session={keyboardVoiceSession}');
    expect(guide).toContain('滑回原 App 继续');
    expect(guide).toContain('点按开始连续口述，再次点按停止');
    // System gesture slides right along the bottom bar: the arrow is drawn in shape, pointing right, no longer using character form (once pointed left and out of alignment with the bar).
    expect(guide).not.toMatch(/[‹←]/u);
    // The arrow represents the gesture that the user will perform, highlighted in blue; the status is only described in text, and if not indicated, it may be misinterpreted as a colored dot indicating a recording instruction.
    expect(guide).toContain('borderLeftColor: theme.accent');
    expect(guide).not.toMatch(/statusDot|theme\.success/u);
  });

  it('iOS 回切页只解释直写：结果写入原输入框，没有第二个去向', () => {
    const guide = read('src/app/screens/KeyboardReturnScreen.tsx');

    expect(guide).not.toContain('destination');
    expect(guide).toContain('mobile.keyboard_return.refining_direct_body');
    expect(guide).toContain('mobile.keyboard_return.refining_direct_status');
    expect(guide).not.toContain('编辑区');
    expect(guide).toContain('点按开始连续口述，再次点按停止。');
  });
});
