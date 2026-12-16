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
/* DELETE /v1/me — Account deletion after identity verification                        */
/* -------------------------------------------------------------------------- */

export const DELETE_ME_ENDPOINT = {
  key: 'me.delete',
  method: 'DELETE',
  path: '/v1/me',
  auth: 'billing-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '验证当前账户身份并确认后，永久删除当前账户及其服务端数据。',
} as const satisfies EndpointMeta;

const secret = z.string().regex(/^[a-zA-Z0-9_-]{43}$/u);
const provider = z.enum(['google', 'apple']);
const method = z.enum(['google', 'apple', 'email_otp']);
export type DeletionMethod = z.infer<typeof method>;
export const DELETION_AUTH_ENDPOINT = {
  ...DELETE_ME_ENDPOINT,
  key: 'me.deletionAuth',
  method: 'POST',
  path: '/v1/me/deletion-auth',
  idempotent: false,
  summary: '获取注销验证方式、发起第三方验证或兑换一次性删除凭证。',
} as const satisfies EndpointMeta;
export const DELETION_OPTIONS_SCHEMA = z.object({ action: z.literal('options') }).strict();
export const DELETION_START_SCHEMA = z
  .object({
    action: z.literal('start'),
    provider,
    locale: DISPLAY_LOCALE_SCHEMA,
    flowId: secret,
    codeChallenge: secret,
  })
  .strict();
export const DELETION_EXCHANGE_SCHEMA = z
  .object({ action: z.literal('exchange'), ticket: secret, verifier: secret })
  .strict();
export const DELETION_EMAIL_SCHEMA = z
  .object({
    action: z.literal('email'),
    challengeToken: z.string().min(1),
    emailOtpCode: z.string().regex(/^\d{6}$/u),
  })
  .strict();
export const DELETION_METHODS_SCHEMA = z.object({
  kind: z.literal('options'),
  current: method.nullable(),
  methods: z.array(method),
});
export const DELETION_REDIRECT_SCHEMA = z.object({
  kind: z.literal('start'),
  authorizationUrl: z.string().url(),
});
export const DELETION_VERIFIED_SCHEMA = z.object({ kind: z.literal('verified'), proof: secret });
export const DELETION_MISMATCH_SCHEMA = z.object({ kind: z.literal('mismatch') });
export const DELETION_PROOF_SCHEMA = z.object({ proof: secret }).strict();
export const DELETION_LEGACY_SCHEMA = z
  .object({
    challengeToken: z.string().min(1),
    emailOtpCode: z.string().regex(/^\d{6}$/, 'expected a 6-digit code'),
  })
  .strict();
export const DELETE_BODY_SCHEMA = z.union([DELETION_LEGACY_SCHEMA, DELETION_PROOF_SCHEMA]);
export const DELETION_AUTH_BODY_SCHEMA = z.discriminatedUnion('action', [
  DELETION_OPTIONS_SCHEMA,
  DELETION_START_SCHEMA,
  DELETION_EXCHANGE_SCHEMA,
  DELETION_EMAIL_SCHEMA,
]);
export const DELETION_RESULT_SCHEMA = z.discriminatedUnion('kind', [
  DELETION_METHODS_SCHEMA,
  DELETION_REDIRECT_SCHEMA,
  DELETION_VERIFIED_SCHEMA,
  DELETION_MISMATCH_SCHEMA,
]);
export const DELETION_AUTH_REQUEST_SCHEMA = z.object({ body: DELETION_AUTH_BODY_SCHEMA }).strict();
export const deletionAuthContract = defineEndpointContract({
  meta: DELETION_AUTH_ENDPOINT,
  request: DELETION_AUTH_REQUEST_SCHEMA,
  response: DELETION_RESULT_SCHEMA,
});
export type DeletionAuthBody = InferEndpointBody<typeof deletionAuthContract>;
export type DeletionAuthResponse = InferEndpointResponse<typeof deletionAuthContract>;
/** Native clients must never forward an arbitrary scheme to the system browser. */
export function deletionAuthorizationUrl(provider: 'google' | 'apple', url: string) {
  const base =
    provider === 'apple'
      ? 'https://appleid.apple.com/auth/authorize?'
      : 'https://accounts.google.com/o/oauth2/v2/auth?';
  if (!url.startsWith(base)) throw new Error('Invalid verification destination');
  return url;
}
export function deletionChoices(
  options: Extract<DeletionAuthResponse, { kind: 'options' }>,
  alternate: boolean,
) {
  const { current, methods } = options;
  const preferred =
    current && methods.includes(current) ? current : methods.length === 1 ? methods[0] : null;
  return {
    visible: preferred
      ? alternate
        ? methods.filter((m) => m !== preferred)
        : [preferred]
      : methods,
    canSwitch: !!preferred && methods.length > 1,
  };
}
export function deletionCopy(locale: string) {
  const t = (en: string, cn: string, tw: string) =>
    locale === 'zh-CN' || locale === 'zh-hans'
      ? cn
      : locale === 'zh-TW' || locale === 'zh-hant'
        ? tw
        : en;
  return {
    title: t('Verify your identity', '验证身份', '驗證身分'),
    intro: t(
      'Verify your identity before deleting your account.',
      '删除账户前，请先验证你的身份。',
      '刪除帳戶前，請先驗證你的身分。',
    ),
    email: t(
      'We’ll send a six-digit code to this email.',
      '我们将向上方邮箱发送六位验证码。',
      '我們將向上方信箱傳送六位驗證碼。',
    ),
    label: (m: DeletionMethod) => {
      const name = m === 'apple' ? 'Apple' : 'Google';
      return m === 'email_otp'
        ? t('Send code', '发送验证码', '傳送驗證碼')
        : t('Verify with ' + name, '使用 ' + name + ' 验证', '使用 ' + name + ' 驗證');
    },
    other: t('Use another method', '使用其他方式验证', '使用其他方式驗證'),
    back: t('Back', '返回', '返回'),
    verify: t('Verify', '验证', '驗證'),
    waiting: t(
      'Finish verification in your browser.',
      '请在浏览器中完成验证。',
      '請在瀏覽器中完成驗證。',
    ),
    failed: t('Verification failed. Try again.', '验证失败，请重试。', '驗證失敗，請重試。'),
    mismatch: t(
      'Account mismatch. Use a linked account.',
      '账户不匹配，请使用已绑定的账户。',
      '帳戶不符，請使用已綁定的帳戶。',
    ),
    expired: t(
      'Verification expired. Verify again.',
      '验证已过期，请重新验证。',
      '驗證已過期，請重新驗證。',
    ),
    confirmed: t('Identity verified', '身份已验证', '身分已驗證'),
    confirm: t('Permanently delete account?', '永久删除账户？', '永久刪除帳戶？'),
    remove: t('Permanently delete account', '永久删除账户', '永久刪除帳戶'),
  };
}
export const DELETE_ME_REQUEST_SCHEMA = z.object({ body: DELETE_BODY_SCHEMA }).strict();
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
