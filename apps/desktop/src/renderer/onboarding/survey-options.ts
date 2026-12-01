import type {
  DisplayLocale,
  OnboardingSurveyIndustry,
  OnboardingSurveyQuestion,
  OnboardingSurveyRole,
  OnboardingSurveySource,
} from '@pressay/contracts';

import type { MessageKey } from '../../shared/i18n.js';
import type { OnboardingSurveyReply } from '../../shared/ipc-contract.js';

/**
 * Options for the survey guide.
 *
 * Full set of value assignments according to the contract, here only determining "which interface languages are displayed"
 * The display order; the copy and icons each have their own tables, aligned by option ID.
 */

export type SurveyChoice<Q extends OnboardingSurveyQuestion> = Extract<
  OnboardingSurveyReply,
  { question: Q }
>['answer'];
export type AnySurveyChoice = OnboardingSurveyReply['answer'];
export type SurveyOrders = { readonly [Q in OnboardingSurveyQuestion]: readonly SurveyChoice<Q>[] };

/** Common parts of both channels: general channels plus X and YouTube. */
const SHARED_SOURCES = [
  'ai_tools',
  'newsletter_blog_podcast',
  'friend_colleague',
  'search_engine',
  'x',
  'youtube',
] as const;
const MAINLAND_SOURCES = ['xiaohongshu', 'wechat', 'douyin', 'bilibili', 'zhihu'] as const;
const INTERNATIONAL_SOURCES = ['threads', 'linkedin', 'instagram', 'tiktok', 'facebook'] as const;

const ROLES = [
  'operations',
  'marketing',
  'customer_support',
  'consultant',
  'product_design',
  'educator',
  'writer',
  'sales',
  'engineering_data',
  'student',
  'legal',
  'leadership',
  'finance',
  'healthcare',
  'creator',
  'people_hr',
  'other',
] as const satisfies readonly OnboardingSurveyRole[];

const INDUSTRIES = [
  'consulting',
  'legal',
  'healthcare',
  'insurance',
  'hospitality',
  'entertainment',
  'media',
  'government',
  'biotechnology',
  'retail',
  'financial_services',
  'accounting',
  'real_estate',
  'marketing',
  'technology',
  'nonprofit',
  'education',
  'other',
] as const satisfies readonly OnboardingSurveyIndustry[];

/** The full set of options for each question, with "Other" at the end; this is also the display order in the unarranged format. */
export const SURVEY_ORDER: SurveyOrders = {
  source: [
    ...SHARED_SOURCES,
    ...MAINLAND_SOURCES,
    ...INTERNATIONAL_SOURCES,
    'other',
  ] satisfies OnboardingSurveySource[],
  role: ROLES,
  industry: INDUSTRIES,
};

/** Two columns for channels, three columns for roles and industries; all three pages are filled with six rows. */
export const SURVEY_COLUMNS: Record<OnboardingSurveyQuestion, 2 | 3> = {
  source: 2,
  role: 3,
  industry: 3,
};

/**
 * Randomize the order so that options that come earlier do not have an advantage, with "Other" fixed at the end (Fisher–Yates).
 * `random` Can be injected, and the test determines the order accordingly.
 */
export function shuffleSurveyChoices<T extends string>(
  choices: readonly T[],
  random: () => number = Math.random,
): T[] {
  const rest = choices.filter((choice) => choice !== 'other');
  for (let index = rest.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [rest[index], rest[swap]] = [rest[swap] as T, rest[index] as T];
  }
  return choices.includes('other' as T) ? [...rest, 'other' as T] : rest;
}

/**
 * Test case sequence for one display order: The full set of each question is shuffled once, and held by the guide container.
 * Return to review; even if the interface language changes, it will still be filtered from the same sequence, without rerunning.
 */
export function shuffledSurveyOrders(random: () => number = Math.random): SurveyOrders {
  return {
    source: shuffleSurveyChoices(SURVEY_ORDER.source, random),
    role: shuffleSurveyChoices(SURVEY_ORDER.role, random),
    industry: shuffleSurveyChoices(SURVEY_ORDER.industry, random),
  };
}

/**
 * Key for option descriptions. Each of the three options must have its own entry in the description catalog.
 * The following type assertion will fail at compile time if any key is absent. Therefore, the narrowing when taking a key is safe.
 */
type SurveyLabelKey = {
  [Q in OnboardingSurveyQuestion]: `onboarding.survey_${Q}_${SurveyChoice<Q>}`;
}[OnboardingSurveyQuestion];
const EVERY_SURVEY_LABEL_HAS_COPY: SurveyLabelKey extends MessageKey ? true : never = true;
void EVERY_SURVEY_LABEL_HAS_COPY;

export function surveyLabelKey<Q extends OnboardingSurveyQuestion>(
  question: Q,
  choice: SurveyChoice<Q>,
): MessageKey {
  return `onboarding.survey_${question}_${choice}` as SurveyLabelKey;
}

/** Options displayed in the current interface language: Simplified Chinese for mainland platforms, English and Traditional Chinese for international platforms. */
export function surveyChoices<Q extends OnboardingSurveyQuestion>(
  question: Q,
  locale: DisplayLocale,
  orders: SurveyOrders = SURVEY_ORDER,
): readonly SurveyChoice<Q>[] {
  const order = orders[question] as readonly SurveyChoice<Q>[];
  if (question !== 'source') return order;
  const hidden: readonly string[] = locale === 'zh-CN' ? INTERNATIONAL_SOURCES : MAINLAND_SOURCES;
  return order.filter((choice) => !hidden.includes(choice));
}
