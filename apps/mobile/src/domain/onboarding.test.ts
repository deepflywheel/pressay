import { expectSourceToContain } from '../../tests/support/mobile-source';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { VOICE_KEYBOARD, catalogItem, type KeyboardEntry } from './keyboard-catalog';
import {
  advanceOnboarding,
  loginDefaultKeyboards,
  ONBOARDING_STEP_COUNT,
  ONBOARDING_STEPS,
  onboardingSpokenLanguages,
  onboardingStepConfirmed,
  onboardingGatePassed,
  onboardingMissingGate,
  onboardingProgressFor,
  missingPermissionGate,
  onboardingTypingKeyboards,
  onboardingVisibleSteps,
  recommendedTypingKeyboards,
  typingKeyboardChanges,
  type OnboardingPermissionInfo,
} from './onboarding';

const languageStep = ONBOARDING_STEPS.spokenLanguage;

/**
 * Pre-populated guide progress and language steps.
 *
 * Previously, the account preference `onboardingCompleted` was used to determine whether it was "never set": it was only set after the entire boot process was completed.
 * During the initialization process, this value is always false. The user is recommended to delete the language step completely, confirm writing an empty array, and return to the previous step (or exit the re-entry).
 * At that time, the progress of persistence has been reduced back. Come back again, it's recommended to return as it was. Confirm it again and then select him.
 * The fully automatic recognition label changed to zh+en, so the check now uses onboarding progress on the device.
 */
describe('引导进度', () => {
  it('返回上一步不回退进度：确认过的语言步骤在重入后仍然算已确认', () => {
    let progress = 0;
    for (let step = 0; step < languageStep; step += 1) progress = advanceOnboarding(progress, step);

    expect(onboardingStepConfirmed(progress, languageStep)).toBe(false);

    // Confirm language step → Proceed; then return to the previous step (only moves the navigation position, progress remains unchanged).
    progress = advanceOnboarding(progress, languageStep);

    expect(onboardingStepConfirmed(progress, languageStep)).toBe(true);
    expect(advanceOnboarding(progress, languageStep - 1)).toBe(progress);
    expect(onboardingStepConfirmed(progress, languageStep)).toBe(true);
  });

  it('进度记着归属账户：别的账户的进度不沿用，旧版未记归属的只续接没走完的', () => {
    const done = ONBOARDING_STEP_COUNT;
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: 'u1' }, 'u1')).toBe(7);
    expect(onboardingProgressFor({ onboardingStep: done, onboardingOwnerId: 'u1' }, 'u1')).toBe(
      done,
    );
    // Re-register with the original email after deletion: The server has created a new account, and the progress of the old account on the device is not associated with it.
    expect(
      onboardingProgressFor({ onboardingStep: done, onboardingOwnerId: 'deleted' }, 'u1'),
    ).toBe(0);
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: 'deleted' }, 'u1')).toBe(
      0,
    );
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: null }, 'u1')).toBe(7);
    expect(onboardingProgressFor({ onboardingStep: done, onboardingOwnerId: null }, 'u1')).toBe(0);
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: 'u1' }, null)).toBe(0);
  });

  it('引导没有返回：屏上不设返回入口，浏览位置只经 moveTo 向前，且语言步骤只看设备进度', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'src/app/features/onboarding/OnboardingScreen.tsx'),
      'utf8',
    );

    expect(source).not.toMatch(/const back = |'返回'/u);
    const moveTo = source.match(/const moveTo = [\s\S]*?\n {2}\};/u)?.[0] ?? '';

    expect(moveTo).toContain('setCursor');
    expect(moveTo, '移动浏览位置不写进度：进度只在 next 与练习完成处前进').not.toContain(
      'dispatch',
    );
    expectSourceToContain(
      source,
      'onboardingStepConfirmed(progress, ONBOARDING_STEPS.spokenLanguage)',
    );
    // The "Guide Completed" in account preferences is only written once when the entire guide is completed, and does not participate in any step-specific judgments.
    expect(source.match(/onboardingCompleted/g) ?? []).toHaveLength(1);
    expectSourceToContain(source, 'updatePreferences({onboardingCompleted: true})');
  });

  it('步骤表自身是 0..N-1 的连续序号，步骤总数据此派生', () => {
    // When a constant is set to a single number, if the step is forgotten to be changed, the cap value and the progress bar will both show one less step silently.
    // Both cases where the constant is referenced on both sides are green. After derivation, it is changed to focus on the step table itself.
    const indexes: number[] = Object.values(ONBOARDING_STEPS);

    expect([...indexes].sort((left, right) => left - right)).toEqual(
      indexes.map((_, index) => index),
    );
    expect(ONBOARDING_STEP_COUNT).toBe(indexes.length);
    expect(advanceOnboarding(0, indexes.length - 1)).toBe(indexes.length);
  });

  it('进度不越过步骤表，最后一步推进到 STEP_COUNT 表示整条引导走完', () => {
    let progress = 0;
    for (let round = 0; round < ONBOARDING_STEP_COUNT + 3; round += 1) {
      progress = advanceOnboarding(progress, Math.min(round, ONBOARDING_STEP_COUNT - 1));
    }

    expect(progress).toBe(ONBOARDING_STEP_COUNT);
  });
});

describe('语言步骤的语言清单', () => {
  it('未确认过时预填中英文推荐，删掉的推荐不再出现', () => {
    expect(onboardingSpokenLanguages({ chosen: [], dismissed: [], confirmed: false })).toEqual([
      'zh',
      'en',
    ]);
    expect(
      onboardingSpokenLanguages({ chosen: ['ja'], dismissed: ['en'], confirmed: false }),
    ).toEqual(['ja', 'zh']);
  });

  it('确认过空数组后重挂：不显示推荐，确认写入的仍然是空数组', () => {
    const dismissed = ['zh', 'en'];
    const confirmedWrite = onboardingSpokenLanguages({ chosen: [], dismissed, confirmed: false });

    expect(confirmedWrite).toEqual([]);

    // Re-hanging: The locally dismissed component is cleared when unmounted, leaving only an empty array saved in the account.
    expect(
      onboardingSpokenLanguages({ chosen: confirmedWrite, dismissed: [], confirmed: true }),
    ).toEqual([]);
  });

  it('确认过的非空选择原样回显，不再补齐到三个', () => {
    expect(onboardingSpokenLanguages({ chosen: ['ja'], dismissed: [], confirmed: true })).toEqual([
      'ja',
    ]);
  });
});

/**
 * Add typing keyboard step: The list that is newly installed only has a voice interface. The typing keyboard can be added in this step or in the settings.
 */
describe('添加打字键盘步骤', () => {
  const english = 'ime:en-US:qwerty';
  const pinyin = 'ime:zh-CN:pinyin-qwerty';
  const entry = (id: string): KeyboardEntry => catalogItem(id)!.entry;

  it('紧跟在切换键盘之后：键盘确实可用了，才问要不要加打字面', () => {
    expect(ONBOARDING_STEPS.typingKeyboards).toBe(ONBOARDING_STEPS.switchKeyboard + 1);
  });

  it('推荐英文与系统语言对应的键盘：先完整区域、再按语言取目录里第一个（onboarding，与 Typeless 同）', () => {
    expect(recommendedTypingKeyboards('en-US')).toEqual([english]);
    expect(recommendedTypingKeyboards('pt-BR')).toEqual([english, 'ime:pt-BR:qwerty']);
    expect(recommendedTypingKeyboards('de-AT')).toEqual([english, 'ime:de-DE:qwertz']);
    expect(recommendedTypingKeyboards('es_AR')).toEqual([english, 'ime:es-ES:qwerty']);
    expect(recommendedTypingKeyboards('ru')).toEqual([english, 'ime:ru-RU:jcuken']);
    // Languages not yet listed in the directory are recommended to be listed in English.
    expect(recommendedTypingKeyboards('ja-JP')).toEqual([english]);
  });

  it('中文按书写体系：简体系统推荐简体拼音，繁体系统在目录有繁体键盘前不推荐', () => {
    expect(recommendedTypingKeyboards('zh-Hans-CN')).toEqual([english, pinyin]);
    expect(recommendedTypingKeyboards('zh-CN')).toEqual([english, pinyin]);
    expect(recommendedTypingKeyboards('zh-Hant-TW')).toEqual([english]);
    expect(recommendedTypingKeyboards('zh-HK')).toEqual([english]);
  });

  it('未确认过时在已启用之上预填推荐；确认过只回显已启用的', () => {
    const recommended = [english, pinyin];

    expect(
      onboardingTypingKeyboards({ enabled: [VOICE_KEYBOARD], recommended, confirmed: false }),
    ).toEqual([english, pinyin]);
    // Recommended action was canceled during confirmation: Return and re-enter, and the recommended action cannot be restored.
    expect(
      onboardingTypingKeyboards({ enabled: [VOICE_KEYBOARD], recommended, confirmed: true }),
    ).toEqual([]);
    expect(
      onboardingTypingKeyboards({
        enabled: [VOICE_KEYBOARD, entry(pinyin)],
        recommended,
        confirmed: true,
      }),
    ).toEqual([pinyin]);
  });

  it('确认时按目录顺序追加勾上的、移除取消勾选的已启用打字面，语音面不动', () => {
    expect(typingKeyboardChanges([VOICE_KEYBOARD], [pinyin, english])).toEqual({
      add: [entry(english), entry(pinyin)],
      remove: [],
    });
    expect(
      typingKeyboardChanges([VOICE_KEYBOARD, entry(english), entry(pinyin)], [english]),
    ).toEqual({ add: [], remove: [pinyin] });
    expect(typingKeyboardChanges([VOICE_KEYBOARD], [])).toEqual({ add: [], remove: [] });
  });
});

describe('引导步骤回归', () => {
  it('步骤 id 与顺序保持兼容', () => {
    const implemented = Object.entries(ONBOARDING_STEPS)
      .sort(([, left], [, right]) => left - right)
      .map(([id]) => id);

    expect(implemented).toEqual([
      'privacy',
      'microphone',
      'addKeyboard',
      'fullAccess',
      'switchKeyboard',
      'typingKeyboards',
      'intro',
      'spokenLanguage',
      'practice',
      'translationLanguage',
      'translationPractice',
      'commandPractice',
      'finish',
    ]);
  });
});

/**
 * Permission page is the same as Typeless: only one item is missing per page, and it automatically advances if the requirement is met. There are no "allowed" states or "continue" options.
 * iOS fully accesses the system queries directly by the host app; the fact that the page is fully accessed is just one of these facts.
 */
describe('权限页的放行判据', () => {
  const base: OnboardingPermissionInfo = {
    loaded: true,
    microphone: 'granted',
    keyboardEnabled: true,
    keyboardSelected: true,
    keyboardFullAccess: true,
    keyboardLastSeenAt: 5_000,
  };

  it('麦克风与添加键盘只看系统报告', () => {
    expect(
      onboardingGatePassed(ONBOARDING_STEPS.microphone, { ...base, microphone: 'denied' }, 'ios'),
    ).toBe(false);
    expect(onboardingGatePassed(ONBOARDING_STEPS.microphone, base, 'android')).toBe(true);
    expect(
      onboardingGatePassed(
        ONBOARDING_STEPS.addKeyboard,
        { ...base, keyboardEnabled: false },
        'ios',
      ),
    ).toBe(false);
    expect(onboardingGatePassed(ONBOARDING_STEPS.addKeyboard, base, 'android')).toBe(true);
  });

  it('完全访问：Android 没有这一页；iOS 只看系统报告，键盘出现过与否都不放行关闭态', () => {
    const off = { ...base, keyboardFullAccess: false };

    expect(onboardingGatePassed(ONBOARDING_STEPS.fullAccess, off, 'android')).toBe(true);
    expect(onboardingGatePassed(ONBOARDING_STEPS.fullAccess, base, 'ios')).toBe(true);
    expect(onboardingGatePassed(ONBOARDING_STEPS.fullAccess, off, 'ios')).toBe(false);
    expect(
      onboardingGatePassed(ONBOARDING_STEPS.fullAccess, { ...off, keyboardLastSeenAt: 0 }, 'ios'),
    ).toBe(false);
  });

  it('首页缺权限整页换页：顺序与 Typeless 相同，权限没读到之前不判', () => {
    expect(
      missingPermissionGate({ ...base, loaded: false, microphone: 'denied' }, 'ios'),
    ).toBeNull();
    expect(
      missingPermissionGate({ ...base, microphone: 'denied', keyboardEnabled: false }, 'ios'),
    ).toBe('microphone');
    expect(
      missingPermissionGate({ ...base, keyboardEnabled: false, keyboardFullAccess: false }, 'ios'),
    ).toBe('addKeyboard');
    expect(
      missingPermissionGate({ ...base, keyboardFullAccess: false, keyboardSelected: false }, 'ios'),
    ).toBe('fullAccess');
    expect(missingPermissionGate({ ...base, keyboardSelected: false }, 'ios')).toBeNull();
    expect(missingPermissionGate({ ...base, keyboardFullAccess: false }, 'android')).toBeNull();
    expect(missingPermissionGate({ ...base, keyboardSelected: false }, 'android')).toBe(
      'switchKeyboard',
    );
    expect(missingPermissionGate(base, 'android')).toBeNull();
  });

  it('切换键盘：iOS 没有这一页（练习时键盘不对才就地弹切换页）；Android 要已切为当前输入法', () => {
    expect(onboardingGatePassed(ONBOARDING_STEPS.switchKeyboard, base, 'ios')).toBe(true);
    expect(
      onboardingGatePassed(
        ONBOARDING_STEPS.switchKeyboard,
        { ...base, keyboardSelected: false, keyboardLastSeenAt: 0 },
        'ios',
      ),
    ).toBe(true);
    expect(
      onboardingGatePassed(
        ONBOARDING_STEPS.switchKeyboard,
        { ...base, keyboardSelected: false },
        'android',
      ),
    ).toBe(false);
    expect(onboardingGatePassed(ONBOARDING_STEPS.switchKeyboard, base, 'android')).toBe(true);
  });

  it('越过权限页后又缺了麦克风或键盘：先回到缺的那一页；权限没读到之前不判', () => {
    const later = ONBOARDING_STEPS.practice;

    expect(onboardingMissingGate(later, base)).toBeNull();
    expect(onboardingMissingGate(later, { ...base, microphone: 'denied' })).toBe(
      ONBOARDING_STEPS.microphone,
    );
    expect(onboardingMissingGate(later, { ...base, keyboardEnabled: false })).toBe(
      ONBOARDING_STEPS.addKeyboard,
    );
    expect(
      onboardingMissingGate(later, { ...base, loaded: false, microphone: 'denied' }),
    ).toBeNull();
    expect(
      onboardingMissingGate(ONBOARDING_STEPS.microphone, { ...base, microphone: 'denied' }),
    ).toBeNull();
  });

  it('Android 的步骤序列里没有完全访问页，iOS 的没有切换键盘页，同意页的保留位两端都不出现', () => {
    expect(onboardingVisibleSteps('ios')).toContain(ONBOARDING_STEPS.fullAccess);
    expect(onboardingVisibleSteps('ios')).not.toContain(ONBOARDING_STEPS.switchKeyboard);
    expect(onboardingVisibleSteps('ios')).not.toContain(ONBOARDING_STEPS.privacy);
    expect(onboardingVisibleSteps('ios')).toHaveLength(ONBOARDING_STEP_COUNT - 2);
    expect(onboardingVisibleSteps('android')).not.toContain(ONBOARDING_STEPS.fullAccess);
    expect(onboardingVisibleSteps('android')).toContain(ONBOARDING_STEPS.switchKeyboard);
    expect(onboardingVisibleSteps('android')).toHaveLength(ONBOARDING_STEP_COUNT - 2);
  });
});

describe('登录后的默认键盘', () => {
  const voice = { type: 'voice', id: 'voice' } as const;
  const fresh = { enabled: [voice], optedOut: [], progress: 0 };

  it('简体中文系统：英文加拼音；英文系统只有英文；繁体系统目录里没有对应键盘，只有英文', () => {
    expect(
      loginDefaultKeyboards({ ...fresh, systemLocale: 'zh-Hans-CN' }).map((entry) => entry.id),
    ).toEqual(['ime:en-US:qwerty', 'ime:zh-CN:pinyin-qwerty']);
    expect(
      loginDefaultKeyboards({ ...fresh, systemLocale: 'en-US' }).map((entry) => entry.id),
    ).toEqual(['ime:en-US:qwerty']);
    expect(
      loginDefaultKeyboards({ ...fresh, systemLocale: 'zh-Hant-TW' }).map((entry) => entry.id),
    ).toEqual(['ime:en-US:qwerty']);
  });

  it('已有打字面、确认过添加打字键盘那一步（含跳过）都不再动', () => {
    const english = loginDefaultKeyboards({ ...fresh, systemLocale: 'en-US' });

    expect(
      loginDefaultKeyboards({ ...fresh, enabled: [voice, ...english], systemLocale: 'zh-Hans-CN' }),
    ).toEqual([]);
    expect(
      loginDefaultKeyboards({
        ...fresh,
        progress: ONBOARDING_STEPS.typingKeyboards + 1,
        systemLocale: 'zh-Hans-CN',
      }),
    ).toEqual([]);
  });

  it('用户移除过的键盘不补回', () => {
    expect(
      loginDefaultKeyboards({
        ...fresh,
        optedOut: ['ime:zh-CN:pinyin-qwerty'],
        systemLocale: 'zh-Hans-CN',
      }).map((entry) => entry.id),
    ).toEqual(['ime:en-US:qwerty']);
  });
});
