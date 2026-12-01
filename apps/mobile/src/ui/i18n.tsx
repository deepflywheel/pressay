import React, { createContext, useContext } from 'react';
import { Text as NativeText, type TextProps } from 'react-native';
import type { DisplayLocale } from '@pressay/contracts';

import { translate } from './i18n-core';
export { localeTag, localized, localizedWebUrl, translate } from './i18n-core';
export type { Localizable, LocalizationParams, LocalizedText } from './i18n-core';
const LocaleContext = createContext<DisplayLocale>('en-US');

export function LocaleProvider({
  locale,
  children,
}: {
  locale: DisplayLocale;
  children: React.ReactNode;
}): React.JSX.Element {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useLocale(): DisplayLocale {
  return useContext(LocaleContext);
}

function localizeNode(locale: DisplayLocale, node: React.ReactNode): React.ReactNode {
  if (typeof node === 'string') return translate(locale, node);
  if (Array.isArray(node)) return node.map((child) => localizeNode(locale, child));
  return node;
}

export function Text({
  children,
  localize = true,
  ...props
}: TextProps & { localize?: boolean }): React.JSX.Element {
  const locale = useLocale();
  return <NativeText {...props}>{localize ? localizeNode(locale, children) : children}</NativeText>;
}
