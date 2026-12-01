import type { DisplayLocale } from '@pressay/contracts';
import { findLanguage, LANGUAGE_NAMES } from '@pressay/contracts';

import { AUTO_LANGUAGE_NAMES } from './language-names.localized';

/**
 * The language name must follow the interface language and should not be mixed with English/Japanese on the Chinese interface.
 *
 * React Native Hermes does not have `Intl.DisplayNames`, so this must be read from the build-generated files.
 * Unicode ICU directory; do not treat the native name as an exception for backtracking.
 */
export function localizedLanguageName(locale: DisplayLocale, code: string): string {
  if (code === 'auto') return AUTO_LANGUAGE_NAMES[locale];
  const exact = LANGUAGE_NAMES[code as keyof typeof LANGUAGE_NAMES];
  const base = LANGUAGE_NAMES[code.split('-')[0] as keyof typeof LANGUAGE_NAMES];
  const names = exact ?? base;
  if (names) return names[locale];
  const language = findLanguage(code);
  return locale === 'en-US' ? (language?.english ?? code) : (language?.native ?? code);
}
