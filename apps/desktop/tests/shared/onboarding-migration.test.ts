import { describe, expect, it } from 'vitest';
import {
  migrateOnboardingProgress,
  ONBOARDING_FLOW_VERSION,
  ONBOARDING_STEP_KEYS,
} from '../../src/shared/onboarding-flow.js';

describe('旧数字进度按步骤语义迁移', () => {
  it.each(
    Array.from({ length: 15 }, (_, step) => [
      step,
      step <= 7 ? (step === 4 ? 3 : step) : step <= 11 ? 8 : step + 4,
    ]),
  )('旧第 %i 步恢复到新第 %i 步', (old, expected) => {
    const next = migrateOnboardingProgress({ onboardingFlowVersion: 0, onboardingStep: old! });

    expect(next).toEqual({
      onboardingFlowVersion: ONBOARDING_FLOW_VERSION,
      onboardingStep: expected,
    });
    expect(migrateOnboardingProgress(next)).toBe(next);
  });
  it.each(
    Array.from({ length: 20 }, (_, step) => [
      step,
      step <= 13 ? (step === 4 ? 3 : step) : step <= 16 ? 14 : step - 1,
    ]),
  )('版本 1 第 %i 步迁到第 %i 步，删除页进入改写且迁移幂等', (step, expected) => {
    const next = migrateOnboardingProgress({ onboardingFlowVersion: 1, onboardingStep: step! });

    expect(next).toEqual({ onboardingFlowVersion: 4, onboardingStep: expected });
    expect(migrateOnboardingProgress(next)).toBe(next);
  });
  it.each(
    Array.from({ length: 19 }, (_, step) => [
      step,
      step === 14 || step === 15 ? 14 : step === 4 ? 3 : step,
    ]),
  )('版本 2 第 %i 步恢复到第 %i 步，不跳过未学的改写', (step, expected) => {
    const next = migrateOnboardingProgress({ onboardingFlowVersion: 2, onboardingStep: step! });

    expect(next).toEqual({ onboardingFlowVersion: 4, onboardingStep: expected });
    expect(migrateOnboardingProgress(next)).toBe(next);
  });
  it.each(Array.from({ length: 19 }, (_, step) => [step, step === 4 ? 3 : step]))(
    '版本 3 第 %i 步迁到第 %i 步，口述介绍先于键位确认',
    (step, expected) => {
      const next = migrateOnboardingProgress({ onboardingFlowVersion: 3, onboardingStep: step! });

      expect(next).toEqual({ onboardingFlowVersion: 4, onboardingStep: expected });
      expect(migrateOnboardingProgress(next)).toBe(next);
    },
  );
  it('坏的越界旧进度夹回行业，未来版本不降级', () => {
    expect(
      migrateOnboardingProgress({ onboardingFlowVersion: 0, onboardingStep: 99 }).onboardingStep,
    ).toBe(ONBOARDING_STEP_KEYS.indexOf('survey-industry'));
    const future = { onboardingFlowVersion: 9, onboardingStep: 24 };

    expect(migrateOnboardingProgress(future)).toBe(future);
  });
});
