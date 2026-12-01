export type SiteLocale = 'zh-CN' | 'en-US' | 'zh-TW';

export const SITE_LOCALES: readonly SiteLocale[] = ['zh-CN', 'en-US', 'zh-TW'];

/** Local preference key shared by language gateway and language page; value is URL prefix (`zh-hans` | `en` | `zh-hant`), not BCP 47. */
export const LOCALE_STORAGE_KEY = 'pressay.site-locale';

export type SitePrefix = 'zh-hans' | 'en' | 'zh-hant';

/**
 * Arrival marker for explicit items in the language menu: The click itself does not write preferences, but the link carries this hash.
 * The language page is written to be saved with the page prefix and the hash is cleared upon reaching it. The gateway normalization page generation and external link arrival do not carry any markers, therefore they are not saved.
 * The "Follow System" state is thus persistent, and the first login can distinguish between "User Click" and "Gateway Derivation" based on the presence of the key.
 */
export const LOCALE_CHOICE_HASH = '#lang';

/**
 * The URL prefix follows the company's website language routing (the localization rules):
 * Treat all languages equally; no language should occupy the root path. The root path is the language gateway.
 * The only fact about the prefix is that gateway scripts, language page dumps, and link switching all derive from here.
 */
export const PREFIXES: Record<SiteLocale, SitePrefix> = {
  'zh-CN': 'zh-hans',
  'en-US': 'en',
  'zh-TW': 'zh-hant',
};

export const SITE_PREFIXES: readonly SitePrefix[] = SITE_LOCALES.map((locale) => PREFIXES[locale]);

/**
 * Parse BCP 47 according to the company's interface language policy; `Intl.Locale` is responsible for standardizing extlang, script, and region.
 * Do not guess the language based on string prefixes. Text subtags are given priority, and only when no text is declared, will the Chinese version be selected for regions such as Taiwan, Hong Kong, and Macau.
 */
export function sitePrefixFromLanguageTag(languageTag: string): SitePrefix {
  try {
    const locale = new Intl.Locale(languageTag);
    const chineseLanguages = new Set(['zh', 'yue', 'nan', 'hak']);
    if (!chineseLanguages.has(locale.language)) return 'en';
    if (locale.script === 'Hant') return 'zh-hant';
    if (locale.script === 'Hans') return 'zh-hans';
    return ['TW', 'HK', 'MO'].includes(locale.region ?? '') ? 'zh-hant' : 'zh-hans';
  } catch {
    return 'en';
  }
}

/**
 * The root gateway must be executed synchronously before rendering, and cannot be changed to a delayed module script. The same production function has been compiled.
 * Embed the classic script, so that the gateway and menu share the same algorithm, without introducing eval or a second handwritten implementation.
 */
export const SITE_PREFIX_RUNTIME_GLOBAL = '__pressaySitePrefixFromLanguageTag';
export const SITE_PREFIX_RUNTIME_SOURCE = `globalThis[${JSON.stringify(SITE_PREFIX_RUNTIME_GLOBAL)}]=${sitePrefixFromLanguageTag.toString()};`;

/**
 * Which language should the visitor use: Preferences saved locally take precedence, followed by the browser's preferred language.
 * Root gateway, prefix-free sibling gateway, and root 404 share this. The compiled source code is also injected into the classic script.
 */
export function visitorSitePrefix(
  storageKey: string,
  prefixes: readonly string[],
  fromLanguageTag: (languageTag: string) => string,
): string {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && prefixes.includes(saved)) return saved;
  } catch {
    // In privacy mode, localStorage is unavailable and defaults to the browser language.
  }
  const primary = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
  return fromLanguageTag(primary);
}

export const VISITOR_PREFIX_RUNTIME_GLOBAL = '__pressayVisitorSitePrefix';
export const VISITOR_PREFIX_RUNTIME_SOURCE = `globalThis[${JSON.stringify(VISITOR_PREFIX_RUNTIME_GLOBAL)}]=${visitorSitePrefix.toString()};`;

/** The order of explicit items in the language menu is fixed. English → Simplified Chinese → Traditional Chinese. The first item is marked with "Follow System". */
export const LOCALE_MENU_ORDER: readonly SiteLocale[] = ['en-US', 'zh-CN', 'zh-TW'];

/** Explicit language item descriptions written in the language itself (not translated with the interface language). */
export const LOCALE_NATIVE_NAMES: Record<SiteLocale, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
  'zh-TW': '繁體中文',
};

export function localeTag(locale: SiteLocale): string {
  return locale === 'zh-TW' ? 'zh-Hant-TW' : locale;
}

export function localeFromPath(pathname: string): SiteLocale {
  if (pathname === '/en' || pathname.startsWith('/en/')) return 'en-US';
  if (pathname === '/zh-hant' || pathname.startsWith('/zh-hant/')) return 'zh-TW';
  return 'zh-CN';
}

function unprefixed(pathname: string): string {
  const stripped = pathname.replace(/^\/(?:en|zh-hans|zh-hant)(?=\/|$)/u, '');
  return stripped || '/';
}

export function localizedPath(pathname: string, locale: SiteLocale): string {
  const path = unprefixed(pathname);
  const prefix = `/${PREFIXES[locale]}`;
  return path === '/' ? `${prefix}/` : `${prefix}${path}`;
}
