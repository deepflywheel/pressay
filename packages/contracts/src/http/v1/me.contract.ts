import { z } from 'zod';
import { SPEECH_FILE_CAPABILITIES_SCHEMA } from './speech-files.contract.js';
import { FEEDBACK_CAPABILITIES_SCHEMA } from './feedback.contract.js';

import {
  AUTH_USER_SCHEMA,
  DISPLAY_LOCALE_SCHEMA,
  HISTORY_RETENTION_SCHEMA,
  PUNCTUATION_STYLE_SCHEMA,
  MY_PREFERENCES_SCHEMA,
  SPOKEN_LANGUAGES_SCHEMA,
  TRANSLATION_LANGUAGES_SCHEMA,
  TRANSLATION_LANGUAGE_SCHEMA,
} from '../../common/auth-session.js';
import { OUTPUT_LANGUAGE_SCHEMA } from '../../common/languages.js';
import { PREFERRED_SPEECH_PROVIDER_SCHEMA } from '../../common/speech-policy.js';
import { COMMERCE_ENTITLEMENT_SCHEMA } from '../../common/commerce.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

/** Usage quota. The free version is calculated per week, while the pro version has no limit on usage. */
export const USAGE_QUOTA_SCHEMA = z.object({
  wordsUsedThisPeriod: z.number().int().nonnegative(),
  /** null indicates unlimited quantity. */
  wordsLimitPerPeriod: z.number().int().positive().nullable(),
  periodEndsAt: z.string().datetime(),
  /** The hint threshold is determined solely by the server based on the current effective quota policy, and the client should not recalculate it. */
  noticeLevel: z.enum(['none', 'low', 'exhausted']),
});
export type UsageQuota = z.infer<typeof USAGE_QUOTA_SCHEMA>;

/** Unified typing baseline for account statistics; shared by server-side estimation, client-side display, and website speed comparison. */
export const TYPING_WORDS_PER_MINUTE = 45;
/** Oral speed for comparing website loading times; time savings calculated based on the same pair of speeds, with a fixed and interpretable formula. */
export const SPEAKING_WORDS_PER_MINUTE = 220;

/**
 * Seconds saved for each word written: The time taken to type according to the baseline speed minus the time taken to speak at a normal speed.
 * Save time by focusing on the number of words, not the actual spoken duration. The command result does not include the spoken duration; it is also the words written by Pressay for the user.
 */
export function secondsSavedForWords(totalWords: number): number {
  return Math.max(
    0,
    Math.round(totalWords * 60 * (1 / TYPING_WORDS_PER_MINUTE - 1 / SPEAKING_WORDS_PER_MINUTE)),
  );
}

/** Cumulative statistics of accounts, used in the insights section of the Hub homepage; the number of words across oral narration and instructions, with speed and duration only counted for oral narration. */
export const USAGE_STATS_SCHEMA = z.object({
  /** Cumulative oral narration count. */
  totalRuns: z.number().int().nonnegative(),
  /** Cumulative Words: The total amount of text Pressay finally wrote for the user—including the oral final draft, translation results, and full text of the instructions, all measured in the same unit. */
  totalWords: z.number().int().nonnegative(),
  /** Estimated seconds saved in cumulative word count based on `secondsSavedForWords`. */
  secondsSaved: z.number().int().nonnegative(),
  /** Average Oral Speed: The original transcription of the spoken content divided by the actual speaking duration. */
  averageWordsPerMinute: z.number().nonnegative(),
  /** Cumulative oral milliseconds; optional to be compatible with old responses, absence indicates unknown instead of zero. */
  totalDurationMs: z.number().int().nonnegative().optional(),
});
export type UsageStats = z.infer<typeof USAGE_STATS_SCHEMA>;

export const GET_AVATAR_ENDPOINT = {
  key: 'me.avatar.get',
  method: 'GET',
  path: '/v1/me/avatar',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: 'Read the current account avatar.',
} as const satisfies EndpointMeta;
export const GET_WEBSITE_AVATAR_ENDPOINT = {
  ...GET_AVATAR_ENDPOINT,
  key: 'auth.websiteSessions.avatar',
  path: '/v1/auth/website-sessions/current/avatar',
  auth: 'website-session',
} as const satisfies EndpointMeta;

export const AVATAR_BYTES_SCHEMA = z.instanceof(Uint8Array);
export const getAvatarContract = defineEndpointContract({
  meta: GET_AVATAR_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: AVATAR_BYTES_SCHEMA,
});
export const getWebsiteAvatarContract = defineEndpointContract({
  meta: GET_WEBSITE_AVATAR_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: AVATAR_BYTES_SCHEMA,
});

// Only pass image data to rendering surfaces. Session credentials stay in the API client.
export function avatarDataUri(bytes: Uint8Array): string {
  const mime = bytes[0] === 255 ? 'image/jpeg' : bytes[0] === 137 ? 'image/png' : 'image/webp';
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return 'data:' + mime + ';base64,' + globalThis.btoa(binary);
}

export const GET_ME_ENDPOINT = {
  key: 'me.get',
  method: 'GET',
  path: '/v1/me',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回当前账户的身份、偏好、用量额度、累计统计与商业权益。',
} as const satisfies EndpointMeta;

/** Read-only aggregate view. Structural mirror resource model: Identity, preferences, and three derived facts are not mixed together. */
export const GET_ME_RESPONSE_SCHEMA = z.object({
  user: AUTH_USER_SCHEMA,
  preferences: MY_PREFERENCES_SCHEMA,
  encryptionPublicKey: z.string().optional(),
  quota: USAGE_QUOTA_SCHEMA,
  stats: USAGE_STATS_SCHEMA,
  entitlement: COMMERCE_ENTITLEMENT_SCHEMA,
  speechFileCapabilities: SPEECH_FILE_CAPABILITIES_SCHEMA.optional(),
  feedbackCapabilities: FEEDBACK_CAPABILITIES_SCHEMA.optional(),
});

export const getMeContract = defineEndpointContract({
  meta: GET_ME_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: GET_ME_RESPONSE_SCHEMA,
});

export type GetMeResponse = InferEndpointResponse<typeof getMeContract>;

export const UPDATE_MY_PREFERENCES_ENDPOINT = {
  key: 'me.preferences.update',
  method: 'PATCH',
  path: '/v1/me/preferences',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '更新当前账户的可写偏好，返回更新后的偏好表示。',
} as const satisfies EndpointMeta;

export const UPDATE_MY_PREFERENCES_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        displayName: z.string().min(1).max(120).nullable().optional(),
        /** null indicates returning to the follow-up system. */
        locale: DISPLAY_LOCALE_SCHEMA.nullable().optional(),
        /** `auto` or the provider id is enabled; the server rejects unknown or disabled values. */
        speechProvider: PREFERRED_SPEECH_PROVIDER_SCHEMA.optional(),
        punctuationStyle: PUNCTUATION_STYLE_SCHEMA.optional(),
        spokenLanguages: SPOKEN_LANGUAGES_SCHEMA.optional(),
        outputLanguage: OUTPUT_LANGUAGE_SCHEMA.optional(),
        translationLanguages: TRANSLATION_LANGUAGES_SCHEMA.optional(),
        lastTranslationLanguage: TRANSLATION_LANGUAGE_SCHEMA.nullable().optional(),
        historyRetention: HISTORY_RETENTION_SCHEMA.optional(),
        onboardingCompleted: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

/** Response represents a complete representation of preferred resources, identical to the `preferences` field in GET /v1/me. */
export const UPDATE_MY_PREFERENCES_RESPONSE_SCHEMA = MY_PREFERENCES_SCHEMA;

export const updateMyPreferencesContract = defineEndpointContract({
  meta: UPDATE_MY_PREFERENCES_ENDPOINT,
  request: UPDATE_MY_PREFERENCES_REQUEST_SCHEMA,
  response: UPDATE_MY_PREFERENCES_RESPONSE_SCHEMA,
});

export type UpdateMyPreferencesBody = InferEndpointBody<typeof updateMyPreferencesContract>;
export type UpdateMyPreferencesResponse = InferEndpointResponse<typeof updateMyPreferencesContract>;

/* -------------------------------------------------------------------------- */
/* DELETE /v1/me — Permanent deletion of the account after verification with the account email verification code                        */
/* -------------------------------------------------------------------------- */

export const DELETE_ME_ENDPOINT = {
  key: 'me.delete',
  method: 'DELETE',
  path: '/v1/me',
  auth: 'billing-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '以账户邮箱收到的登录验证码确认后，永久删除当前账户及其服务端数据。',
} as const satisfies EndpointMeta;

export const DELETE_ME_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        /** Use the token obtained by calling POST /v1/auth/email-otp/challenges with the account email address. */
        challengeToken: z.string().min(1),
        emailOtpCode: z.string().regex(/^\d{6}$/, 'expected a 6-digit code'),
      })
      .strict(),
  })
  .strict();

export const deleteMeContract = defineEndpointContract({
  meta: DELETE_ME_ENDPOINT,
  request: DELETE_ME_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});

export type DeleteMeBody = InferEndpointBody<typeof deleteMeContract>;

export const GET_ADMIN_ME_ENDPOINT = {
  ...GET_ME_ENDPOINT,
  key: 'admin.me.get',
  path: '/v1/admin/me',
  auth: 'admin-session',
} as const satisfies EndpointMeta;

export const getAdminMeContract = defineEndpointContract({
  meta: GET_ADMIN_ME_ENDPOINT,
  request: getMeContract.request,
  response: getMeContract.response,
});

export const UPDATE_ADMIN_PREFERENCES_ENDPOINT = {
  ...UPDATE_MY_PREFERENCES_ENDPOINT,
  key: 'admin.preferences.update',
  path: '/v1/admin/me/preferences',
  auth: 'admin-session',
} as const satisfies EndpointMeta;

export const updateAdminPreferencesContract = defineEndpointContract({
  meta: UPDATE_ADMIN_PREFERENCES_ENDPOINT,
  request: updateMyPreferencesContract.request,
  response: updateMyPreferencesContract.response,
});
