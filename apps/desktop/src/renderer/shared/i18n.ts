import { useEffect } from 'react';
import { DEFAULT_DISPLAY_LOCALE, type DisplayLocale } from '@pressay/contracts';

import { localizeLegacy, localeTag, t, type MessageKey } from '../../shared/i18n.js';
import { defaultSettingsView } from './settings-view.js';
import { bridge, useBridgeState } from './bridge.js';

const originalText = new WeakMap<Text, string>();
const renderedText = new WeakMap<Text, string>();
const originalAttributes = new WeakMap<Element, Map<string, string>>();
const renderedAttributes = new WeakMap<Element, Map<string, string>>();
const translatedAttributes = ['aria-label', 'placeholder', 'title'] as const;
let documentObserver: MutationObserver | null = null;
/**
 * Current document language. **This is the only copy of the entire rendering process.**
 *
 * The copy is rendered and replaced by `localizeDocument` through DOM scanning, so "What language is the document in now" is
 * A global fact. It must have only one holder: `useDesktopLocalization` has more than a dozen call points.
 * Each is set asynchronously once, and if each starts with the default schema values, any page switch will...
 * Let the newly mounted component rewrite the entire document in the default language first, and then revert it back when you return from your own IPC session.
 * It was observed that the entire window flashes for about one second each time the navigation is switched.
 */
let documentLocale: DisplayLocale = DEFAULT_DISPLAY_LOCALE;

function blocked(node: Node): boolean {
  const parent = node instanceof Element ? node : node.parentElement;
  return Boolean(
    parent?.closest(
      '[data-user-content],[data-no-localize],textarea,input,[contenteditable="true"]',
    ),
  );
}

function attributesBlocked(element: Element): boolean {
  // The value of input/textarea is user content, but the placeholder, aria-label, and title are product-related.
  // The copy must switch with the interface language; the explicit user content area and the no-localize area are still skipped entirely.
  return Boolean(
    element.closest('[data-user-content],[data-no-localize],[contenteditable="true"]'),
  );
}

function translateAttributes(element: Element, locale: DisplayLocale): void {
  if (attributesBlocked(element)) return;
  const originals = originalAttributes.get(element) ?? new Map<string, string>();
  const renderings = renderedAttributes.get(element) ?? new Map<string, string>();
  originalAttributes.set(element, originals);
  renderedAttributes.set(element, renderings);
  for (const name of translatedAttributes) {
    const current = element.getAttribute(name);
    if (current === null) continue;
    const source = renderings.get(name) === current ? (originals.get(name) ?? current) : current;
    originals.set(name, source);
    const next = localizeLegacy(locale, source);
    renderings.set(name, next);
    if (current !== next) element.setAttribute(name, next);
  }
}

function translateTree(root: Node, locale: DisplayLocale): void {
  if (root instanceof Text && !blocked(root)) {
    const previousRendered = renderedText.get(root);
    const source =
      previousRendered === undefined || root.data !== previousRendered
        ? root.data
        : (originalText.get(root) ?? root.data);
    originalText.set(root, source);
    /*
     * Split the front and back blanks by position, without using two separate regular expressions for matching.
     *
     * `^\s*` and `\s*$` will match the same segment of characters on a pure blank node. Replicating them back means replacing this blank segment.
     * Copy one. The size reporting of the floating layer will amplify this error to the height of the error window.
     * Therefore, the translator cannot rewrite any unmatched text.
     * Slice ensures that the prefix, body, and suffix do not overlap strictly.
     */
    const value = source.trim();
    const leading = source.slice(0, source.length - source.trimStart().length);
    const trailing = source.slice(leading.length + value.length);
    const translated = value ? localizeLegacy(locale, value) : value;
    const next = `${leading}${translated}${trailing}`;
    renderedText.set(root, next);
    if (root.data !== next) root.data = next;
    return;
  }
  if (!(root instanceof Element || root instanceof Document || root instanceof DocumentFragment))
    return;
  if (root instanceof Element) translateAttributes(root, locale);
  for (const child of root.childNodes) translateTree(child, locale);
}

/**
 * A renderer has only one document translator. Both the Hub page and the settings sub-page will read the locale. If each
 * Each hook installs a MutationObserver, which accumulates observers during page rendering and competes with React for commits.
 */
/**
 * Return the document transformer to an uninitialized state. Only used for calling cases at boundaries.
 *
 * `localizeDocument` Return directly when "language remains unchanged and observer is installed" — this is correct at runtime.
 * But it makes the behavior of the translator depend on what has been called before. There is no reset between test cases; the language left by the previous one remains.
 * The next translation will be completely no-op: running in the order written results in green, but changing the order results in red.
 */
export function __resetDocumentLocalizationForTests(): void {
  documentObserver?.disconnect();
  documentObserver = null;
  documentLocale = DEFAULT_DISPLAY_LOCALE;
}

export function localizeDocument(locale: DisplayLocale): void {
  // Don't do anything if the language remains unchanged: a full tree re-scaneing is both meaningless and will cause the just-rendered text to shake again.
  if (locale === documentLocale && documentObserver) return;
  documentLocale = locale;
  document.documentElement.lang = localeTag(locale);
  translateTree(document.documentElement, locale);
  if (documentObserver) return;
  documentObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') translateTree(record.target, documentLocale);
      // Updating the placeholder/title/aria-label of existing elements during React runtime does not create new nodes.
      // In mutation, only property listening can keep these copy texts up to date with the current language.
      if (record.type === 'attributes' && record.target instanceof Element) {
        translateAttributes(record.target, documentLocale);
      }
      for (const node of record.addedNodes) translateTree(node, documentLocale);
    }
  });
  documentObserver.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...translatedAttributes],
  });
}

export function useDesktopLocalization(): {
  locale: DisplayLocale;
  t(key: MessageKey, values?: Record<string, string | number>): string;
} {
  // The initial value is set to **the current language of the document** instead of the schema default value: It is set to require one IPC call before returning.
  // During this period, using default values will rewrite the already correct documents into another language.
  // The interface language is parsed by the main process (device.localeOverride ?? account.locale ?? system), and the rendering layer only consumes the results.
  const settings = useBridgeState(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    defaultSettingsView(bridge().app.getPlatform(), documentLocale),
  );
  const locale = settings.locale;
  useEffect(() => {
    localizeDocument(locale);
  }, [locale]);
  return { locale, t: (key, values) => t(locale, key, values) };
}
