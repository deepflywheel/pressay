import type { SiteLocale } from '../lib/site-locale';

/**
 * A multi-language narrative.
 *
 * The website used to have two sets of page trees: the simplified version was `pages/zh-hans/*.astro`, with one handwritten file per page, and the English-French version was compressed together.
 * `pages/[locale]/[slug].astro` of Sanwei Li. There is no common key skeleton on both sides, and they are completely copied by hand.
 * Therefore, the help center has 24 questions in simplified Chinese and 10 questions in English-translated versions. The privacy policy even has two values for both the "last updated" date and other information.
 *
 * `Record<SiteLocale, string>` Turning "trilingual completeness" into a type issue: Compilation will not proceed if one language is missing.
 * Leakage can only be discovered by comparing two files when it is no longer necessary.
 */
export type Copy = Record<SiteLocale, string>;

/** A set of structured texts in three languages (paragraphs, lists, etc.). */
export type CopyOf<T> = Record<SiteLocale, T>;

/** Take the version of the interface language currently in use. The rendering layer only calls it, without further writing language ternary expressions in the template. */
export function pick<T>(locale: SiteLocale, value: Record<SiteLocale, T>): T {
  return value[locale];
}
