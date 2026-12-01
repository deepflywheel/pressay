import type { DisplayLocale } from '@pressay/contracts';

/**
 * Language Name Table: Each language is presented in its own writing style and does not translate with the interface language
 * (the localization rules Language Selection Specification).
 *
 * These literals are already provided in three languages and should not be included in the translation directory: they are placed in the `.localized` file.
 * The key of the directory is the simplified source text. Once `繁體中文` becomes the key, the glyph purity check will report it as such.
 * Traditional characters appear in Simplified Chinese. A false positive here would likely prompt someone to weaken the check—
 * So even when simplified Chinese gets mixed in with traditional Chinese, no one can stop it.
 */
export const INTERFACE_LANGUAGE_NAMES: Record<DisplayLocale, string> = {
  'en-US': 'English',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
};

/** "Automatic" is an option listed alongside the language selector, located next to the interface language. It is placed in the same location as the self-naming table for easy reference. */
export const AUTO_LANGUAGE_NAMES: Record<DisplayLocale, string> = {
  'en-US': 'Auto',
  'zh-CN': '自动',
  'zh-TW': '自動',
};
