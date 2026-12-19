/** The sole source of the desktop step sequence; Version 0 is the released old 15-step progress. */
export const ONBOARDING_FLOW_VERSION = 5;
const VERSION_4_STEP_KEYS = [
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
export const ONBOARDING_STEP_KEYS = ['provider', ...VERSION_4_STEP_KEYS] as const;
export type OnboardingStepKey = (typeof ONBOARDING_STEP_KEYS)[number];

/** Migrate only the device progress, without reading or resetting the account completion markers, language settings, and questionnaires. */
export function migrateOnboardingProgress(device: {
  onboardingStep: number;
  onboardingFlowVersion: number;
}): { onboardingStep: number; onboardingFlowVersion: number } {
  if (device.onboardingFlowVersion >= ONBOARDING_FLOW_VERSION) return device;
  // Convert earlier formats to the version 4 layout before inserting the provider page.
  let step: number;
  if (device.onboardingFlowVersion >= 3) {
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
        ? VERSION_4_STEP_KEYS[old]!
        : old <= 11
          ? 'translation-intro'
          : old === 12
            ? 'survey-source'
            : old === 13
              ? 'survey-role'
              : 'survey-industry';
    step = VERSION_4_STEP_KEYS.indexOf(key);
  }
  // Versions 0–3 had not introduced dictation before key confirmation.
  if (device.onboardingFlowVersion < 4 && step === 4) step = 3;
  // Unstarted setups begin with privacy. Preserve the destination of every in-progress setup.
  const key = step === 0 ? 'provider' : VERSION_4_STEP_KEYS[step]!;
  return {
    onboardingStep: ONBOARDING_STEP_KEYS.indexOf(key),
    onboardingFlowVersion: ONBOARDING_FLOW_VERSION,
  };
}
