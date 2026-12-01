import {
  DEFAULT_DISPLAY_LOCALE,
  DEFAULT_MY_PREFERENCES,
  type DisplayLocale,
} from '@pressay/contracts';
import { DEFAULT_DESKTOP_DEVICE_SETTINGS } from '../../shared/device-settings.js';
import { WINDOWS_DEFAULT_VOICE_SHORTCUT } from '../../shared/shortcuts.js';

import type { DesktopSettingsView } from '../../shared/ipc-contract.js';

/**
 * Rendering layer starts with the initial view before settings are applied: default values of the contract plus platform default shortcuts.
 * Used only for placeholder frames; the actual values come from the `settings:get` / `settings:changed` of the main process.
 */
export function defaultSettingsView(
  platform: string,
  locale: DisplayLocale = DEFAULT_DISPLAY_LOCALE,
): DesktopSettingsView {
  return {
    device:
      platform === 'win32'
        ? { ...DEFAULT_DESKTOP_DEVICE_SETTINGS, voiceShortcut: WINDOWS_DEFAULT_VOICE_SHORTCUT }
        : DEFAULT_DESKTOP_DEVICE_SETTINGS,
    preferences: DEFAULT_MY_PREFERENCES,
    locale,
    systemLocale: locale,
  };
}
