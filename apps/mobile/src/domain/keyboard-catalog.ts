import { z } from 'zod';

import { KEYBOARD_CHINESE_NAMES } from './keyboard-names.localized';

/**
 * Built-in keyboard directory.
 *
 * Strictly aligned with `the product behavior`.
 * ID, in the format of `ime:<locale>:<layout>`, must not be rewritten, reused, or recycled once it is released.
 *
 * The locale in the directory is the **input language**, which is independent of the interface language baseline and does not change the ASR candidate language.
 */

/**
 * Voice Element: The only non-IME type in the list, without locale or layout.
 * Constant: id `voice`; the direct writing surface of history and the editing area surface id are converged in place on the reading side, and do not belong to valid persistent values.
 */
const VOICE_KEYBOARD_SCHEMA = z.object({
  type: z.literal('voice'),
  id: z.literal('voice'),
});

const IME_KEYBOARD_SCHEMA = z.object({
  type: z.literal('ime'),
  id: z.string().regex(/^ime:[a-zA-Z-]+:[a-z0-9-]+$/u),
  language: z.string(),
  locale: z.string(),
  layout: z.string(),
});

export const KEYBOARD_ENTRY_SCHEMA = z.discriminatedUnion('type', [
  VOICE_KEYBOARD_SCHEMA,
  IME_KEYBOARD_SCHEMA,
]);

export type KeyboardEntry = z.infer<typeof KEYBOARD_ENTRY_SCHEMA>;

export const VOICE_KEYBOARD: KeyboardEntry = { type: 'voice', id: 'voice' };
/** Historical IDs for two speech aspects; only appear during reading migration, both converge to `voice`. */
export const LEGACY_VOICE_KEYBOARD_IDS: readonly string[] = ['voice-direct', 'voice-composer'];

export interface KeyboardCatalogItem {
  entry: KeyboardEntry;
  /**
   * Display name. Use the **native language name** of the language according to the "built-in keyboard directory" without translation—users should write in their own language.
   * It's easier to recognize than following the interface language.
   */
  name: string;
  /** Layout name, translated according to the current interface language; voice elements have no layout. */
  layoutLabel: string | null;
  /** The very short name on the toggle bar; the voice is rendered using a sound wave signature, native to the side. */
  glyph: string | null;
  /** Bound engine schema, null indicates pure layout direct access, candidate column capability bits are always false. */
  engine: string | null;
  /** Add panel retrieval terms: both the native language name, English name, and layout name can be matched. */
  searchTerms: string[];
}

/**
 * Table of Contents, with entries corresponding one by one to the items in the "Built-in Keyboard Catalog", and the order is the same as the order of the panels added.
 * The display name of the pure layout keyboard is the native language name (ICU). The search terms also include the English name and the simplified or traditional Chinese name.
 *
 * Unimplemented languages will not be frozen in advance. The pinyin nine-square grid, traditional Chinese, Japanese, and Korean will be added in batches. They will not be displayed in the settings before the addition.
 */
export const KEYBOARD_CATALOG: readonly KeyboardCatalogItem[] = [
  {
    entry: {
      type: 'ime',
      id: 'ime:en-US:qwerty',
      language: 'en',
      locale: 'en-US',
      layout: 'qwerty',
    },
    name: 'English (US)',
    layoutLabel: 'QWERTY',
    glyph: 'EN',
    engine: null,
    searchTerms: ['English', 'English (US)', 'QWERTY', '英文', '英语'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:zh-CN:pinyin-qwerty',
      language: 'zh',
      locale: 'zh-CN',
      layout: 'pinyin-qwerty',
    },
    name: '简体中文',
    layoutLabel: '拼音 · 全键',
    glyph: '拼',
    engine: 'zh_hans_pinyin',
    searchTerms: ['简体中文', 'Simplified Chinese', 'Pinyin', '拼音', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:nl-NL:qwerty',
      language: 'nl',
      locale: 'nl-NL',
      layout: 'qwerty',
    },
    name: 'Nederlands (Nederland)',
    layoutLabel: 'QWERTY',
    glyph: 'NL',
    engine: null,
    searchTerms: ['Nederlands (Nederland)', 'Dutch (Netherlands)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:es-ES:qwerty',
      language: 'es',
      locale: 'es-ES',
      layout: 'qwerty',
    },
    name: 'Español (España)',
    layoutLabel: 'QWERTY',
    glyph: 'ES',
    engine: null,
    searchTerms: ['Español (España)', 'Spanish (Spain)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:es-MX:qwerty',
      language: 'es',
      locale: 'es-MX',
      layout: 'qwerty',
    },
    name: 'Español (México)',
    layoutLabel: 'QWERTY',
    glyph: 'ES',
    engine: null,
    searchTerms: ['Español (México)', 'Spanish (Mexico)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:id-ID:qwerty',
      language: 'id',
      locale: 'id-ID',
      layout: 'qwerty',
    },
    name: 'Bahasa Indonesia',
    layoutLabel: 'QWERTY',
    glyph: 'ID',
    engine: null,
    searchTerms: ['Bahasa Indonesia', 'Indonesian', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:pt-PT:qwerty',
      language: 'pt',
      locale: 'pt-PT',
      layout: 'qwerty',
    },
    name: 'Português (Portugal)',
    layoutLabel: 'QWERTY',
    glyph: 'PT',
    engine: null,
    searchTerms: ['Português (Portugal)', 'Portuguese (Portugal)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:pt-BR:qwerty',
      language: 'pt',
      locale: 'pt-BR',
      layout: 'qwerty',
    },
    name: 'Português (Brasil)',
    layoutLabel: 'QWERTY',
    glyph: 'PT',
    engine: null,
    searchTerms: ['Português (Brasil)', 'Portuguese (Brazil)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:fr-FR:azerty',
      language: 'fr',
      locale: 'fr-FR',
      layout: 'azerty',
    },
    name: 'Français (France)',
    layoutLabel: 'AZERTY',
    glyph: 'FR',
    engine: null,
    searchTerms: ['Français (France)', 'French (France)', 'AZERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:fr-CA:qwerty',
      language: 'fr',
      locale: 'fr-CA',
      layout: 'qwerty',
    },
    name: 'Français (Canada)',
    layoutLabel: 'QWERTY',
    glyph: 'FR',
    engine: null,
    searchTerms: ['Français (Canada)', 'French (Canada)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:ru-RU:jcuken',
      language: 'ru',
      locale: 'ru-RU',
      layout: 'jcuken',
    },
    name: 'Русский',
    layoutLabel: 'ЙЦУКЕН',
    glyph: 'RU',
    engine: null,
    searchTerms: ['Русский', 'Russian', 'ЙЦУКЕН'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:de-DE:qwertz',
      language: 'de',
      locale: 'de-DE',
      layout: 'qwertz',
    },
    name: 'Deutsch (Deutschland)',
    layoutLabel: 'QWERTZ',
    glyph: 'DE',
    engine: null,
    searchTerms: ['Deutsch (Deutschland)', 'German (Germany)', 'QWERTZ'],
  },
  {
    entry: { type: 'ime', id: 'ime:hr:qwerty', language: 'hr', locale: 'hr', layout: 'qwerty' },
    name: 'Hrvatski',
    layoutLabel: 'QWERTY',
    glyph: 'HR',
    engine: null,
    searchTerms: ['Hrvatski', 'Croatian', 'QWERTY'],
  },
  {
    entry: { type: 'ime', id: 'ime:hu:qwerty', language: 'hu', locale: 'hu', layout: 'qwerty' },
    name: 'Magyar',
    layoutLabel: 'QWERTY',
    glyph: 'HU',
    engine: null,
    searchTerms: ['Magyar', 'Hungarian', 'QWERTY'],
  },
  {
    entry: { type: 'ime', id: 'ime:et:qwerty', language: 'et', locale: 'et', layout: 'qwerty' },
    name: 'Eesti',
    layoutLabel: 'QWERTY',
    glyph: 'ET',
    engine: null,
    searchTerms: ['Eesti', 'Estonian', 'QWERTY'],
  },
  {
    entry: { type: 'ime', id: 'ime:fi:qwerty', language: 'fi', locale: 'fi', layout: 'qwerty' },
    name: 'Suomi',
    layoutLabel: 'QWERTY',
    glyph: 'FI',
    engine: null,
    searchTerms: ['Suomi', 'Finnish', 'QWERTY'],
  },
  {
    entry: { type: 'ime', id: 'ime:it:qwerty', language: 'it', locale: 'it', layout: 'qwerty' },
    name: 'Italiano',
    layoutLabel: 'QWERTY',
    glyph: 'IT',
    engine: null,
    searchTerms: ['Italiano', 'Italian', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:lv-LV:qwerty',
      language: 'lv',
      locale: 'lv-LV',
      layout: 'qwerty',
    },
    name: 'Latviešu (Latvija)',
    layoutLabel: 'QWERTY',
    glyph: 'LV',
    engine: null,
    searchTerms: ['Latviešu (Latvija)', 'Latvian (Latvia)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:lt-LT:qwerty',
      language: 'lt',
      locale: 'lt-LT',
      layout: 'qwerty',
    },
    name: 'Lietuvių (Lietuva)',
    layoutLabel: 'QWERTY',
    glyph: 'LT',
    engine: null,
    searchTerms: ['Lietuvių (Lietuva)', 'Lithuanian (Lithuania)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:ms-MY:qwerty',
      language: 'ms',
      locale: 'ms-MY',
      layout: 'qwerty',
    },
    name: 'Melayu (Malaysia)',
    layoutLabel: 'QWERTY',
    glyph: 'MS',
    engine: null,
    searchTerms: ['Melayu (Malaysia)', 'Malay (Malaysia)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:nb-NO:qwerty',
      language: 'nb',
      locale: 'nb-NO',
      layout: 'qwerty',
    },
    name: 'Norsk bokmål (Norge)',
    layoutLabel: 'QWERTY',
    glyph: 'NB',
    engine: null,
    searchTerms: ['Norsk bokmål (Norge)', 'Norwegian Bokmål (Norway)', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:pl-PL:qwerty',
      language: 'pl',
      locale: 'pl-PL',
      layout: 'qwerty',
    },
    name: 'Polski (Polska)',
    layoutLabel: 'QWERTY',
    glyph: 'PL',
    engine: null,
    searchTerms: ['Polski (Polska)', 'Polish (Poland)', 'QWERTY'],
  },
  {
    entry: { type: 'ime', id: 'ime:bg:standard', language: 'bg', locale: 'bg', layout: 'standard' },
    name: 'Български',
    layoutLabel: 'BDS',
    glyph: 'BG',
    engine: null,
    searchTerms: ['Български', 'Bulgarian', 'BDS'],
  },
  {
    entry: { type: 'ime', id: 'ime:ca:qwerty', language: 'ca', locale: 'ca', layout: 'qwerty' },
    name: 'Català',
    layoutLabel: 'QWERTY',
    glyph: 'CA',
    engine: null,
    searchTerms: ['Català', 'Catalan', 'QWERTY'],
  },
  {
    entry: { type: 'ime', id: 'ime:da:qwerty', language: 'da', locale: 'da', layout: 'qwerty' },
    name: 'Dansk',
    layoutLabel: 'QWERTY',
    glyph: 'DA',
    engine: null,
    searchTerms: ['Dansk', 'Danish', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:ro-RO:qwerty',
      language: 'ro',
      locale: 'ro-RO',
      layout: 'qwerty',
    },
    name: 'Română',
    layoutLabel: 'QWERTY',
    glyph: 'RO',
    engine: null,
    searchTerms: ['Română', 'Romanian', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:sk-SK:qwerty',
      language: 'sk',
      locale: 'sk-SK',
      layout: 'qwerty',
    },
    name: 'Slovenčina',
    layoutLabel: 'QWERTY',
    glyph: 'SK',
    engine: null,
    searchTerms: ['Slovenčina', 'Slovak', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:sl-SI:qwerty',
      language: 'sl',
      locale: 'sl-SI',
      layout: 'qwerty',
    },
    name: 'Slovenščina',
    layoutLabel: 'QWERTY',
    glyph: 'SL',
    engine: null,
    searchTerms: ['Slovenščina', 'Slovenian', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:sr-RS:qwerty',
      language: 'sr',
      locale: 'sr-RS',
      layout: 'qwerty',
    },
    name: 'Srpski (latinica)',
    layoutLabel: 'QWERTY',
    glyph: 'SR',
    engine: null,
    searchTerms: ['Srpski (latinica)', 'Serbian', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:sv-SE:qwerty',
      language: 'sv',
      locale: 'sv-SE',
      layout: 'qwerty',
    },
    name: 'Svenska',
    layoutLabel: 'QWERTY',
    glyph: 'SV',
    engine: null,
    searchTerms: ['Svenska', 'Swedish', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:sw-KE:qwerty',
      language: 'sw',
      locale: 'sw-KE',
      layout: 'qwerty',
    },
    name: 'Kiswahili',
    layoutLabel: 'QWERTY',
    glyph: 'SW',
    engine: null,
    searchTerms: ['Kiswahili', 'Swahili', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:tr-TR:qwerty',
      language: 'tr',
      locale: 'tr-TR',
      layout: 'qwerty',
    },
    name: 'Türkçe',
    layoutLabel: 'QWERTY',
    glyph: 'TR',
    engine: null,
    searchTerms: ['Türkçe', 'Turkish', 'QWERTY'],
  },
  {
    entry: {
      type: 'ime',
      id: 'ime:uk-UA:jcuken',
      language: 'uk',
      locale: 'uk-UA',
      layout: 'jcuken',
    },
    name: 'Українська',
    layoutLabel: 'ЙЦУКЕН',
    glyph: 'UK',
    engine: null,
    searchTerms: ['Українська', 'Ukrainian', 'ЙЦУКЕН'],
  },
];

/** Add search terms for panels: the native language names, English names, and layout names in the directory, along with simplified and traditional Chinese names. */
export function keyboardSearchTerms(item: KeyboardCatalogItem): readonly string[] {
  return [...item.searchTerms, ...(KEYBOARD_CHINESE_NAMES[item.entry.id] ?? [])];
}

export function catalogItem(id: string): KeyboardCatalogItem | undefined {
  return KEYBOARD_CATALOG.find((item) => item.entry.id === id);
}

/** Typing surface = non-voice elements. A switch bar will be provided to add an entry when typing surfaces are not listed in the list. */
export function isTypingKeyboard(entry: KeyboardEntry): boolean {
  return entry.type === 'ime';
}
