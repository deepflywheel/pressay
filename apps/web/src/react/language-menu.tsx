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
 * Page header language menu: HeroUI Dropdown, with "Follow System" at the top, followed by three languages each written in their own language.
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
  // The menu can only be expanded after activation: The language icon remains disabled before activation, and no click is allowed.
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
      {/* Page header icon button for language switching at the same position as on heroui.com page header: sm tertiary icon button. */}
      <Button
        isIconOnly
        isDisabled={!hydrated}
        variant="tertiary"
        size="sm"
        aria-label={label}
        data-language-trigger
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M2.5 4.5h7M6 2.8v1.7M3.4 7.2c1.2 2.4 3 4.2 5.3 5.4M8.5 7.2c-.9 2.1-2.6 4-4.8 5.4"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M10.8 16.5 14 8.7l3.2 7.8M11.9 13.9h4.3"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </Button>
      <Dropdown.Popover placement="bottom end" data-language-menu>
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
