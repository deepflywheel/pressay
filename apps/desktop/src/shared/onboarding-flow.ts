/** The sole source of the desktop step sequence; Version 0 is the released old 15-step progress. */
export const ONBOARDING_FLOW_VERSION = 4;
export const ONBOARDING_STEP_KEYS = [
  'permissions',
  'microphone',
  'languages',
  'dictation-intro',
  'shortcut',
  'practice-fillers',
  'practice-correction',
  'practice-structure',
  'translation-intro',
  'translation-shortcut',
  'translation-settings',
  'practice-translate',
  'command-intro',
  'command-shortcut',
  'practice-rewrite',
  'practice-create',
  'survey-source',
  'survey-role',
  'survey-industry',
] as const;
export type OnboardingStepKey = (typeof ONBOARDING_STEP_KEYS)[number];

/** Migrate only the device progress, without reading or resetting the account completion markers, language settings, and questionnaires. */
export function migrateOnboardingProgress(device: {
  onboardingStep: number;
  onboardingFlowVersion: number;
}): { onboardingStep: number; onboardingFlowVersion: number } {
  if (device.onboardingFlowVersion >= ONBOARDING_FLOW_VERSION) return device;
  let step: number;
  if (device.onboardingFlowVersion === 3) {
    step = Math.min(18, Math.max(0, Math.trunc(device.onboardingStep)));
  } else if (device.onboardingFlowVersion === 2) {
    const old = Math.min(18, Math.max(0, Math.trunc(device.onboardingStep)));
    step = old === 14 || old === 15 ? 14 : old;
  } else if (device.onboardingFlowVersion === 1) {
    const old = Math.min(19, Math.max(0, Math.trunc(device.onboardingStep)));
    step = old <= 13 ? old : old <= 16 ? 14 : old - 1;
  } else {
    const old = Math.min(14, Math.max(0, Math.trunc(device.onboardingStep)));
    const key: OnboardingStepKey =
      old <= 7
        ? ONBOARDING_STEP_KEYS[old]!
        : old <= 11
          ? 'translation-intro'
          : old === 12
            ? 'survey-source'
            : old === 13
              ? 'survey-role'
              : 'survey-industry';
    step = ONBOARDING_STEP_KEYS.indexOf(key);
  }
  // In both the old step 3/4, return to the new transition page. Do not introduce unverified key positions as learned patterns.
  return { onboardingStep: step === 4 ? 3 : step, onboardingFlowVersion: ONBOARDING_FLOW_VERSION };
}
