import { normalizeSpokenLanguages, resolveOnboardingSpokenLanguages } from '@pressay/contracts';
import { onboardingProgressFor as sharedOnboardingProgressFor } from '@pressay/local-storage';

import { KEYBOARD_CATALOG, isTypingKeyboard, type KeyboardEntry } from './keyboard-catalog';

/**
 * Guiding step model.
 *
 * The step numbers refer to the facts that can be referenced. The language steps should be determined based on these facts—that is, it has been confirmed that such steps do not exist on this device.
 * The iOS standby microphone recording mode automatically prepares when microphone authorization is in place, so there is no separate "always voice" activation step.
 * Microphone to switch keyboard is a permission phase: Proceed automatically if met; full access only available on iOS.
 *
 * Serial number 0 is reserved: The data sending consent page was the first step of the boot process. Now it serves as a pre-page after login, and is not part of the boot process.
 *. The location remains unchanged; the progress of the devices that have been archived and the step numbers of the offline fixtures do not need to be migrated.
 */
export const ONBOARDING_STEPS = {
  privacy: 0,
  microphone: 1,
  addKeyboard: 2,
  fullAccess: 3,
  switchKeyboard: 4,
  typingKeyboards: 5,
  intro: 6,
  spokenLanguage: 7,
  practice: 8,
  translationLanguage: 9,
  translationPractice: 10,
  commandPractice: 11,
  finish: 12,
} as const;

/**
 * The total number of steps can only be derived from the step table.
 *
 * Writing a fixed number is like unattended repetition: added step 11 but forgotten to modify it, `advanceOnboarding` will
 * Silent cap ahead (never reaches the target even after completing the entire process), the progress bar shows "n / N steps" with just one step in between.
 * And the test cases referencing this constant are still passed.
 */
export const ONBOARDING_STEP_COUNT = Object.keys(ONBOARDING_STEPS).length;

/**
 * The persisted `device.onboardingStep` is the **furthest step reached**, and it never decreases.
 * Return to the previous step and move only the browsing position within this session. The progress has been rolled back, and those who "have confirmed the steps" may not remember them.
 * The empty array explicitly selected by the user in the language step will be filled back with the recommended values.
 */
export function advanceOnboarding(progress: number, step: number): number {
  return Math.max(progress, Math.min(step + 1, ONBOARDING_STEP_COUNT));
}

/**
 * Current account's boot progress on this device: Data left by other accounts (including re-establishing after deletion) will not be used.
 * Rules are shared with the package, the same for desktop.
 */
export function onboardingProgressFor(
  device: { onboardingStep: number; onboardingOwnerId?: string | null },
  ownerId: string | null,
): number {
  return sharedOnboardingProgressFor(device, ownerId, ONBOARDING_STEP_COUNT);
}

/** Has this step been confirmed on this device? Confirmation means that it has been moved to a later step. */
export function onboardingStepConfirmed(progress: number, step: number): boolean {
  return progress > step;
}

/**
 * Language steps to be displayed and language to be written during confirmation.
 *
 * It is recommended to use interface pre-filling without confirmation, as it is not a permanent decision. Confirmation should be made after entering (including returning to the previous step and re-entering).
 * What is saved is echoed; empty arrays remain unselected. The default language is used for execution, without the need to select tags.
 */
export function onboardingSpokenLanguages(options: {
  chosen: readonly string[];
  dismissed: readonly string[];
  confirmed: boolean;
}): string[] {
  if (options.confirmed) return normalizeSpokenLanguages(options.chosen);
  return resolveOnboardingSpokenLanguages(options.chosen).filter(
    (code) => !options.dismissed.includes(code),
  );
}

/**
 * Recommended steps to add a typing keyboard: English, with a keyboard corresponding to the system language—
 * First select the entire region, then the first item in the directory by language (same as Typeless). The input parameter is the original region string of the system.
 * (`de-DE`, `zh-Hans-CN`), it is not a trilingual interface language: the interface of the German system is in English, and the keyboard should still be recommended for German.
 *
 * It is not recommended to use traditional Chinese in the directory before having a traditional Chinese keyboard—traditional characters cannot be typed using simplified pinyin, and it is recommended that users delete them again.
 */
export function recommendedTypingKeyboards(systemLocale: string): string[] {
  const parts = systemLocale.replace(/_/gu, '-').split('-').filter(Boolean);
  const language = (parts[0] ?? '').toLowerCase();
  const rest = parts.slice(1);
  const script = rest.find((part) => /^[a-z]{4}$/iu.test(part))?.toLowerCase() ?? '';
  const region = rest.find((part) => /^([a-z]{2}|\d{3})$/iu.test(part))?.toUpperCase() ?? '';
  const typing = KEYBOARD_CATALOG.flatMap(({ entry }) => (entry.type === 'ime' ? [entry] : []));
  const english = typing.find((entry) => entry.locale === 'en-US')?.id;
  let match: string | undefined;
  if (language === 'zh') {
    const traditional = script === 'hant' || (!script && ['TW', 'HK', 'MO'].includes(region));
    match = traditional ? undefined : typing.find((entry) => entry.locale === 'zh-CN')?.id;
  } else if (language) {
    match =
      typing.find((entry) => entry.locale === `${language}-${region}`)?.id ??
      typing.find((entry) => entry.locale.split('-')[0] === language)?.id;
  }
  return [...new Set([english, match].filter((id): id is string => Boolean(id)))];
}

/**
 * Default keyboard list after login (manage "Persistence and Default): This device does not have any typing surfaces yet, and has not been confirmed
 * When adding the "Add Typing Keyboard" step, add a keyboard that corresponds to the system language. The voice interface remains as the primary option.
 *
 * Users do not need to go through the initialization process or fully access the system to type. It is not recommended to pre-fill the fields, but to write them directly into the list. Therefore, all three points must be kept in mind:
 * Steps that have been removed by the user will not be restored; steps that have been confirmed (including skipped ones) will not be executed again; areas that have already been typed will not be overlapped.
 */
export function loginDefaultKeyboards(options: {
  enabled: readonly KeyboardEntry[];
  optedOut: readonly string[];
  progress: number;
  systemLocale: string;
}): KeyboardEntry[] {
  if (onboardingStepConfirmed(options.progress, ONBOARDING_STEPS.typingKeyboards)) return [];
  if (options.enabled.some(isTypingKeyboard)) return [];
  const wanted = new Set(
    recommendedTypingKeyboards(options.systemLocale).filter((id) => !options.optedOut.includes(id)),
  );
  return KEYBOARD_CATALOG.filter(({ entry }) => wanted.has(entry.id)).map(({ entry }) => entry);
}

/**
 * Type keyboard selected in steps.
 *
 * Same criteria as language steps: It is recommended to only pre-fill if it has not been confirmed to be outdated; if it has been confirmed (including skipping), only the enabled ones will be echoed.
 * Return and re-enter without adding recommendations that the user did not request.
 */
export function onboardingTypingKeyboards(options: {
  enabled: readonly KeyboardEntry[];
  recommended: readonly string[];
  confirmed: boolean;
}): string[] {
  const enabled = options.enabled.filter(isTypingKeyboard).map((entry) => entry.id);
  if (options.confirmed) return enabled;
  return [...new Set([...enabled, ...options.recommended])];
}

/** During confirmation, add or remove keys from the keyboard list: mark the ones not enabled and add them in alphabetical order, remove the ones marked as enabled. */
export function typingKeyboardChanges(
  enabled: readonly KeyboardEntry[],
  selected: readonly string[],
): { add: KeyboardEntry[]; remove: string[] } {
  const enabledIds = new Set(enabled.map((entry) => entry.id));
  const chosen = new Set(selected);
  return {
    add: KEYBOARD_CATALOG.filter(
      ({ entry }) => chosen.has(entry.id) && !enabledIds.has(entry.id),
    ).map(({ entry }) => entry),
    remove: enabled
      .filter((entry) => isTypingKeyboard(entry) && !chosen.has(entry.id))
      .map((entry) => entry.id),
  };
}

export type OnboardingPlatform = 'ios' | 'android';

/** HarmonyOS basic mode permits typing but denies the network access required for speech.
 * iOS handles full access on its own separate permission page.
 */
export function voiceKeyboardEnabled(
  info: Pick<OnboardingPermissionInfo, 'keyboardEnabled' | 'keyboardFullAccess'>,
  harmony: boolean,
): boolean {
  return info.keyboardEnabled && (!harmony || info.keyboardFullAccess);
}

/** Device facts read from the permission page; if `loaded` is false, no judgment is made to prevent the default value from sending the user back to the permission page. */
export interface OnboardingPermissionInfo {
  loaded: boolean;
  microphone: 'granted' | 'denied' | 'not-determined';
  keyboardEnabled: boolean;
  keyboardSelected: boolean;
  keyboardFullAccess: boolean;
  /** Keyboard extension last occurrence with full access (in milliseconds); 0 indicates never occurring. */
  keyboardLastSeenAt: number;
}

/**
 * Permission page release criterion: The same form as Typeless. If met, it will automatically proceed. There are no "allowed" states or "continue" options.
 * In iOS, full access is directly obtained from the host app to the system; there is no fixed step to switch between pages in iOS. If the keyboard is incorrect during practice, the page will switch immediately.
 *
 */
export function onboardingGatePassed(
  step: number,
  info: OnboardingPermissionInfo,
  platform: OnboardingPlatform,
): boolean {
  switch (step) {
    case ONBOARDING_STEPS.microphone:
      return info.microphone === 'granted';
    case ONBOARDING_STEPS.addKeyboard:
      return info.keyboardEnabled;
    case ONBOARDING_STEPS.fullAccess:
      return platform === 'android' || info.keyboardFullAccess;
    case ONBOARDING_STEPS.switchKeyboard:
      return platform === 'ios' || (info.keyboardEnabled && info.keyboardSelected);
    default:
      return false;
  }
}

/**
 * After passing the permission page, the microphone or keyboard is missing again: first display the missing page, then add it back and return to the original position (Typeless also in the boot process)
 * (Those without the necessary permissions will be sent back to the permission page before completion). Complete access is not included; it is handled by the switch page and on-the-spot keyboard prompts.
 */
export function onboardingMissingGate(step: number, info: OnboardingPermissionInfo): number | null {
  if (!info.loaded) return null;
  if (step > ONBOARDING_STEPS.microphone && info.microphone !== 'granted')
    return ONBOARDING_STEPS.microphone;
  if (step > ONBOARDING_STEPS.addKeyboard && !info.keyboardEnabled)
    return ONBOARDING_STEPS.addKeyboard;
  return null;
}

export type PermissionGate = 'microphone' | 'addKeyboard' | 'fullAccess' | 'switchKeyboard';

/**
 * The page that is replaced when the home page lacks permissions, in the same order as Typeless:
 * Microphone → Add Keyboard → Full Access (iOS Only) → Default Keyboard (Android Only).
 */
export function missingPermissionGate(
  info: OnboardingPermissionInfo,
  platform: OnboardingPlatform,
): PermissionGate | null {
  if (!info.loaded) return null;
  if (info.microphone !== 'granted') return 'microphone';
  if (!info.keyboardEnabled) return 'addKeyboard';
  if (platform === 'ios' && !info.keyboardFullAccess) return 'fullAccess';
  if (platform === 'android' && !info.keyboardSelected) return 'switchKeyboard';
  return null;
}

/** The first step in actual guidance: The reserved bit with serial number 0 does not appear in the guidance. The progress is still at the device above it, and this is where the guidance begins. */
export const ONBOARDING_FIRST_STEP = ONBOARDING_STEPS.microphone;

/** Actual steps on the platform (progress bar and "Step n / N"); Android does not fully access the page, iOS does not switch to the keyboard page, and the consent page is not included in the guidance. */
export function onboardingVisibleSteps(platform: OnboardingPlatform): number[] {
  return Object.values(ONBOARDING_STEPS)
    .filter((step) => step !== ONBOARDING_STEPS.privacy)
    .filter((step) =>
      platform === 'ios'
        ? step !== ONBOARDING_STEPS.switchKeyboard
        : step !== ONBOARDING_STEPS.fullAccess,
    )
    .sort((left, right) => left - right);
}
