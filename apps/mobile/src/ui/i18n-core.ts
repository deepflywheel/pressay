import type { DisplayLocale } from '@pressay/contracts';

import curated from './curated-localizations.json';
import generated from './generated-localizations.json';

interface Translation {
  en: string;
  zhHant: string;
  zhCN?: string;
}
interface MachineTranslation extends Translation {
  reviewed?: boolean;
}
interface CuratedTranslation extends Translation {
  zhCN: string;
  provenance: 'curated';
}

const machineCandidates = generated as Record<string, MachineTranslation>;
const curatedTranslations = curated as Record<string, CuratedTranslation>;

/**
 * The runtime directory only accepts two types of content for display: fully planned multilingual entries, and machine-curated entries that have been reviewed item by item.
 * The unreviewed candidates are still left in the generation/proofing pipeline, but they are treated as missing during the migration period. Never display them just because "there is a value in the file".
 */
const translations: Record<string, Translation> = Object.fromEntries(
  Object.entries(machineCandidates).filter(([, row]) => row.reviewed === true),
);
for (const [key, row] of Object.entries(curatedTranslations)) translations[key] = row;

export function localeTag(locale: DisplayLocale): string {
  return locale === 'zh-CN' ? 'zh-CN' : locale === 'zh-TW' ? 'zh-Hant-TW' : 'en-US';
}

/** Website language prefix, following the localization rules: Each of the three languages has a prefix, and no language occupies the root path. */
const WEB_PREFIXES: Record<DisplayLocale, string> = {
  'en-US': '/en',
  'zh-CN': '/zh-hans',
  'zh-TW': '/zh-hant',
};

/**
 * Website deep link. The zh-CN link must also have the `/zh-hans` prefix: the root path is the language gateway, which will redirect again based on the browser language.
 * Users with simplified interfaces may encounter issues on the English site; non-prefixed content pages have also been 301 redirected to `/zh-hans/`.
 * The trailing slash is the standard format for products on the website; using it can save a 301 redirection.
 */
export function localizedWebUrl(locale: DisplayLocale, path = ''): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `https://pressay.ai${WEB_PREFIXES[locale]}${normalizedPath.replace(/\/+$/u, '')}/`;
}

/** Interpolation values. Only these values are provided at the rendering stage; they are not involved in concatenation. The word order, quantifiers, and punctuation are all handled by the translator. */
export type LocalizationParams = Readonly<Record<string, string | number>>;

/** A text to be translated along with its interpolated value; used in situations where language must be passed across modules without being fixed in advance (such as error texts). */
export interface LocalizedText {
  readonly key: string;
  readonly params: LocalizationParams;
}

export type Localizable = string | LocalizedText;

export function localized(key: string, params: LocalizationParams): LocalizedText {
  return { key, params };
}

/**
 * Only placeholders explicitly provided by the caller are replaced; any occurrences of `{...}` outside of the translation remain unchanged.
 * No changes when there are no parameters—this is the fallback for the case where "user text is not rewritten".
 */
function fill(template: string, params: LocalizationParams | undefined): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/gu, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

/**
 * If the condition is met, the entire element is replaced; if not, the original element is returned—no regular expression rewriting is performed.
 *
 * Fallback patterns such as `^(\d+) 字$` and `^(.+)，你好$` used to split assembled strings for translation.
 * Those patterns also matched ordinary dictation such as `30秒` and `张三，你好`.
 * The UI would rewrite that user text as `30s` or `Welcome, 张三`.
 * Assemble complete UI strings from templates with placeholders before rendering, so this function can use exact keys.
 */
export function translate(
  locale: DisplayLocale,
  value: Localizable,
  params?: LocalizationParams,
): string {
  const key = typeof value === 'string' ? value : value.key;
  const values = typeof value === 'string' ? params : (params ?? value.params);
  const exact = translations[key];
  if (!exact) return fill(key, values);
  if (locale === 'zh-CN') return fill(exact.zhCN ?? key, values);
  return fill(locale === 'en-US' ? exact.en : exact.zhHant, values);
}
