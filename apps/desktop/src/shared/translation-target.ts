import type { MyPreferences } from '@pressay/contracts';

export function defaultTranslationTarget({
  lastTranslationLanguage,
  translationLanguages,
}: MyPreferences): string | undefined {
  return lastTranslationLanguage && translationLanguages.includes(lastTranslationLanguage)
    ? lastTranslationLanguage
    : translationLanguages[0];
}
