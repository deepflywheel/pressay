import type { DisplayLocale } from '@pressay/contracts';

import { localeTag } from './i18n-core';

/**
 * CLDR `listPattern type="standard"` indicates the values for three interface languages.
 *
 * Only used when `Intl.ListFormat` is missing: the separator and the conjunction of the last item are language-specific features.
 * It has nothing to do with the content it is connected to, so it is placed in the `.localized` file for locale indexing.
 * Not included in the translation table, nor appearing in the business code. The Chinese punctuation mark «、» was once hard-coded on the settings page.
 * Therefore, the language list on the English interface is also "English, Chinese".
 */
const LIST_PATTERNS: Record<DisplayLocale, { middle: string; end: string; pair: string }> = {
  'en-US': { middle: ', ', end: ', and ', pair: ' and ' },
  'zh-CN': { middle: '、', end: '和', pair: '和' },
  'zh-TW': { middle: '、', end: '和', pair: '和' },
};

type ListFormatCtor = new (
  locales: string,
  options: { style: 'long'; type: 'conjunction' },
) => {
  format(items: readonly string[]): string;
};

/** List several items in a readable sentence using the interface language ("A, B, and C"). */
export function formatList(locale: DisplayLocale, items: readonly string[]): string {
  const list = items.filter((item) => item.length > 0);
  if (list.length <= 1) return list[0] ?? '';
  const ListFormat = (Intl as unknown as { ListFormat?: ListFormatCtor }).ListFormat;
  if (ListFormat)
    return new ListFormat(localeTag(locale), { style: 'long', type: 'conjunction' }).format(list);
  const pattern = LIST_PATTERNS[locale];
  if (list.length === 2) return `${list[0]}${pattern.pair}${list[1]}`;
  return `${list.slice(0, -1).join(pattern.middle)}${pattern.end}${list[list.length - 1]}`;
}
