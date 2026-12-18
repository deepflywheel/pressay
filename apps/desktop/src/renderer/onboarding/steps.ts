/** The sequence is controlled by the shared progress module, and the interface specifies the presentation of each step here. */
import type { OnboardingSurveyQuestion } from '@pressay/contracts';
import type { DesktopInputMode } from '../../shared/ipc-contract.js';
import { ONBOARDING_STEP_KEYS, type OnboardingStepKey } from '../../shared/onboarding-flow.js';
import { PRACTICE_EXAMPLES, type PracticeExampleId } from './practice-examples.js';
import type { MessageKey } from '../../shared/i18n.js';
import type { StageKey } from '../shared/onboarding-shell.js';
export { STAGES } from '../shared/onboarding-shell.js';
export type StepKind =
  | 'provider'
  | 'permissions'
  | 'microphone'
  | 'languages'
  | 'shortcut'
  | 'dictation-intro'
  | 'translation-intro'
  | 'translation-settings'
  | 'command-intro'
  | 'practice'
  | 'practice-edit'
  | 'survey';
export interface OnboardingStep {
  readonly key: string;
  readonly stage: StageKey;
  readonly kind: StepKind;
  readonly title: MessageKey;
  readonly description?: MessageKey;
  readonly exercise?: PracticeExampleId;
  readonly mode?: DesktopInputMode;
  readonly survey?: OnboardingSurveyQuestion;
}
function stepFor(key: OnboardingStepKey): OnboardingStep {
  const stage = ['provider', 'permissions', 'microphone', 'languages'].includes(key)
    ? 'setUp'
    : 'tryIt';
  const base = { key, stage } as const;
  if (key === 'provider') return { ...base, kind: key, title: 'onboarding.provider_title' };
  if (key === 'permissions') return { ...base, kind: key, title: 'onboarding.permissions_title' };
  if (key === 'microphone')
    return {
      ...base,
      kind: key,
      title: 'onboarding.microphone_title',
      description: 'onboarding.microphone_step_body',
    };
  if (key === 'languages')
    return {
      ...base,
      kind: key,
      title: 'onboarding.languages_title',
      description: 'onboarding.languages_body',
    };
  if (key === 'translation-settings')
    return {
      ...base,
      kind: key,
      title: 'onboarding.translation_settings_title',
      description: 'onboarding.translation_settings_body',
    };
  if (key === 'shortcut' || key.endsWith('-shortcut')) {
    const mode =
      key === 'shortcut' ? 'dictation' : key === 'translation-shortcut' ? 'translation' : 'command';
    return {
      ...base,
      kind: 'shortcut',
      mode,
      title: `onboarding.${mode}_shortcut_title`,
      description: 'onboarding.shortcut_test_body',
    };
  }
  if (key.endsWith('-intro')) {
    const mode =
      key === 'dictation-intro'
        ? 'dictation'
        : key === 'translation-intro'
          ? 'translation'
          : 'command';
    return {
      ...base,
      kind: key as 'dictation-intro' | 'translation-intro' | 'command-intro',
      mode,
      title: `onboarding.${mode}_intro_title`,
      description: `modes.${mode}_description`,
    };
  }
  const example = PRACTICE_EXAMPLES.find((item) => `practice-${item.id}` === key);
  if (example)
    return {
      ...base,
      kind: example.id === 'rewrite' ? 'practice-edit' : 'practice',
      mode: example.mode,
      title: `modes.${example.mode}`,
      description:
        example.mode === 'dictation'
          ? (`onboarding.${example.id}_body` as MessageKey)
          : example.id === 'create'
            ? 'onboarding.create_body'
            : `onboarding.${example.mode}_body`,
      exercise: example.id,
    };
  const survey = key.slice('survey-'.length) as OnboardingSurveyQuestion;
  return { ...base, kind: 'survey', title: `onboarding.survey_${survey}_title`, survey };
}
export const ONBOARDING_STEPS: readonly OnboardingStep[] = ONBOARDING_STEP_KEYS.map(stepFor);
