import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  mobileRoot,
} from '../support/mobile-source';

describe('移动端首次引导与键盘权限', () => {
  it.each([
    ['gmail', 'gmail'],
    ['whatsapp', 'WhatsApp'],
  ])('引导练习框的 %s 图标随包分发，与产品共享素材逐字节一致', (mobileName, sharedName) => {
    const mobile = readFileSync(path.join(mobileRoot, `src/assets/app-icons/${mobileName}.webp`));
    const shared = readFileSync(
      path.join(mobileRoot, `../../packages/assets/app-illustrations/${sharedName}.webp`),
    );

    expect(mobile.equals(shared)).toBe(true);
  });

  it('iOS 未开启完全访问时即使读到练习标记也不得把打字面切成语音教学面', () => {
    const keyboard = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));
    const coach = keyboard.split('private var onboardingCoach: String? {')[1]!.split('\n  }')[0]!;
    expect(coach).toContain('guard hasFullAccess, !secureInput else { return nil }');
    expect(keyboard).toContain('let coach = onboardingCoach');
    expect(keyboard).toContain('if coach != nil, roster.selected.isTyping');
  });

  it('引导教学与练习切回：两端主 App 导出检测与标记、键盘把 coach 写进模型且只认五秒内的标记', () => {
    const bridge = read('ios/PressayMobile/PressayMobileRuntimeBridge.m');

    expectSourceToContain(bridge, 'RCT_EXTERN_METHOD(currentKeyboard:');
    expectSourceToContain(bridge, 'RCT_EXTERN_METHOD(setOnboardingCoach:(NSString *)mode');
    const runtime = code(read('ios/PressayMobile/PressayMobileRuntime.swift'));

    expect(runtime).toContain('defaults.set(mode, forKey: "onboarding_coach")');
    expect(runtime).toContain('PressayFirstResponder.current()?.textInputMode');
    const keyboard = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));

    expect(keyboard).toContain('return PressayPractice.current(defaults)');
    expect(code(read('ios/PressayMobile/PressayRecordingStore.swift'))).toContain(
      'PressayPractice.current(PressayAppGroup.defaults) != nil || retention == "none"',
    );
    expect(keyboard).toContain('"coach": lastRenderedCoach.map { $0 as Any } ?? NSNull()');
    const module = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayMobileRuntimeModule.kt'),
    );

    expect(module).toContain('fun currentKeyboard(promise: Promise)');
    expect(module).toContain('PressayOnboardingCoach.set(mode.ifEmpty { null })');
    expect(
      code(read('android/app/src/main/java/com/deepflywheel/pressay/PressayOnboardingCoach.kt')),
    ).toContain('private const val FRESH_MS = 5_000L');
    const ime = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );

    expect(ime).toContain('.put("coach", renderedCoach ?: JSONObject.NULL)');
    // Only taught on the home practice page: The host package name is this package.
    expect(ime).toContain('hostIsSelf = currentPackage == packageName');
  });

  it('引导练习的放行信号：两端只认键盘 run 的成功交付，Android 只在写进本 App 输入框后告知、不带正文', () => {
    const androidKeyboard = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    const androidRuntime = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayMobileRuntimeModule.kt'),
    );
    const appProvider = code(read('src/app/AppProvider.tsx'));
    const onboarding = code(read('src/app/features/onboarding/OnboardingScreen.tsx'));

    // Oral (including translation) and direct writing of instructions should be successful in their respective commitTexts, and this should be notified only in these two places.
    // The text directly written here indicates the mode used in this run. It should be reported to the host app according to the product mode. The translation report is for translation purposes only; the translation practice recognizes only this mode.
    const notice = (mode: string) =>
      `PressayKeyboardRunBroker.inserted(packageName, currentInputEditorInfo?.packageName, ${mode})`;
    expectAppearsBefore(
      androidKeyboard,
      'connection?.commitText(refinedText, 1) == true',
      notice('mode'),
    );
    expectAppearsBefore(
      androidKeyboard,
      'connection?.commitText(result, 1) == true',
      notice('PressayRunMode.COMMAND'),
    );

    expect(androidRuntime).toContain('putString("mode", mode.productMode)');
    expect(androidKeyboard.match(/PressayKeyboardRunBroker\.inserted\(/gu)).toHaveLength(2);
    expect(androidRuntime).toContain(
      '"PressayKeyboardRunInserted" -> PressayKeyboardRunBroker.attach',
    );
    // The keyboard operation in iOS is executed by the host app: notification is sent only after the final draft is submitted to the keyboard; the welcome page no longer records audio on its own.
    expectSourceToContain(
      appProvider,
      "keyboardRunOutputLanguages.current.has(event.requestId) ? 'translation' : 'dictation'",
    );
    expect(onboarding).not.toContain('createVoiceRun');
    expect(onboarding).toContain('onKeyboardRunSucceeded');
  });

  it('引导不询问无人使用的问卷，并以真实心智模型收尾', () => {
    const onboarding = read('src/app/features/onboarding/OnboardingScreen.tsx');
    const intro = onboarding.indexOf('if (shown === ONBOARDING_STEPS.intro)');
    const languages = onboarding.indexOf('if (shown === ONBOARDING_STEPS.spokenLanguage)');
    const practice = onboarding.indexOf('if (shown === ONBOARDING_STEPS.practice)');

    expect(intro).toBeGreaterThan(0);
    expect(languages).toBeGreaterThan(intro);
    expect(practice).toBeGreaterThan(languages);
    expect(onboarding).not.toContain('surveyQuestions');
    expect(onboarding).not.toContain('<SurveyStep');
    // Leading copy has been moved to planning directory (mobile.* semantic key): source code assertion key, main text assertion directory.
    expect(onboarding).toContain('mobile.onboarding.intro.description');
    expect(onboarding).toContain('mobile.onboarding.practice.description');
    const curatedCatalog = read('src/ui/curated-localizations.json');
    // Edit area deleted: Guided writing and command mode, no intermediary surfaces promised.
    expect(curatedCatalog).toContain('再点一下停止，文字直接写进输入框');
    // There are three modes with their own entry points (gestures「Mode»): Holding up the scroll bar activates translation, and「Help me write」is the command. The statement is given in one sentence without further explanation.
    expect(curatedCatalog).toContain('按住上滑翻译；点「帮我写」说出写作要求');
    expect(curatedCatalog).not.toContain('选中一段文字再点，说的话就是改写指令');
    expect(curatedCatalog).not.toContain('编辑区');
    expect(curatedCatalog).toContain('说话时可以切走或熄屏');
    // The label refers to start and stop, not "stop organizing" — another click will stop the recording and start organizing.
    expect(curatedCatalog).not.toContain('停止整理');
    expect(onboarding).toContain('mobile.onboarding.finish.ready');
    const curatedCopy = JSON.parse(curatedCatalog) as Record<string, { zhCN: string }>;
    expect(curatedCopy['mobile.onboarding.finish.ready'].zhCN).toBe('按下说话，不必打字');
    expect(onboarding).toContain('<BrandMark size={62} />');
    // Under the title and description, the items "Oral Translation / Translation / Help with Writing" are no longer listed side by side: They are not found in the page or copywriting table.
    expect(onboarding).not.toContain('finishStat');
    expect(
      Object.keys(curatedCopy).filter((key) =>
        /^mobile\.onboarding\.finish\.(dictate|translate|edit|tap)_/u.test(key),
      ),
    ).toEqual([]);
    // Delivery: Type the text into the placeholder where the cursor is located. Cut and use the current target.
    // No step of "writing after verification" is performed, nor does it return to the input box at the start.
    const curatedRows = JSON.parse(curatedCatalog) as Record<
      string,
      { zhCN: string; en: string; zhHant: string }
    >;
    const deliveryCopy = [
      'mobile.onboarding.intro.description',
      'mobile.onboarding.finish.description',
    ].flatMap((key) => [curatedRows[key].zhCN, curatedRows[key].en, curatedRows[key].zhHant]);

    expect(curatedRows['mobile.onboarding.finish.description'].zhCN).toContain(
      '整理好的文字直接写进当时的输入框',
    );
    for (const text of deliveryCopy) {
      expect(text).not.toMatch(/由你写入|由你寫入|insert it yourself|field you started in/u);
    }
    // Long-press semantics has been abolished: Guidance should no longer teach "press and speak" or promise automatic writing by the host.
    expect(onboarding).not.toContain('按住说话');
    expect(curatedCatalog).not.toContain('按住说话');
    expect(curatedCatalog).not.toContain('内容自动写入');
    // Permission phase and Typeless are of the same form: Once met, it automatically proceeds without the need for a "Permitted/Proceed" or independent verification page.
    expect(onboarding).toContain('title="切换到 Pressay"');
    expect(onboarding).not.toContain('麦克风已允许');
    expect(onboarding).not.toContain('验证键盘与完全访问');
    // Practice speaking with the voice key on the keyboard, and record the results in the practice box.
    expect(curatedCatalog).toContain('自动为你格式化电子邮件');
    expect(onboarding).not.toContain('自动去掉重复并排版');
    expect(onboarding).not.toContain('<Text style={styles.finishValue}>6×</Text>');
    expect(onboarding).not.toContain('选择模式后按住说话');
  });

  it('首页缺权限整页换成与引导同一组权限页', () => {
    const home = read('src/app/features/home/HomeScreen.tsx');
    const onboarding = read('src/app/features/onboarding/OnboardingScreen.tsx');

    expect(home).toContain('missingPermissionGate(');
    for (const page of ['<MicrophonePage', '<KeyboardPage', '<FullAccessPage']) {
      expect(home).toContain(page);
      expect(onboarding).toContain(page);
    }
    // Single implementation: The permission pages are located only in PermissionPages, and no separate copy is kept in the guide.
    expect(onboarding).not.toContain('function PermissionPage(');
    expect(read('src/app/features/onboarding/PermissionPages.tsx')).toContain(
      'export function PermissionPage(',
    );
  });

  it('完全访问由主 App 直接向系统查询，不信键盘写不进去的回报', () => {
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');

    expect(runtime).toContain('let keyboardFullAccess = UIInputViewController().hasFullAccess');
    expect(runtime).not.toContain('keyboardFile["fullAccessGranted"]');
  });
});
