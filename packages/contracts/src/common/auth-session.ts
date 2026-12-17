import { z } from 'zod';
import { speechProviderSchema, type SpeechProvider } from '@deepflywheel/speech/client';

import { withContractFieldInvariant } from './field-semantics.js';
import { MAX_SPOKEN_LANGUAGES } from './languages.js';
import { PREFERRED_SPEECH_PROVIDER_SCHEMA } from './speech-policy.js';
import { OUTPUT_LANGUAGE_SCHEMA, SPOKEN_LANGUAGE_SCHEMA } from './languages.js';

export { speechProviderSchema as SPEECH_PROVIDER_SCHEMA };
export type { SpeechProvider };

/** Display language. The values are the same for both the desktop version and the website. */
export const DISPLAY_LOCALE_SCHEMA = z.enum(['zh-CN', 'zh-TW', 'en-US']);
export type DisplayLocale = z.infer<typeof DISPLAY_LOCALE_SCHEMA>;

export const DEFAULT_DISPLAY_LOCALE: DisplayLocale = 'en-US';

/** Regions where Traditional Chinese is standardized: Taiwan, Hong Kong, Macau (the localization rules). */
const TRADITIONAL_REGIONS = new Set(['tw', 'hk', 'mo']);
/** Normalized to the main language sub-tag in Chinese: Official language and several Chinese language groups that still use Chinese characters for writing. */
const CHINESE_PRIMARY_TAGS = new Set(['zh', 'yue', 'cmn', 'nan', 'hak']);

/**
 * Three-Language Baseline.
 *
 * Determined by BCP-47 **subtag**, no `startsWith` prefix matching required: The prefix matching crossed the boundary of the subtag.
 * `zha` (in Zhuang language) will be interpreted as Chinese by `startsWith('zh')`, and `zh-Hant-HK`, this kind of "text sub-tag in the middle"
 * The writing style does not match any of the traditional Chinese rules, so the simplified Chinese interface is used for the traditional Chinese users.
 *
 * Determination order is fixed: text sub-tag `Hant` or regions belonging to Hong Kong, Macao, or Taiwan → zh-TW; main language belonging to the Chinese language family → zh-CN; others → en-US.
 * Text takes precedence over regionality, `zh-Hans-HK` (simplified Chinese used in Hong Kong) Therefore, it is simplified instead of traditional Chinese.
 */
export function normalizeDisplayLocaleOrDefault(input: unknown): DisplayLocale {
  const parsed = DISPLAY_LOCALE_SCHEMA.safeParse(input);
  if (parsed.success) return parsed.data;
  if (typeof input !== 'string') return DEFAULT_DISPLAY_LOCALE;
  const subtags = input.toLowerCase().split(/[-_]/u).filter(Boolean);
  const primary = subtags[0];
  if (!primary) return DEFAULT_DISPLAY_LOCALE;
  if (CHINESE_PRIMARY_TAGS.has(primary)) {
    const script = subtags.find((subtag) => subtag.length === 4);
    if (script === 'hant') return 'zh-TW';
    if (script === 'hans') return 'zh-CN';
    return subtags.slice(1).some((subtag) => subtag.length === 2 && TRADITIONAL_REGIONS.has(subtag))
      ? 'zh-TW'
      : 'zh-CN';
  }
  return DEFAULT_DISPLAY_LOCALE;
}

/**
 * Account's identity view: Only contains immutable identity facts.
 * Write preferences belong to MY_PREFERENCES, business facts belong to the entitlement of `/v1/me`, and no mixing is allowed on the wire.
 */
export const AUTH_USER_SCHEMA = z.object({
  avatarVersion: z.string().min(1).nullable().optional(),
  id: z.guid(),
  email: z.string().email(),
  createdAt: z.string().datetime(),
});
export type AuthUser = z.infer<typeof AUTH_USER_SCHEMA>;

/**
 * Closure option for local historical retention period, five ends in the same group.
 *
 * The value is a descriptive string rather than a number of days: `0` and `-1` are two magical numbers that readers need to remember—"0 means not saved, -1 means permanently."
 * And once a sentinel misses a judgment, it will be counted as a day for arithmetic calculations—`now - (-1) * 86400000` calculates a future deadline.
 * So "permanent" became "all expired". String values cannot be operated with arithmetic: either parsed as an enumeration, or not recognized at all.
 * The server can also directly implement the CHECK constraint (`migrations.ts`) for the same set of values, sharing a common closed set between both sides.
 *
 * This set of values does not solve the issue of "unreadable": when the file is missing or damaged, any encoding will only result in `DEFAULT_HISTORY_RETENTION`.
 * "Downgrade 'permanent' to 30 days and truly delete history" blocked by guards on all ends.
 * If the account preference cannot be read, no history will be compressed. Reading without deleting is a safe degradation.
 */
/** Historical retention options are displayed from longest to shortest. */
export const HISTORY_RETENTION_OPTIONS = ['forever', '30d', '7d', '1d', 'none'] as const;
export type HistoryRetention = (typeof HISTORY_RETENTION_OPTIONS)[number];
export const HISTORY_RETENTION_SCHEMA = z.enum(HISTORY_RETENTION_OPTIONS);
export const DEFAULT_HISTORY_RETENTION: HistoryRetention = 'forever';

/**
 * Speaking language: The value range is the closed set of ASR directories. Values outside the directory are directly rejected instead of silently discarded.
 * An empty array indicates using the product's default settings; valid languages are parsed when creating recognition tasks.
 * Run without automatically saving the account, and does not rely on guided completion markers.
 */
export const SPOKEN_LANGUAGES_SCHEMA = withContractFieldInvariant(
  z
    .array(SPOKEN_LANGUAGE_SCHEMA)
    .max(MAX_SPOKEN_LANGUAGES)
    .transform((codes) => [...new Set(codes)]),
  'preferences.spoken-languages-deduplicated',
);

export const TRANSLATION_LANGUAGE_SCHEMA = withContractFieldInvariant(
  OUTPUT_LANGUAGE_SCHEMA.refine((value) => value !== 'auto'),
  'preferences.translation-target-explicit',
);
export const TRANSLATION_LANGUAGES_SCHEMA = withContractFieldInvariant(
  z
    .array(TRANSLATION_LANGUAGE_SCHEMA)
    .max(3)
    .transform((codes) => [...new Set(codes)]),
  'preferences.translation-targets-deduplicated',
);

export const PUNCTUATION_STYLE_SCHEMA = z.enum(['smart', 'omitFinalPeriod', 'full']);
export type PunctuationStyle = z.infer<typeof PUNCTUATION_STYLE_SCHEMA>;

/**
 * Account's writing preferences: The fact that they should be consistent across devices is fully addressed here.
 * The response of `PATCH /v1/me/preferences` is the complete representation of this object, in relation to `GET /v1/me`'s `preferences`.
 * Homomorphism - Sub-resources appear exactly as they are in the parent view.
 * "Not selected" is represented by null or an empty array. No bypass boolean is set, nor is there a third sentinel value.
 */
export const MY_PREFERENCES_SCHEMA = z.object({
  displayName: z.string().min(1).max(120).nullable(),
  /** Account explicit interface language; null indicates no explicit selection has been made, and the client will use the system default (the localization rules). */
  locale: DISPLAY_LOCALE_SCHEMA.nullable(),
  /** `auto` or opaque provider id; IDs that are not recognized by the client are displayed as Auto. */
  speechProvider: PREFERRED_SPEECH_PROVIDER_SCHEMA,
  punctuationStyle: PUNCTUATION_STYLE_SCHEMA.default('smart'),
  spokenLanguages: SPOKEN_LANGUAGES_SCHEMA,
  /** Output language for command mode results; 'auto' follows the speaking language. */
  outputLanguage: OUTPUT_LANGUAGE_SCHEMA,
  translationLanguages: TRANSLATION_LANGUAGES_SCHEMA.default([]),
  lastTranslationLanguage: TRANSLATION_LANGUAGE_SCHEMA.nullable().default(null),
  historyRetention: HISTORY_RETENTION_SCHEMA,
  /** Whether the request platform (`X-DF-Client` kind) has completed the initialization: one instance per platform, and the same platform across devices only once. */
  onboardingCompleted: z.boolean(),
});
export type MyPreferences = z.infer<typeof MY_PREFERENCES_SCHEMA>;

/** New account preferences; the only default value source, used for server-side setup and client offline states. */
export const DEFAULT_MY_PREFERENCES: MyPreferences = {
  displayName: null,
  locale: null,
  speechProvider: 'auto',
  punctuationStyle: 'smart',
  spokenLanguages: [], // Saving as empty means using the default product; an effective list is not written back to preferences.
  outputLanguage: 'auto',
  translationLanguages: [],
  lastTranslationLanguage: null,
  historyRetention: DEFAULT_HISTORY_RETENTION,
  onboardingCompleted: false,
};

export const AUTH_SESSION_SCHEMA = z.object({
  /** The session has only one token: renewal only postpones the expiresAt date, without issuing a new one. */
  accessToken: z.string().min(32),
  /** Snapshot at issuance; automatic delay for each authentication on the server side, and the client should not reject requests or log out based on this. */
  expiresAt: z.string().datetime(),
});
export type AuthSession = z.infer<typeof AUTH_SESSION_SCHEMA>;
