import { describe, expect, it } from 'vitest';
import { expectSourceToContain, read, keyboardSources } from '../support/mobile-source';

describe('移动端界面语言与本地化接线', () => {
  it('三语界面不透传服务端、网络或 iOS 原生技术错误', () => {
    const apiErrors = read('src/services/api-error.ts');
    const auth = read('src/app/features/account/AuthScreen.tsx');
    const onboarding = read('src/app/features/onboarding/OnboardingScreen.tsx');

    expect(apiErrors).toContain('userFacingErrorKey');
    expect(apiErrors).not.toContain('error instanceof Error ? error.message');
    // The email verification code handles errors corrected within the app, and if the browser bounce fails, a general message is displayed.
    expectSourceToContain(
      auth,
      "failure instanceof NoResponseError ? 'mobile.auth.no_response' : '登录未完成，请重试。'",
    );
    expectSourceToContain(
      auth,
      "operation === 'send' || operation === 'verify' ? userFacingErrorKey(failure, fallback) : fallback",
    );
    expect(auth).not.toMatch(/caught\.message|error\.message/u);
    expect(onboarding).not.toContain('caught.message');
  });

  it('主 App、iOS 键盘与商店素材共享同一个显式界面语言', () => {
    const keyboard = keyboardSources();
    const screenshots = read('scripts/store/generate-app-store-screenshots.mjs');
    const shots = JSON.parse(read('store/app-store/screenshots.json')) as Record<
      string,
      { app: string }
    >;
    const english = JSON.parse(read('store/app-store/en-US.json')) as Record<string, string>;
    const traditional = JSON.parse(read('store/app-store/zh-Hant.json')) as Record<string, string>;

    // The interface language is only written in the device.json of the host app; keyboard extensions are read from that file.
    expect(keyboard).toContain('"locale": displayLocale()');
    expect(keyboard).not.toContain('display_locale');
    // The mapping from .lproj only has one copy of PressayLocalization: writing it separately on each end will cause drift.
    // A certain end quietly falls back into another language, while it is compiled too much and only appears on devices.
    expect(keyboard).toContain('PressayLocalization.text(key, locale: displayLocale())');
    expect(read('ios/Shared/PressayLocalization.swift')).toContain(
      'case "zh-TW": return "zh-Hant"',
    );
    expect(
      Object.fromEntries(Object.entries(shots).map(([store, locale]) => [store, locale.app])),
    ).toEqual({ 'en-US': 'en-US', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' });
    expect(read('scripts/store/store-screenshots.mjs')).toContain('localeOverride: locale.app');
    expect(screenshots).toContain("'setenv', 'PRESSAY_OFFLINE_QA', '1'");
    expect(english.privacyPolicyUrl).toBe('https://pressay.ai/en/privacy');
    expect(english.supportUrl).toBe('https://pressay.ai/en/help');
    expect(traditional.privacyPolicyUrl).toBe('https://pressay.ai/zh-hant/privacy');
    expect(traditional.supportUrl).toBe('https://pressay.ai/zh-hant/help');
  });

  it('Android 原生键盘、错误态与录音通知跟随三语界面，不混入硬编码简中', () => {
    const native = [
      'PressayKeyboardService.kt',
      'PressayVoiceClient.kt',
      'PressayProviderAdapters.kt',
      'PressayRewriteClient.kt',
      'PressayMobileRuntimeModule.kt',
      'PressayAudioForegroundService.kt',
    ]
      .map((file) => read(`android/app/src/main/java/com/deepflywheel/pressay/${file}`))
      .join('\n');
    const defaults = read('android/app/src/main/res/values/strings.xml');
    const simplified = read('android/app/src/main/res/values-zh-rCN/strings.xml');
    const traditional = read('android/app/src/main/res/values-zh-rTW/strings.xml');
    const helper = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayNativeStrings.kt',
    );
    const hanLiterals = [...native.matchAll(/"([^"\n]*\p{Script=Han}[^"\n]*)"/gu)].map(
      (match) => match[1],
    );

    // The unique Chinese character literal is the very short name (catalog glyph) displayed on the switch key on the pinyin keyboard, not an interface description.
    expect(hanLiterals).toEqual(['拼']);
    // Standby title is the same as Typeless: only write "Click to Speak".
    expect(defaults).toContain('<string name="capsule_idle">Tap to speak</string>');
    expect(simplified).toContain('<string name="capsule_idle">点击说话</string>');
    expect(traditional).toContain('<string name="capsule_idle">點擊開始說話</string>');
    expect(helper).toContain('PressayStore.forContext(context).displayLocale()');
    expect(helper).toContain('createConfigurationContext');
    expect(native).not.toContain('fail(error.message ?:');
    expect(native).not.toContain('onFailure(error.message ?:');
    expect(native).not.toContain('◖ Pressay');
  });

  it('用户内容明确绕过界面本地化', () => {
    const onboarding = read('src/app/features/onboarding/OnboardingScreen.tsx');
    const history = read('src/app/features/history/HistoryScreen.tsx');

    // The results of the guided exercise are written into the exercise box via the keyboard, and the page no longer uses Text to summarize the user's content.
    expect(onboarding).not.toMatch(/resultText|demoResult/u);
    expect(history).toContain('localize={false} selectable');
  });
});
