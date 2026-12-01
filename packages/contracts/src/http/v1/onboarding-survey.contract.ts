import { z } from 'zod';
import { maxUtf16Length } from '../../common/utf16-length.js';

import { DISPLAY_LOCALE_SCHEMA } from '../../common/auth-session.js';
import { CLIENT_PLATFORM_SCHEMA } from '../../common/commerce.js';
import {
  defineEndpointContract,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
} from '../../common/endpoint.js';

/* -------------------------------------------------------------------------- */
/* PATCH /v1/onboarding/survey — Guide questionnaire entry per item */
/* -------------------------------------------------------------------------- */

export const ANSWER_ONBOARDING_SURVEY_ENDPOINT = {
  key: 'onboarding.survey.answer',
  method: 'PATCH',
  path: '/v1/onboarding/survey',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '写入当前账户引导问卷里的一题答案，其余题保持原值。',
} as const satisfies EndpointMeta;

/** Knowledge Acquisition Channels: A combination of both Chinese and international display options; which interface language is used depends on the desktop guidance. */
export const ONBOARDING_SURVEY_SOURCE_SCHEMA = z.enum([
  'ai_tools',
  'newsletter_blog_podcast',
  'friend_colleague',
  'search_engine',
  'x',
  'youtube',
  'threads',
  'linkedin',
  'instagram',
  'tiktok',
  'facebook',
  'xiaohongshu',
  'wechat',
  'douyin',
  'bilibili',
  'zhihu',
  'other',
]);
export type OnboardingSurveySource = z.infer<typeof ONBOARDING_SURVEY_SOURCE_SCHEMA>;

export const ONBOARDING_SURVEY_ROLE_SCHEMA = z.enum([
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
]);
export type OnboardingSurveyRole = z.infer<typeof ONBOARDING_SURVEY_ROLE_SCHEMA>;

export const ONBOARDING_SURVEY_INDUSTRY_SCHEMA = z.enum([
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
]);
export type OnboardingSurveyIndustry = z.infer<typeof ONBOARDING_SURVEY_INDUSTRY_SCHEMA>;

/**
 * Each question is placed in an envelope, identified by `question`: one question per page, and submission is required when the page indicates "Continue". The term "wire" refers to one question per submission.
 * "At least one question answered" means it is the shape itself, no additional request body validation is required.
 */
const ANSWER_CONTEXT = {
  /**
   * Self-filled description when selecting "Others" (up to 28 characters). Only appears with `other`:
   * The member of the discriminated union must be a pure object. This cross-field rule is executed by the server-side in the routing, and the contract invariant is not modified.
   * `onboarding-survey.other-text-only-with-other` Stay vigilant.
   */
  otherText: z.string().trim().min(1).check(maxUtf16Length(28)).optional(),
  platform: CLIENT_PLATFORM_SCHEMA,
  /** Interface language during answering: The channel of information determines which set of options to display. During analysis, it helps to restore what the user could have chosen at that time. */
  locale: DISPLAY_LOCALE_SCHEMA,
} as const;

export const ONBOARDING_SURVEY_SOURCE_ANSWER_SCHEMA = z
  .object({
    question: z.literal('source'),
    answer: ONBOARDING_SURVEY_SOURCE_SCHEMA,
    ...ANSWER_CONTEXT,
  })
  .strict();

export const ONBOARDING_SURVEY_ROLE_ANSWER_SCHEMA = z
  .object({
    question: z.literal('role'),
    answer: ONBOARDING_SURVEY_ROLE_SCHEMA,
    ...ANSWER_CONTEXT,
  })
  .strict();

export const ONBOARDING_SURVEY_INDUSTRY_ANSWER_SCHEMA = z
  .object({
    question: z.literal('industry'),
    answer: ONBOARDING_SURVEY_INDUSTRY_SCHEMA,
    ...ANSWER_CONTEXT,
  })
  .strict();

export const ANSWER_ONBOARDING_SURVEY_REQUEST_SCHEMA = z
  .object({
    body: z.discriminatedUnion('question', [
      ONBOARDING_SURVEY_SOURCE_ANSWER_SCHEMA,
      ONBOARDING_SURVEY_ROLE_ANSWER_SCHEMA,
      ONBOARDING_SURVEY_INDUSTRY_ANSWER_SCHEMA,
    ]),
  })
  .strict();

export const answerOnboardingSurveyContract = defineEndpointContract({
  meta: ANSWER_ONBOARDING_SURVEY_ENDPOINT,
  request: ANSWER_ONBOARDING_SURVEY_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});
export type OnboardingSurveyAnswer = InferEndpointBody<typeof answerOnboardingSurveyContract>;
export type OnboardingSurveyQuestion = OnboardingSurveyAnswer['question'];
