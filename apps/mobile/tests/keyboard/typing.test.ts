import baseline from '../fixtures/keyboard-runtime.json';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEYBOARD_CATALOG } from '../../src/domain/keyboard-catalog';
import { KEY_KINDS, KEY_LAYERS, rowsFor } from '../../src/keyboard/layouts';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  keyboardSources,
  surfaceSources,
  mobileRoot,
} from '../support/mobile-source';

const ENGLISH_TYPING = { id: 'ime:en-US:qwerty', layout: 'qwerty' };

const PINYIN_TYPING = { id: 'ime:zh-CN:pinyin-qwerty', layout: 'pinyin-qwerty' };

describe('打字键盘与输入法引擎', () => {
  it('键盘扩展只经 KVC 读输入框的文档标识：换输入框瞬间 UIKit 给 nil，直接读非可选 UUID 会崩、系统随即退回系统键盘', () => {
    // Actual testing: When writing oral exercises with the observation window open, crashing occurs directly when reading documentIdentifier during command exercises.
    for (const file of readdirSync(path.join(mobileRoot, 'ios/PressayKeyboard')).filter((name) =>
      name.endsWith('.swift'),
    )) {
      expect(code(read(`ios/PressayKeyboard/${file}`)), file).not.toMatch(
        /\.documentIdentifier\b/u,
      );
    }

    expect(read('ios/PressayKeyboard/KeyboardViewController.swift')).toContain(
      'value(forKey: "documentIdentifier") as? UUID',
    );
  });

  it('系统坞不显示系统听写键：声明自带听写键必须经 UIKit 的 setter 写入', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    // Only overwrite getter and setter; when left empty, the system dock will still display the microphone: all writes are passed to super, and write once before the keyboard appears.
    expect(keyboard).toContain('set { super.hasDictationKey = true }');
    expect(keyboard).not.toMatch(/var hasDictationKey: Bool \{\s*get \{ true \}\s*set \{\}/u);
    // That declaration is only valid for the current input session of the host: it is reiterated when loading, appearing, and switching input fields (UIKit sends it as an output operation to the host).
    expect(keyboard).toContain('    hasDictationKey = true\n');
    for (const hook of [
      'override func viewDidLoad() {',
      'override func viewWillAppear(_ animated: Bool) {',
      'override func viewDidAppear(_ animated: Bool) {',
    ]) {
      expect(keyboard.split(hook)[1].split('\n  }\n')[0], hook).toContain('declareDictationKey()');
    }

    expect(keyboard).toContain(
      'if currentDocumentIdentifier != dictationDeclaredDocument { declareDictationKey() }',
    );
    // The host has not been connected during loading, and documentIdentifier is actually nil: It can only be read selectively. Direct reading will cause a crash during bridging (confirmed by crash reports on real devices).
    const declare = keyboard.split('private func declareDictationKey() {')[1].split('\n  }\n')[0];

    expect(declare).not.toContain('textDocumentProxy.documentIdentifier');
    expect(keyboard).toContain('value(forKey: "documentIdentifier") as? UUID');
  });

  it('键型与层枚举保持既有值与布局行为', () => {
    // Fixed regression baseline: The key type and layer are defined only once on the RN surface shared at both ends. Any new additions or name changes on either side will immediately turn red.
    expect([...KEY_KINDS].sort()).toEqual(baseline.keyKinds);
    expect([...KEY_LAYERS].sort()).toEqual(baseline.keyLayers);
    // Weight instead of fixed width; the bottom row only contains layer keys, spaces, and return, with the earth key in the top bar.
    expect(rowsFor('alpha', ENGLISH_TYPING)[3].map((key) => key.kind)).toEqual([
      'switchView',
      'space',
      'return',
    ]);
    expect(rowsFor('alpha', PINYIN_TYPING)[3].map((key) => key.kind)).toEqual([
      'switchView',
      'space',
      'return',
    ]);
  });

  it('组字缓冲归引擎，表面不自己持有', () => {
    const composer = code(read('src/keyboard/composer.ts'));
    const bridge = read('src/keyboard/bridge.ts');
    // Buffered within the engine: Only the most recent snapshot is stored on the surface. All judgments are based on the snapshot, without storing additional encoding strings.
    expect(composer).toContain('private state: ImeSnapshot = IME_NOT_READY');
    expect(composer).toContain('return this.state.input.length > 0');
    expect(composer).not.toMatch(/buffer\s*[:=]/u);
    // Candidate selection by page or by "This page, nth item", consistent with RIME's native semantics, without reverse text search.
    expect(bridge).toContain('select(index: number): Promise<ImeSnapshot>');
    expect(bridge).toContain('changePage(backward: boolean): Promise<ImeSnapshot>');
    expect(composer).toContain('this.apply(await this.ime.select(index))');
  });

  it('组字串以标记文本内联写进宿主，有候选时候选行不回显编码', () => {
    const keyboard = code(keyboardSources());
    const service = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    const surface = code(surfaceSources());
    // Same as Typeless: Pinyin is displayed in the host input box (marked text). When to write is determined by the surface, and the native implementation is followed.
    expect(keyboard).toContain('textDocumentProxy.setMarkedText(text, selectedRange:');
    expect(keyboard).toContain('textDocumentProxy.unmarkText()');
    expect(service).toContain('connection.setComposingText(text, 1)');
    expect(service).toContain('connection.finishComposingText()');
    expect(surface).toContain("const display = next.input ? next.preedit : ''");
    // When there are candidates, only the candidates are displayed; when there are no candidates, the typed letters are displayed, and the pre-edited strings with separate syllables are not shown.
    const bar = surface.split('function CandidateBar(')[1].split('\nconst styles')[0];

    expect(bar).not.toContain('preedit');
    expect(bar).toContain('{snapshot.input}</KText>');
    // Host session or input field changed: Only discard the buffer, do not write an empty marker to the new host.
    expect(surface).toContain('void composer.abandon();');
    expect(keyboard).toContain('inputGeneration &+= 1');
  });

  it('librime 两端共用一份会话核心，外壳只做类型转换', () => {
    // The solution note will explain "why not to use" a certain component, and the assertion will only be based on the configuration lines.
    const schema = read('ime/schema/zh_hans_pinyin.schema.yaml')
      .split('\n')
      .filter((line) => !/^\s*#/u.test(line))
      .join('\n');
    const defaults = read('ime/schema/default.yaml');
    const pbxproj = read('ios/PressayMobile.xcodeproj/project.pbxproj');
    const cmake = read('android/ime/src/main/cpp/CMakeLists.txt');
    const imeGradle = read('android/ime/build.gradle');
    const service = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );

    expect(defaults).toMatch(/schema_list:\n {2}- schema: zh_hans_pinyin\n\n/u);
    for (const config of [schema, defaults]) expect(config).toMatch(/menu:\n {2}page_size: 12\n/u);
    // Compose sentences by syllable. The inability of table_translator to compose a sentence was the underlying flaw in the initial August 2026 integration.
    expect(schema).toMatch(/translators:\n {4}- script_translator\n/u);
    expect(schema).not.toContain('table_translator');
    expect(schema).toContain('enable_sentence: true');
    // Abbreviation: Only the first letter of each syllable is used, zh/ch/sh can be abbreviated with two letters; no ambiguous sounds (no derive rules applied).
    expect(schema).toContain('abbrev/^([zcs]h).+$/$1/');
    expect(schema).toContain('abbrev/^([a-z]).+$/$1/');
    expect(schema).not.toContain('derive/');
    // Do not enable script plugins, nor activate user term frequency (before enabling, ensure account isolation is implemented, and clear the three items related to security input).
    expect(schema).not.toMatch(/lua_|script_filter/u);
    expect(schema).toContain('enable_user_dict: false');

    // Dictionary source files are not included in the package: The lexicon is only in ime/lexicon, and it is converted during the build process; both ends are no longer included with the package.
    expect(existsSync(path.join(mobileRoot, 'ime/lexicon/pinyin-lexicon.txt'))).toBe(true);
    expect(existsSync(path.join(mobileRoot, 'ios/PressayKeyboard/pinyin-lexicon.txt'))).toBe(false);
    expect(
      existsSync(path.join(mobileRoot, 'android/app/src/main/assets/pinyin-lexicon.txt')),
    ).toBe(false);
    expect(pbxproj).not.toContain('pinyin-lexicon.txt');
    expect(pbxproj).toContain('scripts/build-rime-schema.mjs\\" --copy-to');
    expect(imeGradle).toContain('"scripts/build-rime-schema.mjs", "--copy-to"');

    // Key conversation point: Both ends compile the same PressayRime.cpp, and the proprietary engine has been completely phased out.
    expect(pbxproj).toContain('path = cpp/PressayRime.cpp');
    expect(cmake).toContain('"${PRESSAY_IME_CPP_DIR}/PressayRime.cpp"');
    for (const retired of [
      'ios/PressayKeyboard/PinyinEngine.swift',
      'ios/PressayKeyboard/PinyinInputMethodEngine.swift',
      'android/app/src/main/java/com/deepflywheel/pressay/PinyinEngine.kt',
    ]) {
      expect(existsSync(path.join(mobileRoot, retired)), retired).toBe(false);
    }
    // Native service no longer interacts with group characters: buffering and snapshots only travel between the surface and the engine.
    expect(service).not.toContain('pinyinBuffer');
    expect(service).not.toContain('imeState');

    // The shell only performs type conversion: buffering, word selection, and entry judgment for the upper screen only appear within the core.
    const shells = [
      read('ios/PressayKeyboard/PressayRimeEngine.mm'),
      read('ios/PressayKeyboard/PressayKeyboardModules.mm'),
      read('android/ime/src/main/cpp/PressayRimeJni.cpp'),
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardModules.kt'),
    ]
      .map(code)
      .join('\n');
    for (const decision of [
      'process_key',
      'select_candidate',
      'get_input',
      'clear_composition',
      'change_page',
    ]) {
      expect(shells).not.toContain(decision);
    }
  });

  it('切换条的添加入口经深链直达主 App 键盘页', () => {
    const keyboard = keyboardSources();
    const appDelegate = read('ios/PressayMobile/AppDelegate.swift');
    const router = read('src/app/App.tsx');

    expect(keyboard).toContain('pressay://keyboards');
    // In the scene lifecycle, hot start linking only involves openURLContexts; forwarding can only be explicitly done to RCTLinkingManager.
    // That is the only way for the JS side Linking to receive the URL event.
    expect(appDelegate).toContain(
      'RCTLinkingManager.application(UIApplication.shared, open: context.url, options: options)',
    );
    // The cold start link is only included in the scene connection parameters and must be returned in the React host's launchOptions.
    // RCTLinkingManager.getInitialURL is only read from there.
    expect(appDelegate).toContain('[UIApplication.LaunchOptionsKey.url.rawValue: $0]');
    expect(appDelegate).toContain('launchOptions: launchOptions');
    // Cold start occurs only in getInitialURL, and hot start occurs only in the url event. Both need to be processed.
    expect(router).toContain('Linking.getInitialURL()');
    expect(router).toContain("Linking.addEventListener('url'");
    expect(router).toContain("url?.startsWith('pressay://keyboards')");
  });

  it('键盘列表归主 App、选中项归键盘扩展', () => {
    const keyboard = keyboardSources();

    // The selected items need to be saved every time they are switched, dozens of times a day; when inserted into mobile_state, the entire package needs to be read and rewritten.
    // It will inevitably conflict with the entire package written back by the host app. It can only store flat defaults.
    expect(keyboard).toContain('local["selectedKeyboardId"] = id');
    expect(keyboard).toContain('PressayStore.writeJSON(local, to: PressayStore.keyboardURL())');
    expect(keyboard).not.toContain('deviceURL()');
    // The host app has checked the device.json file by directory, so the keyboard no longer guesses on its own.
    expect(keyboard).toContain('PressayStore.device()["keyboards"]');
    // When there is no typing surface in the list (only voice activation is enabled by default), the built-in English voice prompt will fall back, ensuring that typing is possible.
    expect(keyboard).toContain('static let fallbackTyping');
    // The switch bar never uses the Earth icon: the Earth represents "leaving Pressay", while the switch bar represents "remaining in Pressay"; the voice segment uses a sound wave icon.
    const switcher = code(read('src/keyboard/Header.tsx'))
      .split('function Switcher(')[1]
      .split('\nfunction CandidateBar(')[0];

    expect(switcher).not.toContain('globe');
    expect(switcher).toContain('<Icon name="waveform"');
  });

  it('两端键盘只认目录里的打字键盘：原生 id 集合与 JS 目录逐条一致（内建键盘目录）', () => {
    const catalogIds = KEYBOARD_CATALOG.map((item) => item.entry.id).sort();
    // Collect multiple lines of text: from the start of the marker to the closing parenthesis.
    const idsIn = (source: string, marker: string): string[] =>
      [
        ...((code(source).split(marker)[1] ?? '').split(/[\])]/u)[0] ?? '').matchAll(
          /"(ime:[^"]+)"/gu,
        ),
      ]
        .map((match) => match[1])
        .sort();
    // The list is only rewritten when the host app starts again; the deleted directory still exists in device.json until then, and the keyboard must remove it itself.
    const ios = read('ios/PressayKeyboard/KeyboardSurface.swift');

    expect(idsIn(ios, 'static let catalogTypingOrder: [String] =')).toEqual(catalogIds);
    // iOS requires consistency in order: when full access is not enabled, the default keyboard is displayed in the system language; when only language matching is performed, the first item in the directory is selected.
    const iosOrder = [
      ...(
        (code(ios).split('static let catalogTypingOrder: [String] =')[1] ?? '').split(']')[0] ?? ''
      ).matchAll(/"(ime:[^"]+)"/gu),
    ].map((match) => match[1]);

    expect(iosOrder).toEqual(KEYBOARD_CATALOG.map((item) => item.entry.id));
    expect(code(ios)).toContain('static let catalogTypingIds = Set(catalogTypingOrder)');
    expect(code(ios)).toContain(
      'guard kind == .voice || Self.catalogTypingIds.contains(id) else { return nil }',
    );
    const android = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );

    expect(idsIn(android, 'private val KNOWN_TYPING_IDS = setOf(')).toEqual(catalogIds);
  });

  it('未开启完全访问时键盘恒能打字：读侧推导、不落盘、四级取值', () => {
    // The adjudication is a pure function that does not touch the file: reads and writes are injected, and semantic tests directly drive each branch.
    const surface = code(read('ios/PressayKeyboard/KeyboardSurface.swift'));

    expect(surface).not.toContain('PressayStore');
    const resolve = surface.slice(
      surface.indexOf('static func resolve('),
      surface.indexOf('enum PressayKeyboardSwitchTutorialPolicy'),
    );

    expect(resolve).not.toContain('storage.');
    expect(resolve).toContain(
      '?? [.voice] + KeyboardEntry.recommendedTypingIds(systemLocale: systemLocale).compactMap(KeyboardEntry.catalogTyping(id:))',
    );
    expectAppearsBefore(
      resolve,
      '[saved, rememberedTypingId]',
      '?? entries.first(where: { $0.isTyping })',
    );
    expectAppearsBefore(resolve, '?? entries.first(where: { $0.isTyping })', '?? .fallbackTyping');
    // First return to the branch with full access, derive and fallback only after that.
    expectAppearsBefore(resolve, 'if fullAccess {', 'KeyboardEntry.recommendedTypingIds(');
    // Switch to apply in memory first, then attempt to write to disk; if writing fails, no rollback.
    const select = surface.slice(
      surface.indexOf('func select(id: String)'),
      surface.indexOf('func entry(byAdvancing'),
    );
    expectAppearsBefore(select, 'selected = match', '_ = storage.writeSelectedId(id)');
    // The controller always carries the full access at the moment of its appearance, along with the system's preferred language.
    const controller = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));

    expect(controller).toContain(
      'roster.reload(fullAccess: hasFullAccess, systemLocale: Self.systemLocale)',
    );
    expect(controller).toContain(
      'private static var systemLocale: String { Locale.preferredLanguages.first ?? "en" }',
    );
    // No dependency on shared containers: The solution is included in the extension package, and the writable directory can extend its own cache.
    const modules = code(read('ios/PressayKeyboard/PressayKeyboardModules.mm'));

    expectSourceToContain(
      modules,
      '[NSBundle.mainBundle URLForResource:@"Rime" withExtension:nil]',
    );
    expectSourceToContain(modules, 'URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask');
    // The recommended rules for Swift and JS run on the same fixture, with the evaluation of each branch conducted using Swift semantic testing and replay.
    const semantics = read('scripts/verification/test-ios-semantics.mjs');

    expect(semantics).toContain(
      "path.join(mobileRoot, 'ios', 'PressayKeyboard', 'KeyboardSurface.swift')",
    );
    expect(semantics).toContain("'default-keyboards.fixtures.json'");
    for (const check of [
      'checkDefaultKeyboardFixtures()',
      'checkKeyboardRosterResolution()',
      'checkSwitchTutorialPolicy()',
    ]) {
      expect(semantics.split('@main struct PressayMobileSemanticsTests')[1]).toContain(check);
    }
  });

  it('切换教学：原生判出不出、已看过记在扩展自己的沙盒、表面只画两页', () => {
    const controller = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));
    const model = controller.split('private func modelJSON() -> String {')[1].split('\n  }\n')[0];

    expect(model).toContain('"switchTutorial": PressayKeyboardSwitchTutorialPolicy.shouldShow(');
    for (const argument of [
      'secureInput: secureInput',
      'runActive: recordingActive',
      'coachActive: lastRenderedCoach != nil',
      'switchableFaces: roster.entries.count',
      'seen: switchTutorialSeen',
    ]) {
      expect(model).toContain(argument);
    }

    expect(code(read('ios/PressayKeyboard/KeyboardSurface.swift'))).toContain(
      '!secureInput && !runActive && !coachActive && switchableFaces >= 2 && !seen',
    );
    // "Already viewed" does not belong to the App Group: Shared containers are not writable when full access is not enabled. The key name is exactly the same as the stored document, and it is the only key in the extended sandbox.
    const keyboard = keyboardSources();

    expect(keyboard).toContain(
      'static let switchTutorialSeenKey = "keyboard_switch_tutorial_seen"',
    );
    expect(keyboard).toContain(
      'UserDefaults.standard.set(true, forKey: Self.switchTutorialSeenKey)',
    );
    expect(code(keyboard).match(/UserDefaults\.standard/gu)).toHaveLength(2);
    expectAppearsBefore(
      controller.slice(controller.indexOf('func surfaceMarkSwitchTutorialSeen()')),
      'markSwitchTutorialSeen()',
      'publishModel()',
    );
    // Surface: Two pages, three-language script, only "knowing" is provided as native; cards slide horizontally when present and do not touch the keyboard; animations are only run by native drivers.
    const app = code(read('src/keyboard/KeyboardApp.tsx'));

    expectSourceToContain(app, 'host.markSwitchTutorialSeen();');
    expectSourceToContain(app, '&& !coachRef.current && !tutorialRef.current');
    const strings = read('src/keyboard/strings.localized.ts');
    for (const text of [
      "tutorialSwipe: '左右滑动切换键盘'",
      "tutorialVoice: '点一下语音键开始说，再点一下停止'",
      "tutorialNext: '下一步'",
      "tutorialDone: '知道了'",
      "tutorialSwipe: '左右滑動切換鍵盤'",
      "tutorialSwipe: 'Swipe left or right to change keyboards'",
      "tutorialDone: 'Got it'",
    ]) {
      expect(strings).toContain(text);
    }
    const card = code(read('src/keyboard/SwitchTutorial.tsx'));

    expect(card).toContain('useNativeDriver: true');
    expect(card).not.toContain('useNativeDriver: false');
    // The schematic diagram is drawn with code, without adding any additional package icons: only the existing icons from the keyboard are reused.
    expect(card).not.toMatch(/require\(|<Image/u);
    expect(card).toContain('if (reduce !== false) return undefined;');
    const android = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    expect(android).toContain('.put("switchTutorial", showSwitchTutorial())');
    expect(android).toContain(
      '!secureInput && !runActive() && renderedCoach == null && enabledKeyboardIds.size >= 2',
    );
    expect(android).toContain('putBoolean("seen", true)');
    expect(android).toContain(
      'InputType.TYPE_CLASS_NUMBER || inputClass == InputType.TYPE_CLASS_PHONE',
    );
    expect(keyboardSources()).toContain(
      '"numericField": [UIKeyboardType.numberPad, .decimalPad, .phonePad, .asciiCapableNumberPad]',
    );
  });

  it('系统键盘选择器只显示简洁的 Pressay 名称', () => {
    const keyboardInfo = read('ios/PressayKeyboard/Info.plist');
    const androidNames = `${read('android/app/build.gradle')}\n${read('android/app/src/main/res/xml/method.xml')}`;
    const localizedNames = ['en', 'zh-Hans', 'zh-Hant'].map((locale) =>
      read(`ios/PressayKeyboard/${locale}.lproj/InfoPlist.strings`),
    );

    expect(keyboardInfo).toContain('<string>Pressay</string>');
    expect(keyboardInfo).toContain('<key>PrimaryLanguage</key>');
    expect(keyboardInfo).toContain('<string>mis</string>');
    expect(keyboardInfo).not.toContain('<string>mul</string>');
    expect(androidNames).toContain('resValue "string", "keyboard_name", "Pressay"');
    expect(androidNames).not.toContain('Pressay Voice');
    for (const names of localizedNames) {
      expect(names).toContain('"CFBundleDisplayName" = "Pressay";');
      expect(names).not.toContain('Pressay Voice');
    }
  });

  it('键盘增删排序只在主 App 的键盘页，且关于页不暴露断链', () => {
    const settings = read('src/app/screens/SettingsScreen.tsx');
    const keyboards = read('src/app/screens/KeyboardsScreen.tsx');
    const about = read('src/app/screens/AboutScreen.tsx');
    const primitives = read('src/ui/primitives.tsx');

    // manage: Management is only completed on the "Keyboard" page. Deletion and sorting are not available within the keyboard extension.
    expect(settings).toContain("setPage('keyboards')");
    expect(settings).toContain('title="Pressay 键盘"');
    expectSourceToContain(keyboards, "type: 'keyboard-add'");
    expectSourceToContain(keyboards, "type: 'keyboard-remove'");
    expectSourceToContain(keyboards, "dispatch({type: 'keyboard-reorder', ids})");
    expectSourceToContain(keyboards, '添加新键盘');
    // The tactile switch is included in the keyboard page along with the list management; the root page settings are no longer duplicated.
    expectSourceToContain(keyboards, 'keyboardHaptics');
    expect(settings).not.toContain('keyboardHaptics');
    // Enabling the guided and system settings deep link is the only entry point for initial configuration, and must not be omitted during the revamp.
    expectSourceToContain(keyboards, 'title="打开系统设置"');
    expectSourceToContain(keyboards, 'title="打开“设置”，进入 通用 > 键盘"');
    // settings: The settings page should only contain actionable items; whether the voice function is ready is only displayed at the top bar of the homepage.
    expect(settings).not.toContain('title="键盘语音"');
    expect(settings).not.toContain('keyboardServiceActive');
    // settings: No audio partition for mobile devices (same as Typeless); if the microphone is not available, the entire homepage should be replaced with a microphone permission page.
    expect(settings).not.toContain('title="音频"');
    expect(settings).not.toContain('mobile.permission.microphone.row_title');
    expect(settings).not.toContain('我为什么需要切换应用程序？');
    expect(read('src/app/screens/HomeScreen.tsx')).toContain(
      '<MicrophonePage denied={denied} onPress={recoverMicrophone} />',
    );
    // Account Common List: The third translation language page of the language partition, with additions and deletions sorted only on that page.
    expect(settings).toContain('title="mobile.translation.title"');
    expect(settings).toContain("onPress={() => setPage('translation')}");
    expect(
      JSON.parse(read('src/ui/curated-localizations.json'))['mobile.translation.title'].zhCN,
    ).toBe('翻译目标语言');
    expect(settings).toContain('title="mobile.settings.dictation_languages"');
    // The note "Leave it empty for default product settings" is displayed on the semantic key page, and the text is planned in the planning table. The note is located in the selection panel, not on the settings page.
    expect(settings).toContain('description="mobile.language.picker_description"');
    expect(
      JSON.parse(read('src/ui/curated-localizations.json'))['mobile.language.picker_description']
        .zhCN,
    ).toContain('留空时使用默认语言');
    // Settings show the language choices directly below each title, separate from keyboards.
    const keyboardStart = settings.indexOf('title="mobile.settings.keyboard_group"');
    const languageStart = settings.indexOf('title="mobile.settings.language_group"');
    const languageEnd = settings.indexOf('<PrivacySection');
    expect(keyboardStart).toBeGreaterThan(0);
    expect(languageStart).toBeGreaterThan(keyboardStart);
    expect(languageEnd).toBeGreaterThan(languageStart);
    const keyboardGroup = settings.slice(keyboardStart, languageStart);
    expect(keyboardGroup.match(/<Card\b/gu)).toHaveLength(1);
    expect(keyboardGroup.match(/<Row\b/gu)).toHaveLength(1);
    expect(keyboardGroup).toContain('icon="keyboard"');
    const languageGroup = settings.slice(languageStart, languageEnd);
    expect(languageGroup.match(/<Card\b/gu)).toHaveLength(1);
    expect(languageGroup.match(/<Row\b/gu)).toHaveLength(4);
    expect(languageGroup.match(/description=/gu)).toHaveLength(4);
    const punctuation = languageGroup.indexOf('title="mobile.punctuation.title"');

    expect(punctuation).toBeGreaterThan(
      languageGroup.indexOf('title="mobile.settings.dictation_languages"'),
    );
    expect(punctuation).toBeLessThan(languageGroup.indexOf('title="mobile.translation.title"'));
    expect(languageGroup).toContain('description={punctuation.label}');
    expect(languageGroup).not.toContain('styles.caption');
    expectSourceToContain(settings, '<Sheet description="选择用户界面中使用的语言。"');
    expect(read('src/app/screens/TranslationLanguagesScreen.tsx')).toContain(
      'mobile.translation.settings_caption',
    );
    expect(settings).not.toContain('title="语言变体"');
    expect(settings).toContain("translate(locale, '最多选择 {max} 种 · 当前 {count}/{max}'");
    expect(settings).not.toContain('<Text style={styles.limit}>最多选择 3 种');
    expect(settings).not.toContain('内置三个面板');
    // Line number is data, not text: Entering HeroUI Chip, but only in dictionary terms.
    expectSourceToContain(
      primitives,
      '<Chip color="default" size="sm" variant="secondary"><Chip.Label>{leading}</Chip.Label></Chip>',
    );
    expect(about).toContain('v${storeConfig.version} (${storeConfig.build})');
    expect(about).not.toContain('pressay.ai/licenses');
  });
});
