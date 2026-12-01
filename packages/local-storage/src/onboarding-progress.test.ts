import { describe, expect, it } from 'vitest';

import { onboardingProgressFor } from './onboarding-progress.js';

describe('设备引导进度的账户归属', () => {
  const COUNT = 13;

  it('本账户的进度原样续接，包括已走完的', () => {
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: 'u1' }, 'u1', COUNT)).toBe(
      7,
    );
    expect(
      onboardingProgressFor({ onboardingStep: COUNT, onboardingOwnerId: 'u1' }, 'u1', COUNT),
    ).toBe(COUNT);
  });

  it('删号后同邮箱重登是新账户：别的账户留下的进度一律从头', () => {
    expect(
      onboardingProgressFor({ onboardingStep: COUNT, onboardingOwnerId: 'deleted' }, 'u1', COUNT),
    ).toBe(0);
    expect(
      onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: 'deleted' }, 'u1', COUNT),
    ).toBe(0);
  });

  it('旧版没记归属：没走完的归当前账户续接，走完的视为别人的', () => {
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: null }, 'u1', COUNT)).toBe(
      7,
    );
    expect(onboardingProgressFor({ onboardingStep: 7 }, 'u1', COUNT)).toBe(7);
    expect(
      onboardingProgressFor({ onboardingStep: COUNT, onboardingOwnerId: null }, 'u1', COUNT),
    ).toBe(0);
  });

  it('没有当前账户时不认任何进度', () => {
    expect(onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: 'u1' }, null, COUNT)).toBe(
      0,
    );
    expect(
      onboardingProgressFor({ onboardingStep: 7, onboardingOwnerId: null }, undefined, COUNT),
    ).toBe(0);
  });
});
