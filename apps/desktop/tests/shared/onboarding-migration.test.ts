import { describe, expect, it } from 'vitest';
import {
  migrateOnboardingProgress,
  ONBOARDING_FLOW_VERSION,
  ONBOARDING_STEP_KEYS,
} from '../../src/shared/onboarding-flow.js';

describe('旧数字进度按步骤语义迁移', () => {
  it.each(
    [
      { version: 0, expected: [0, 2, 3, 4, 4, 6, 7, 8, 9, 9, 9, 9, 17, 18, 19] },
      {
        version: 1,
        expected: [0, 2, 3, 4, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 15, 15, 17, 18, 19],
      },
      { version: 2, expected: [0, 2, 3, 4, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 15, 17, 18, 19] },
      { version: 3, expected: [0, 2, 3, 4, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] },
      { version: 4, expected: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] },
    ].flatMap(({ version, expected }) =>
      expected.map((target, step) => ({ version, step, target })),
    ),
  )(
    '版本 $version 的第 $step 步迁到版本 5 第 $target 步且重复迁移无副作用',
    ({ version, step, target }) => {
      const next = migrateOnboardingProgress({
        onboardingFlowVersion: version,
        onboardingStep: step,
      });
      expect(ONBOARDING_FLOW_VERSION).toBe(5);
      expect(next).toEqual({ onboardingFlowVersion: 5, onboardingStep: target });
      expect(migrateOnboardingProgress(next)).toBe(next);
    },
  );
  it('新安装从隐私与服务商选择开始，已进入设置的用户保留对应步骤', () => {
    const resume = (step: number) =>
      ONBOARDING_STEP_KEYS[
        migrateOnboardingProgress({ onboardingFlowVersion: 4, onboardingStep: step }).onboardingStep
      ];
    expect(resume(0)).toBe('provider');
    expect(resume(1)).toBe('microphone');
    expect(resume(4)).toBe('shortcut');
    expect(resume(18)).toBe('survey-industry');
  });
  it('坏的越界旧进度夹回行业，未来版本不降级', () => {
    expect(
      migrateOnboardingProgress({ onboardingFlowVersion: 0, onboardingStep: 99 }).onboardingStep,
    ).toBe(ONBOARDING_STEP_KEYS.indexOf('survey-industry'));
    const future = { onboardingFlowVersion: 9, onboardingStep: 24 };

    expect(migrateOnboardingProgress(future)).toBe(future);
  });
});
