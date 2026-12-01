import { EventEmitter } from 'node:events';

import type { DisplayLocale } from '@pressay/contracts';

import { DESKTOP_DEVICE_SETTINGS_SCHEMA } from '../../shared/device-settings.js';
import type { DesktopSettingsView } from '../../shared/ipc-contract.js';
import { accountStore } from '../account/account-store.js';
import { deviceStore } from '../storage/device-store.js';
import { resolveSystemDisplayLocale } from '../system/system-locale.js';

/**
 * Settings view seen by the rendering layer: Device-level `device.json` and account preferences `account.json` combined together.
 * Additional parsed interface language. Any change in either store broadcasts a complete view once, so the rendering layer does not need to know where the fields are located.
 *
 * Interface Language Parsing (the localization rules, storage):
 * `device.localeOverride ?? account.preferences.locale ?? normalizedSystemLocale`.
 * System language change: No file will be written—it is not a choice to save.
 */
export function resolveInterfaceLocale(): DisplayLocale {
  return (
    deviceStore.get().localeOverride ??
    accountStore.preferences().locale ??
    resolveSystemDisplayLocale()
  );
}

export function settingsView(): DesktopSettingsView {
  return {
    device: DESKTOP_DEVICE_SETTINGS_SCHEMA.parse(deviceStore.get()),
    preferences: accountStore.preferences(),
    locale: resolveInterfaceLocale(),
    // The "Follow System" clears both local overrides and the account language, so the annotations must be based on the system's own parsing results.
    systemLocale: resolveSystemDisplayLocale(),
  };
}

class SettingsEvents extends EventEmitter<{ changed: [DesktopSettingsView] }> {
  constructor() {
    super();
    const broadcast = (): void => {
      this.emit('changed', settingsView());
    };
    deviceStore.on('changed', broadcast);
    accountStore.on('changed', broadcast);
  }
}

export const settingsEvents = new SettingsEvents();
