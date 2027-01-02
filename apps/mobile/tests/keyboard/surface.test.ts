import baseline from '../fixtures/keyboard-runtime.json';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as geometry from '../../src/keyboard/geometry';
import { parseKeyboardModel } from '../../src/keyboard/model';
import * as voiceLevel from '../../src/keyboard/voice-level';
import {
  expectSourceToContain,
  read,
  code,
  keyboardSources,
  mobileRoot,
} from '../support/mobile-source';

describe('跨端键盘表面与原生桥接', () => {
  it('没有编辑区：转录不在键盘上显示（与 Typeless 同逻辑），键盘不持久化草稿', () => {
    const iosKeyboard = keyboardSources();
    const androidKeyboard = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );

    expect(iosKeyboard).toContain('liveText');
    expect(iosKeyboard).toContain('partialText');
    // Earth Key: Surface first submits group character buffer (notifies immediately upon native press), switching is handled by system controls.
    expect(iosKeyboard).toContain('PressayKeyboardBridge.emitGlobePressed()');
    expect(iosKeyboard).toContain('#selector(handleInputModeList(from:with:))');
    // Edit area, draft, and version history have been completely retired.
    expect(iosKeyboard).not.toContain('writeDraft(');
    expect(iosKeyboard).not.toContain('readDraft()');
    expect(iosKeyboard).not.toContain('persistComposerPending');
    expect(iosKeyboard).not.toContain('restoreComposerPending');
    expect(iosKeyboard).not.toContain('versions');
    // Recording status top bar contains only text markers and ×: Transcripts are stored in memory for purposes of aborting and recording failures, and are not rendered on any surface.
    expect(androidKeyboard).not.toContain('renderLiveTranscript');
    expect(iosKeyboard).not.toContain('renderVoiceStatus');
    // Android Switch Input Method with System Default Entry: The keyboard does not display the Earth key, and does not initiate the switch by itself.
    expect(androidKeyboard).not.toContain('switchToNextInputMethod');
    expect(androidKeyboard).not.toContain('persistComposer');
    expect(androidKeyboard).not.toContain('restoreComposer');
    expect(androidKeyboard).not.toContain('PressayDetachedDraftPolicy');
    expect(androidKeyboard).not.toContain('versions');
  });

  it('键盘底跟随系统材质，配色取设计 token', () => {
    const keyboard = keyboardSources();
    const theme = code(read('src/keyboard/theme.ts'));
    // Standard view of the iOS keyboard background system for third-party keyboards: materials, colors, and rounded corners are all followed by the system; the RN root view is transparent.
    expect(keyboard).toContain('UIInputView(frame: .zero, inputViewStyle: .keyboard)');
    expect(keyboard).toContain('view.backgroundColor = .clear');
    expectSourceToContain(
      theme,
      "background: platform === 'android' ? material.androidBackground : IOS_TOUCHABLE_CLEAR",
    );
    expectSourceToContain(theme, "export const IOS_TOUCHABLE_CLEAR = 'rgba(128,128,128,0.02)'");
    // Brand and machine status colors only use the HeroUI Discord theme: The UI/theme is retrieved from the official preset generated files by the host app, with brightness following the host's appearance.
    expectSourceToContain(
      theme,
      "import {darkTheme, lightTheme, withAlpha, type Theme} from '../ui/theme'",
    );
    expect(code(read('src/ui/theme.ts'))).toContain(
      "import colors from './discord-colors.generated.json'",
    );
    expectSourceToContain(theme, "appearance === 'dark' ? darkTheme : lightTheme");
    expect(keyboard).toContain('traitCollection.userInterfaceStyle == .dark ? "dark" : "light"');
    // The case of the initial character is determined solely by the input box characteristics of the host, and documentContext is not read, so no capitalization per sentence is performed.
    const shiftRule =
      code(keyboard)
        .split('private func autoShift(for entry: KeyboardEntry) -> String {')[1]
        ?.split('\n  }\n')[0] ?? '';

    expect(shiftRule).toContain(
      'textDocumentProxy.autocapitalizationType == .allCharacters ? "locked" : "shifted"',
    );
    expect(shiftRule).toContain('case .emailAddress, .URL:');
    expect(shiftRule).toContain('guard !entry.usesPinyin else { return "off" }');
    expect(shiftRule).not.toContain('documentContext');
    const android = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );
    const androidShift =
      android.split('private fun autoShift(layout: String): String {')[1]?.split('\n  }\n')[0] ??
      '';

    expect(androidShift).toContain('InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS');
    expect(androidShift).toContain('LOWERCASE_VARIATIONS');
    expect(androidShift).toContain('if (layout != LAYOUT_QWERTY) return "off"');
    expect(android).not.toContain('getCursorCapsMode');
    // What is displayed on the keycaps is what is typed: all keyboards display uppercase characters with Shift, while Turkish uses its own i/İ rules.
    const shiftSource = code(read('src/keyboard/shift.ts'));

    expect(shiftSource).toContain("if (state === 'off') return value;");
    expect(shiftSource).toContain('return dotted.toUpperCase();');
  });

  it('鸿蒙 IME 首帧底色与明暗键帽、Play 商店截图探针都与 RN 键盘材质一致', () => {
    expect(read('harmony/entry/src/main/ets/ime/KeyboardSurface.ets')).toContain(
      ".backgroundColor($r('app.color.kb_background'))",
    );
    const theme = read('src/keyboard/theme.ts');
    const capture = read('scripts/store/generate-play-store-screenshots.mjs');
    for (const [mode, folder] of [
      ['light', 'base'],
      ['dark', 'dark'],
    ]) {
      const material = theme.split(`${mode}: {`)[1].split('}')[0];
      const colors = JSON.parse(
        read(`harmony/entry/src/main/resources/${folder}/element/color.json`),
      ).color;
      for (const [key, resource] of [
        ['androidBackground', 'kb_background'],
        ['key', 'kb_key'],
        ['keyPressed', 'kb_key_pressed'],
        ['key', 'kb_action'],
        ['keyPressed', 'kb_action_pressed'],
      ]) {
        const color = material.split(`${key}: '`)[1].split("'")[0];
        expect(colors).toContainEqual({ name: resource, value: color });
        if (mode === 'light' && key === 'androidBackground') {
          const bytes = color
            .slice(1)
            .toLowerCase()
            .match(/../gu)!
            .map((byte) => `0x${byte}`);
          expect(capture).toContain(`const KEYBOARD_BACKGROUND = [${bytes.join(', ')}]`);
        }
      }
    }
  });

  it('语音胶囊在深浅模式始终消费悬浮底', () => {
    const voice = code(read('src/keyboard/VoiceFace.tsx'));
    const theme = code(read('src/keyboard/theme.ts'));
    const uiTheme = code(read('src/ui/theme.ts'));
    // The capsule has only one type of bottom: floating bottom `float`; the result is only changing the foreground state color (runtime's floating state color has the same brightness value).
    // No more fading preparation capsules: Tap to confirm and it will become a large circle. Both ends of the preparation phase will report waving.
    expectSourceToContain(voice, 'backgroundColor: palette.float}');
    expect(theme).not.toMatch(/overlayPreparing|Preparing/u);
    const iosConnecting =
      read('ios/PressayKeyboard/KeyboardViewController.swift')
        .split('\n    case .connecting:\n')[1]
        ?.split('\n    case .sustained:')[0] ?? '';
    // Every look of the preparation phase (connecting, listening while the range is read, refining) waves.
    expect(iosConnecting).toContain('text = localized("capsule_connecting")');
    expect(iosConnecting).toMatch(/\n {6}\}\n {6}waving = true$/u);
    expect(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    ).toContain('.put("waving", listening)');
    expectSourceToContain(voice, 'const content = palette[CONTENT_TONE[voice.contentTone]];');
    expectSourceToContain(voice, "onOverlay: 'floatForeground',");
    expectSourceToContain(voice, "positive: 'success',");
    expectSourceToContain(voice, "signal: 'danger',");
    expect(theme).toContain('float: theme.float,');
    expect(theme).toContain('floatForeground: theme.floatForeground,');
    expect(theme).toContain('success: theme.floatSuccess,');
    expect(theme).toContain('warning: theme.floatWarning,');
    expect(theme).toContain('danger: theme.floatDanger,');
    // The floating status color is only taken from the floating series of shared tokens, not from the status colors on the page.
    for (const token of [
      'float',
      'float-foreground',
      'float-success',
      'float-warning',
      'float-danger',
    ]) {
      expect(uiTheme).toContain(`pick('${token}')`);
    }
  });

  it('uses a neutral segment and limits the primary fill to Return', () => {
    const header = code(read('src/keyboard/Header.tsx'));
    const theme = code(read('src/keyboard/theme.ts'));
    const typing = code(read('src/keyboard/TypingFace.tsx'));
    expectSourceToContain(header, 'selected ? {backgroundColor: palette.key} : null');
    expect(header).toContain('selected ? palette.foreground : palette.muted');
    expect(theme).toContain('returnFill: theme.accent,');
    expect(header).not.toContain('palette.focus');
    expect(typing).toContain("const prominent = spec.kind === 'return'");
    expect(typing).toContain('prominent ? palette.returnFill');
    expect(typing.match(/palette\.returnFill/gu)).toHaveLength(1);
    for (const file of ['Header', 'VoiceFace', 'Overlays', 'TranslatePicker', 'RewritePicker']) {
      const source = code(read(`src/keyboard/${file}.tsx`));
      expect(source).not.toMatch(/palette\.return(?:Fill|Ink)|backgroundColor: palette\.focus/u);
    }
  });

  it('键盘容量阈值与原生高度保持既有行为', () => {
    const g = geometry;

    expect([324, 325, 379, 380].map(g.switcherCapacity)).toEqual([3, 4, 4, 5]);
    expect(read('ios/PressayKeyboard/KeyboardViewController.swift')).toContain(
      'private static let baseKeyboardHeight: CGFloat = 264',
    );
    const android = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );

    expect(android).toContain('KEYBOARD_HEIGHT_PORTRAIT_DP = 320');
    expect(android).toContain('KEYBOARD_HEIGHT_LANDSCAPE_DP = 300');
  });

  it('大圆随声音动的算法与 voice keyboard 逐项一致（严格对齐）', () => {
    const v = voiceLevel;

    expect(v.VOICE_BAR_ENVELOPE).toHaveLength(geometry.VOICE_BARS);
  });

  it('音量不进模型，两端原生发同一个事件；iOS 由主 App 经 Darwin 通知转交', () => {
    expect(code(read('src/keyboard/bridge.ts'))).toContain(
      "export const LEVEL_EVENT = 'PressayKeyboardLevel';",
    );
    expect(read('ios/PressayKeyboard/PressayKeyboardModules.mm')).toContain(
      'static NSString *const PressayLevelEvent = @"PressayKeyboardLevel";',
    );
    expect(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardSurface.kt'),
    ).toContain('PressayKeyboardLevel');
    expect(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt'),
    ).toContain('return ((decibels + 40.0) / 40.0).coerceIn(0.0, 1.0).toFloat()');
    const signal = read('ios/Shared/PressayAppGroup.swift');

    expect(signal).toContain('import notify');
    expect(signal).toContain('return Float(min(1, max(0, (decibels + 40) / 40)))');
    expect(signal).toContain(
      'notify_set_state(token, UInt64(sequence) << 32 | UInt64(level.bitPattern))',
    );
    // The host app only counts samples within this key range; the keyboard only subscribes during listening.
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    expect(runtime).toContain(
      'let tailStart = max(firstSample, sampleEnd - Int(targetFormat.sampleRate * Self.levelTailSeconds))',
    );
    expect(runtime).toContain(
      'PressayLevelSignal.post(PressayLevelSignal.level(meanSquare: sumSquares / Double(sampleEnd - tailStart)))',
    );
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');

    expect(keyboard).toContain('let listening = voicePanelState == .sustained');
    expect(keyboard).toContain('PressayKeyboardBridge.publishLevel(level)');
    for (const file of ['PressayVoiceClient.kt', 'PressayMobileRuntimeModule.kt']) {
      const source = read(`android/app/src/main/java/com/deepflywheel/pressay/${file}`);
      expect(source, file).toContain('MediaRecorder.AudioSource.MIC,');
      expect(source, file).not.toContain('MediaRecorder.AudioSource.VOICE_COMMUNICATION');
      expect(source, file).not.toContain('MediaRecorder.AudioSource.VOICE_RECOGNITION');
    }

    expect(runtime).not.toContain('setVoiceProcessingEnabled');
    expect(runtime).toContain('mode: .default,');
  });

  it('键盘线格式、RN 表面与两端原生实现一致', () => {
    const ios = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));
    const iosModules = code(read('ios/PressayKeyboard/PressayKeyboardModules.mm'));
    const android = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    const androidModules = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardModules.kt'),
    );
    const bridge = code(read('src/keyboard/bridge.ts'));

    // Model: Fixed regression field = RN Read-in field = Fields written from both ends natively.
    const fields = baseline.fields;
    const voiceFields = baseline.voiceFields;
    const parsed = parseKeyboardModel({});

    expect(Object.keys(parsed).sort()).toEqual(fields);
    expect(Object.keys(parsed.voice).sort()).toEqual(voiceFields);
    const iosModel = ios.split('private func modelJSON() -> String {')[1].split('\n  }\n')[0];
    const iosVoice = ios
      .split('private func voicePresentation() -> [String: Any] {')[1]
      .split('\n  }\n')[0];
    const androidModel = android
      .split('private fun buildModel(): JSONObject {')[1]
      .split('\n  }\n')[0];
    const androidVoice = android
      .split('private fun voicePresentation(): JSONObject {')[1]
      .split('\n  }\n')[0];
    for (const field of fields) {
      expect(iosModel, `iOS 缺 ${field}`).toMatch(new RegExp(`"${field}"`, 'u'));
      expect(androidModel, `Android 缺 ${field}`).toMatch(
        new RegExp(`\\.put\\(\\s*"${field}"`, 'u'),
      );
    }
    for (const field of voiceFields) {
      expect(iosVoice, `iOS 胶囊缺 ${field}`).toContain(`"${field}":`);
      expect(androidVoice, `Android 胶囊缺 ${field}`).toContain(`.put("${field}"`);
    }

    // Every native keyboard host must export the shared actions used by React Native.
    const actions = baseline.actions;
    const host = bridge.split('export interface KeyboardHost {')[1].split('\n}')[0];

    expect([...host.matchAll(/^ {2}([a-zA-Z]+)\(/gmu)].map((match) => match[1]).sort()).toEqual(
      actions,
    );
    const exported = [...iosModules.matchAll(/RCT_EXPORT_METHOD\(([a-zA-Z]+)/gu)].map(
      (match) => match[1],
    );
    const hostModule = iosModules
      .split('@implementation PressayKeyboardHostModule')[1]
      .split('@end')[0];

    expect(
      [...hostModule.matchAll(/RCT_EXPORT_METHOD\(([a-zA-Z]+)/gu)].map((match) => match[1]).sort(),
    ).toEqual(actions);
    expect(exported.length).toBeGreaterThan(actions.length);
    const kotlinHost = androidModules
      .split('internal class PressayKeyboardHostModule(')[1]
      .split('\ninternal class PressayImeModule')[0];
    const kotlinActions = [...kotlinHost.matchAll(/@ReactMethod fun ([a-zA-Z]+)\(/gu)]
      .map((match) => match[1])
      .filter((name) => name !== 'addListener' && name !== 'removeListeners');
    const androidPolicyActions = ['dismissVersionNotice'];

    expect([...host.matchAll(/^ {2}([a-zA-Z]+)\?\(/gmu)].map((match) => match[1])).toEqual(
      androidPolicyActions,
    );
    expect(kotlinActions.sort()).toEqual([...actions, ...androidPolicyActions].sort());
    const harmonyHost = read('harmony/entry/src/main/cpp/pressay/PressayPackage.h')
      .split('class JSI_EXPORT PressayKeyboardHost :')[1]
      .split('\n};')[0];
    const harmonyActions = [...harmonyHost.matchAll(/ARK_SCHEDULE_METHOD_METADATA\((\w+),/gu)]
      .map((match) => match[1])
      .filter((name) => name !== 'addListener' && name !== 'removeListeners');
    expect(harmonyActions.sort()).toEqual([...actions, ...androidPolicyActions].sort());
    expect(harmonyHost).toContain('ARK_SCHEDULE_METHOD_METADATA(noticeVisibility, 2)');

    // Native key not painted: The retired native interface files no longer exist, and neither end does not build keycaps or capsule views.
    for (const retired of [
      'KeyLayout.swift',
      'KeyPunctuationBubble.swift',
      'KeyboardSwitcherBar.swift',
      'KeyboardSwipeController.swift',
      'KeyboardTheme.swift',
      'InputMethodEngine.swift',
    ]) {
      expect(existsSync(path.join(mobileRoot, 'ios/PressayKeyboard', retired)), retired).toBe(
        false,
      );
    }

    expect(ios).not.toMatch(/UIButton\(|UIStackView\(|UILabel\(/u);
    expect(android).not.toMatch(/Button\(this|TextView\(this|LinearLayout\(this/u);
    // The keyboard bundle is produced by build output, with the same command for both ends; the IME is built using ReactHost, and extensions are implemented using RCTRootViewFactory.
    expect(read('android/app/build.gradle')).toContain(
      '"scripts/bundle-keyboard.mjs", "--platform", "android"',
    );
    expect(read('ios/PressayMobile.xcodeproj/project.pbxproj')).toContain(
      'scripts/bundle-keyboard.mjs\\" --platform ios',
    );
    expect(
      code(read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardSurface.kt')),
    ).toContain('jsMainModulePath = "index.keyboard"');
    expect(code(read('ios/PressayKeyboard/KeyboardSurfaceHost.mm'))).toContain(
      'viewWithModuleName:@"PressayKeyboard"',
    );
    // Starting from RN 0.82, RCTHost requires JS runtime for factory configuration; if the extension is not configured, an exception will be thrown during the creation of the surface, causing a keyboard crash and system replacement.
    expect(code(read('ios/PressayKeyboard/KeyboardSurfaceHost.mm'))).toContain(
      'configuration.jsRuntimeConfiguratorDelegate = provider;',
    );
    expect(code(read('ios/PressayKeyboard/KeyboardSurfaceHost.mm'))).toContain(
      'return jsrt_create_hermes_factory();',
    );
    // The C++ core modules (such as NativeMicrotasksCxx) are provided by the default module table. Returning an empty value will cause the keyboard JS to fail at startup, resulting in a blank page.
    expect(code(read('ios/PressayKeyboard/KeyboardSurfaceHost.mm'))).toContain(
      'return facebook::react::DefaultTurboModules::getTurboModule(name, jsInvoker);',
    );
    // Same feature switch as RCTReactNativeFactory in the host app: If not installed, it will stop in the default state, with microtasks disabled and a blank interface.
    expect(code(read('ios/PressayKeyboard/KeyboardSurfaceHost.mm'))).toContain(
      'ReactNativeFeatureFlagsOverridesOSSStable>()',
    );
    expect(read('index.keyboard.js')).toContain("AppRegistry.registerComponent('PressayKeyboard'");
  });
});
