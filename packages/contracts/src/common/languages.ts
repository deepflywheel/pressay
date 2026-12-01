/**
 * Language Catalog.
 *
 * It is necessary to distinguish two things that are easily confused:
 *
 * - **Speech Language**: What language you speak determines the recognition range of ASR.
 *   Limited to speech recognition vendors, only two intersections that have been accepted by Global vendors are currently made public.
 * - **Output Language**: The language used in the input field is determined by the rewriting model, providing a wider coverage.
 *   It must be maintained independently of ASR vendor capabilities.
 *
 * It is incorrect to refer to "output language" as a prompt for ASR: when using Chinese and obtaining English results,
 * Notifying the recognizer with `en` will only cause it to interpret Chinese as English.
 *
 * Separate directories for 109 code/region variants of software development. Users can speak a language supported by ASR.
 * For languages not in the ASR catalog; the output language must not be reversed to serve as a recognition prompt.
 */

import { z } from 'zod';

import { withContractFieldInvariant } from './field-semantics.js';

import {
  LANGUAGE_NAMES,
  OUTPUT_LANGUAGE_CODES,
  type LanguageNameLocale,
} from './language-catalog.generated.js';

export {
  LANGUAGE_NAMES,
  OUTPUT_LANGUAGE_CODES,
  type LanguageNameLocale,
} from './language-catalog.generated.js';

export interface LanguageOption {
  /** ISO 639-1 primary language sub-tag, directly used as a language hint for ASR. */
  readonly code: string;
  /** In the native language, this should be displayed first on the interface. */
  readonly native: string;
  /** English names, used for searching and sorting. */
  readonly english: string;
}

/**
 * Global has currently jointly supported and accepted 18 languages by two speech recognition providers.
 * When changing the provider, this list must be updated accordingly, and it should be validated through a language catalog, provider mapping, and behavior verification.
 *
 * Here is the **code**: All display names are taken from `LANGUAGE_NAMES`.
 * Previously, this table came with a set of handwritten `native`/`english`, coexisting with the generated directory.
 * And `BY_CODE` overwrites the previous one—so `Français` and `français` appear on the same screen at the same time.
 * A language name can only have one source.
 */
export const TRANSCRIPTION_LANGUAGE_CODES: readonly string[] = [
  'zh',
  'en',
  'ja',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ar',
  'hi',
  'vi',
  'tr',
  'nl',
  'sv',
  'da',
  'no',
  'fi',
  'he',
];

function toOption(code: string): LanguageOption {
  const names = LANGUAGE_NAMES[code as keyof typeof LANGUAGE_NAMES];
  return { code, native: names.native, english: names['en-US'] };
}

export const TRANSCRIPTION_LANGUAGES: readonly LanguageOption[] =
  TRANSCRIPTION_LANGUAGE_CODES.map(toOption);

/**
 * Available translation output languages (109 codes and regional variants).
 *
 * The code set is based on the verified translation target for Typeless 2.10.0; the names are generated independently by Unicode ICU.
 * Neither copy third-party copy, nor rely on the missing `Intl.DisplayNames` in Hermes.
 */
export const OUTPUT_LANGUAGES: readonly LanguageOption[] = OUTPUT_LANGUAGE_CODES.map(toOption);

/** The product allows users to maintain up to three commonly used speech languages at a time during interactions. */
export const MAX_SPOKEN_LANGUAGES = 3;

/** Product default language; Onboarding and runtime recommend using the same source. */
export const DEFAULT_SPOKEN_LANGUAGES = ['zh', 'en'] as const;

/** Empty list uses the product default; explicitly choose to keep as is, return a snapshot without rewriting account values. */
export function resolveSpokenLanguages(saved: readonly string[]): string[] {
  return [...(saved.length === 0 ? DEFAULT_SPOKEN_LANGUAGES : saved)];
}

const TRANSCRIPTION_LANGUAGE_CODE_SET = new Set(TRANSCRIPTION_LANGUAGE_CODES);

/**
 * Convert foreign namespaces (system locale, historical input) into the primary language code in the ASR directory: remove regions, remove duplicates, truncate.
 * Values outside the table are discarded. **This is local normalization, not wire verification** — `SPOKEN_LANGUAGES_SCHEMA` on the wire
 * Directly reject values outside the directory using closed enumeration: If a user selects a language outside the directory, an error should be reported during writing.
 * Instead of saving with a "success" status, the language didn't take effect at all.
 */
export function normalizeSpokenLanguages(values: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const value of values) {
    const code = value.trim().toLowerCase().split('-')[0] ?? '';
    if (!TRANSCRIPTION_LANGUAGE_CODE_SET.has(code) || normalized.includes(code)) continue;
    normalized.push(code);
    if (normalized.length === MAX_SPOKEN_LANGUAGES) break;
  }
  return normalized;
}

/**
 * The only recommended completion for onboarding: Users are always in the front, and the system recommends filling in the remaining positions.
 * Use the settings saved at the completion page, and do not fill in empty arrays again.
 */
export function resolveOnboardingSpokenLanguages(values: readonly string[]): string[] {
  const selected = normalizeSpokenLanguages(values);
  const recommendations =
    selected.length === 0
      ? DEFAULT_SPOKEN_LANGUAGES
      : selected.length === 1
        ? DEFAULT_SPOKEN_LANGUAGES
        : selected.length === 2
          ? (['en'] as const)
          : [];
  return normalizeSpokenLanguages([...selected, ...recommendations]);
}

const BY_CODE = new Map(
  [...TRANSCRIPTION_LANGUAGES, ...OUTPUT_LANGUAGES].map((language) => [language.code, language]),
);

export function findLanguage(code: string): LanguageOption | undefined {
  // Preserve regional variants; fallback to the main language when the directory does not contain exact entries.
  return BY_CODE.get(code) ?? BY_CODE.get(code.split('-')[0] as string);
}

/**
 * Determine the language name according to the interface language.
 *
 * Localize the primary language name so users can read and search it in their interface language.
 * `findLanguage(code).native` still provides the endonym, such as `français`, `日本語`, or `עברית`.
 * Display the endonym on the secondary line.
 *
 * Contract **does not produce any user-visible text**: `auto` (followed by the spoken language) is not a language, it has no name.
 * Return `undefined` so each client supplies the automatic label (`自动 / Automatic / 自動`) through its own locale key.
 * This function was once hard-coded to return the simplified version of "automatic", so the English interface also displays "automatic".
 */
export function languageName(locale: LanguageNameLocale, code: string): string | undefined {
  if (code === 'auto') return undefined;
  const exact = LANGUAGE_NAMES[code as keyof typeof LANGUAGE_NAMES];
  const primary = LANGUAGE_NAMES[code.split('-')[0] as keyof typeof LANGUAGE_NAMES];
  return (exact ?? primary)?.[locale] ?? code;
}

/** Match by native language, English, simplified/Cursive Chinese names, or language code; all language selectors are shared. */
export function searchLanguages(
  query: string,
  catalog: readonly LanguageOption[] = TRANSCRIPTION_LANGUAGES,
): readonly LanguageOption[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return catalog;
  return catalog.filter(
    (language) =>
      language.native.toLowerCase().includes(keyword) ||
      language.english.toLowerCase().includes(keyword) ||
      language.code.toLowerCase().startsWith(keyword) ||
      (['zh-CN', 'zh-TW'] as const).some((locale) =>
        languageName(locale, language.code)?.toLowerCase().includes(keyword),
      ),
  );
}

/**
 * A specific language tag: BCP-47 main language sub-tag, which can include regional/text variant sub-tags.
 *
 * It **does not contain** `auto`—「Following spoken language」is not a language; there is only a real 「Output Language」field.
 * Only that sentinel is needed. Write two things into the same schema, `{"language":"auto"}`
 * "Which variant of which language" can be legally stored in the database, but it's not clear what exactly it means.
 */
export const LANGUAGE_TAG_SCHEMA = z
  .string()
  .regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/, 'expected a BCP-47 language tag');
export type LanguageTag = z.infer<typeof LANGUAGE_TAG_SCHEMA>;

const LEGACY_OUTPUT_REGIONS = new Map([
  ['en', 'en-US'],
  ['es', 'es-ES'],
  ['fr', 'fr-FR'],
  ['zh', 'zh-CN'],
]);

/**
 * The output language accepts 'auto' or 'LANGUAGE_TAG', and the old general targets are merged into fixed regions.
 * LANGUAGE_TAG maintains the same semantics as the ASR primary language code; the translation target excludes 'auto'.
 */
export const OUTPUT_LANGUAGE_SCHEMA = withContractFieldInvariant(
  z
    .union([z.literal('auto'), LANGUAGE_TAG_SCHEMA])
    .transform((code) => LEGACY_OUTPUT_REGIONS.get(code) ?? code),
  'language.legacy-output-regions',
);
export type OutputLanguage = z.infer<typeof OUTPUT_LANGUAGE_SCHEMA>;

/** The current Realm has both real-time ASRs accepted by the main language team. */
export const SPOKEN_LANGUAGE_SCHEMA = z.enum(TRANSCRIPTION_LANGUAGE_CODES as [string, ...string[]]);
