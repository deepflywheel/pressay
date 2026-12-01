import { describe, expect, it } from 'vitest';
import { expectSourceToContain, read, expectAppearsBefore } from '../support/mobile-source';

describe('iOS 模拟器 QA 构建与离线场景', () => {
  it('iOS 模拟器 QA 使用 Release 同源配置并验证主 App 与键盘产物', () => {
    const packageJson = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const qa = read('scripts/build-ios-simulator-qa.mjs');

    expect(packageJson.scripts['ios:qa']).toBe('node scripts/build-ios-simulator-qa.mjs');
    expectSourceToContain(qa, "'-configuration', 'Release'");
    expectSourceToContain(qa, "'Release-iphonesimulator', 'Pressay.app'");
    expectSourceToContain(qa, "'CODE_SIGN_STYLE=Automatic'");
    expectSourceToContain(qa, "'codesign', ['--verify'");
    // The App Group expectation is derived from the DFAppGroup in the keyboard Info.plist, rather than being hardcoded as a company value.
    // The comparison of the "Info.plist declaration" and the "signature entitlement" still proves the validity.
    // Keyboard holds, Widget does not hold; writing to the defaults will result in false positives for the legally produced signatures.
    expectSourceToContain(qa, "'-extract', 'DFAppGroup'");
    expectSourceToContain(qa, "'main.jsbundle'");
    expectSourceToContain(qa, "'PressayKeyboard.appex'");
    expectSourceToContain(qa, "bundleId !== 'com.deepflywheel.pressay'");
    expectSourceToContain(qa, "process.argv.includes('--offline-fixture')");
    expectSourceToContain(qa, "'PRESSAY_OFFLINE_QA'");
    expectSourceToContain(qa, "'PRESSAY_OFFLINE_QA_ONBOARDING_STEP'");
    expectSourceToContain(qa, "'simctl', 'install'");
  });

  it('iOS 隔离 UI fixture 仅在 Simulator 显式环境变量下跳过生产同步', () => {
    const provider = read('src/app/AppProvider.tsx');
    const runtime = read('ios/PressayMobile/PressayMobileRuntime.swift');
    const voiceFlow = read('src/services/voice-flow.ts');

    expect(runtime).toContain('#if targetEnvironment(simulator)');
    expect(runtime).toContain('ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA"] == "1"');
    expect(runtime).toContain(
      'ProcessInfo.processInfo.environment["PRESSAY_OFFLINE_QA_ONBOARDING_STEP"]',
    );
    expect(provider).toContain('offlineQaFixture.current');
    expect(provider).toContain("email: 'qa@pressay.invalid'");
    expect(provider).toContain("expiresAt: '2099-01-01T00:00:00.000Z'");
    expect(provider).toContain('offlineQaOnboardingStep');
    expect(provider).toContain('offlineQaFixture: offlineQaFixture.current');
    expect(provider).toContain('setStats(null)');
    expect(provider).toContain("throw new Error('offline_qa_network_blocked')");
    expectAppearsBefore(
      voiceFlow,
      'if (this.options.offlineQaFixture)',
      'voiceTicketWarmSlot.claim',
    );
  });
});
