import type { DisplayLocale, MyPreferences } from '@pressay/contracts';

/**
 * Common account translation targets: The language block from left to right when the voice key is held down and swiped upwards on the keyboard.
 * Only modifications to sorting in the onboarding and settings section.
 */
export const MAX_TRANSLATION_LANGUAGES = 3;

/** Remove duplicates and truncate to the upper limit, preserving the order of first occurrence—same rule as the server `preferences.translation-targets-deduplicated`. */
export function normalizeTranslationLanguages(codes: readonly string[]): string[] {
  return [...new Set(codes.filter((code) => code && code !== 'auto'))].slice(
    0,
    MAX_TRANSLATION_LANGUAGES,
  );
}

/**
 * Write list patches. Last time, it was selected to roll back with the server-side list (`preferences.translation-selection`). This machine usually does not write it.
 * However, if the last selection in the local cache or pending patch is removed from the new list, it must be rewritten accordingly.
 * Otherwise, the merged patch will be sent up with the last selected items from the list. The server will reject it as a whole with code 409, and the list modification will also be lost.
 */
export function translationLanguagesPatch(
  next: readonly string[],
  last: string | null,
): Pick<MyPreferences, 'translationLanguages'> &
  Partial<Pick<MyPreferences, 'lastTranslationLanguage'>> {
  const translationLanguages = normalizeTranslationLanguages(next);
  return last !== null && !translationLanguages.includes(last)
    ? { translationLanguages, lastTranslationLanguage: translationLanguages[0] ?? null }
    : { translationLanguages };
}

/** Recommended pre-filled guidance: English, with the corresponding Chinese writing for the interface language. */
export function recommendedTranslationLanguages(locale: DisplayLocale): string[] {
  return locale === 'en-US' ? ['en-US'] : ['en-US', locale];
}

/**
 * This step of guidance should include a list of items to be displayed and confirmed: recommendations are only for pre-filling when they have not been confirmed and the account has not yet saved values.
 * Display only the saved values if they have been confirmed (including clearing) or if the account already has saved values (such as being set on the desktop).
 */
export function onboardingTranslationLanguages(options: {
  saved: readonly string[];
  confirmed: boolean;
  locale: DisplayLocale;
}): string[] {
  if (options.confirmed || options.saved.length > 0)
    return normalizeTranslationLanguages(options.saved);
  return recommendedTranslationLanguages(options.locale);
}

export function moveTranslationLanguage(
  list: readonly string[],
  from: number,
  to: number,
): string[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length)
    return [...list];
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as string);
  return next;
}
