import { Button, Dropdown } from '@heroui/react';
import { useEffect, useState } from 'react';

import { sitePrefixFromLanguageTag, type SitePrefix } from '../lib/site-locale';
import { useHydrated } from './hydrated';

export interface LanguageMenuItem {
  readonly href: string;
  /** BCP 47 Language Tags: Menu items are written in the language itself, and `lang` allows screen readers to read them in the corresponding language. */
  readonly lang: string;
  readonly name: string;
}

export interface LanguageMenuProps {
  readonly label: string;
  /** "Follow system ({value}):" `{value}` replaced with the name of the language parsed from the current browser. */
  readonly followSystemTemplate: string;
  /** During the build phase, the browser language is unknown: initially, the page language is used as a placeholder. After mounting, the browser language is converted to the same normalized value as used by the gateway. */
  readonly pageLanguageName: string;
  readonly nativeNamesByPrefix: Readonly<Record<SitePrefix, string>>;
  readonly storageKey: string;
  readonly items: readonly LanguageMenuItem[];
}

/**
 * Language menu: HeroUI Dropdown, with "Follow System" at the top, followed by three languages each written in their own language.
 * The behavior of hiding the menu by clicking outside the menu or pressing Esc is handled by the menu behavior of HeroUI / React Aria.
 * Explicit language items do not have preference settings (arrival markers are stored on the language page); "Follow System" deletes the preference key and returns to the language gateway.
 */
export default function LanguageMenu({
  label,
  followSystemTemplate,
  pageLanguageName,
  nativeNamesByPrefix,
  storageKey,
  items,
}: LanguageMenuProps) {
  const [followLanguage, setFollowLanguage] = useState(pageLanguageName);
  // Keep the trigger disabled until the menu can handle interaction.
  const hydrated = useHydrated();
  useEffect(() => {
    const primary = navigator.languages?.[0] || navigator.language || 'en';
    setFollowLanguage(nativeNamesByPrefix[sitePrefixFromLanguageTag(primary)]);
  }, [nativeNamesByPrefix]);
  const followLabel = followSystemTemplate.replace('{value}', followLanguage);
  const forget = () => {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* In privacy mode, it is ignored; the gateway renders the page according to the browser language. */
    }
  };
  return (
    <Dropdown>
      <Button
        className="min-h-11 gap-2 px-2 text-sm font-normal"
        isDisabled={!hydrated}
        variant="ghost"
        size="sm"
        aria-label={`${label} · ${pageLanguageName}`}
        data-language-trigger
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9.5" />
          <ellipse cx="12" cy="12" rx="4.25" ry="9.5" />
          <path d="M2.5 12h19" />
        </svg>
        <span>{pageLanguageName}</span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m3.5 6 4.5 4.5L12.5 6" />
        </svg>
      </Button>
      <Dropdown.Popover placement="top end" data-language-menu>
        <Dropdown.Menu aria-label={label}>
          <Dropdown.Item
            id="follow-system"
            href="/"
            textValue={followLabel}
            onAction={forget}
            data-follow-system
          >
            {followLabel}
          </Dropdown.Item>
          {items.map((item) => (
            <Dropdown.Item key={item.lang} id={item.lang} href={item.href} textValue={item.name}>
              <span lang={item.lang}>{item.name}</span>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
