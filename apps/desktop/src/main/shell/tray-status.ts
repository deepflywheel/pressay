import { type DisplayLocale } from '@pressay/contracts';
import {
  ALERT_IDS,
  alertSpec,
  type AlertMessageValue,
  type FloatingBarAlert,
} from '../../shared/alerts.js';
import type { UpdateState } from '../updates/update-service.js';

import { t, type MessageKey } from '../../shared/i18n.js';
import { formatShortcutLabel } from '../../shared/shortcut-label.js';

/**
 * The tray is in a passive state image, not a prompt surface: Only take the titles of blocking / ambient.
 * Do not copy actions, text, receipts, or lifecycle.
 */
export function trayStatusLabel(
  locale: DisplayLocale,
  alert: FloatingBarAlert | null,
): string | null {
  if (!alert) return null;
  // Update completed. There is a unique installable item in the tray, and no more disabled images are copied.
  if (alert.id === ALERT_IDS.updateReady) return null;
  const tier = alertSpec(alert.id).tier;
  if (tier !== 'blocking' && tier !== 'ambient') return null;
  const values = Object.fromEntries(
    Object.entries(alert.title.values ?? {}).map(([name, value]) => [
      name,
      localizeValue(locale, value),
    ]),
  );
  // The construction table for DesktopNotifications is closed during the compilation phase using MessageKey; the wire schema only verifies the key shape.
  const statusKeys: Partial<Record<FloatingBarAlert['id'], MessageKey>> = {
    [ALERT_IDS.accessibilityRequired]: 'tray.accessibility_required',
    [ALERT_IDS.microphoneRequired]: 'tray.microphone_required',
    [ALERT_IDS.signedOut]: 'tray.sign_in_required',
    [ALERT_IDS.quotaExhausted]: 'tray.allowance_exhausted',
  };
  return t(locale, statusKeys[alert.id] ?? (alert.title.key as MessageKey), values);
}

export interface TrayUpdateItem {
  readonly label: string;
  readonly enabled: boolean;
  readonly action: 'install-update' | 'check-update' | null;
}

/**
 * Tray top status and pure factual model of the updater row. Two items are adjudicated in the same place.
 * It is necessary to ensure that update.ready is not copied into both disabled lines and enabled lines by the machine.
 */
export function buildTrayMenuState(
  locale: DisplayLocale,
  passiveAlert: FloatingBarAlert | null,
  update: UpdateState,
  allowsUpdater: boolean,
): { readonly passiveLabel: string | null; readonly updateItem: TrayUpdateItem | null } {
  const passiveLabel = trayStatusLabel(locale, passiveAlert);
  if (!allowsUpdater) return { passiveLabel, updateItem: null };

  switch (update.status) {
    case 'downloaded':
      return {
        passiveLabel,
        updateItem: { label: t(locale, 'update.ready'), enabled: true, action: 'install-update' },
      };
    case 'downloading':
      return {
        passiveLabel,
        updateItem: {
          label: t(locale, 'update.downloading', { percent: update.percent }),
          enabled: false,
          action: null,
        },
      };
    case 'installing':
      return {
        passiveLabel,
        updateItem: { label: t(locale, 'update.installing'), enabled: false, action: null },
      };
    case 'checking':
      return {
        passiveLabel,
        updateItem: { label: t(locale, 'update.checking'), enabled: false, action: null },
      };
    default:
      return {
        passiveLabel,
        updateItem: {
          label: t(locale, 'menu.check_updates'),
          enabled: true,
          action: 'check-update',
        },
      };
  }
}

function localizeValue(locale: DisplayLocale, value: AlertMessageValue): string | number {
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (value.kind === 'date-time') {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value.value));
  }
  if (value.kind === 'shortcut')
    return formatShortcutLabel(
      locale,
      value.keys,
      process.platform === 'win32' ? 'win32' : 'darwin',
    );
  return new Intl.ListFormat(locale, { style: 'short', type: 'conjunction' }).format(value.items);
}
