import { useCallback } from 'react';
import { useColorScheme } from 'react-native';

import { mobileRuntime } from '../../native/mobile-runtime';
import { useLocale } from '../i18n';
import { settingsGuideScript, type SettingsGuideKind } from './settings-guide';

/**
 * Permission page button location: Follow the guidance window on this page to go to system settings.
 * The text and color selection on the small window reflect the interface language and system appearance at the moment of pressing.
 */
export function useOpenSettingsWithGuide(): (kind: SettingsGuideKind) => Promise<void> {
  const locale = useLocale();
  const dark = useColorScheme() === 'dark';
  return useCallback(
    (kind) => mobileRuntime.openSettingsWithGuide(kind, settingsGuideScript(kind, locale, dark)),
    [locale, dark],
  );
}
