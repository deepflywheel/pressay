import type { DisplayLocale } from '@pressay/contracts';
import {
  describeShortcutKey,
  orderShortcutKeys,
  type ShortcutKey,
  type ShortcutKeyQualifier,
} from './shortcuts.js';

import { t, type MessageKey } from './i18n.js';

const QUALIFIER_KEYS: Record<ShortcutKeyQualifier, MessageKey> = {
  left: 'shortcut.key_left',
  right: 'shortcut.key_right',
  keypad: 'shortcut.key_keypad',
};
const MAC_SYMBOLS: Record<string, string> = {
  Command: '⌘',
  Option: '⌥',
  Shift: '⇧',
  Control: '⌃',
  Return: '↵',
  Enter: '↵',
  Escape: 'Esc',
};
const WINDOWS_NAMES: Record<string, string> = {
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
  Windows: 'Win',
  Return: 'Enter',
  Enter: 'Enter',
  Tab: 'Tab',
  Delete: 'Backspace',
  ForwardDelete: 'Delete',
  Escape: 'Esc',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
};
const FULL_NAMES: Record<string, string> = {
  Command: 'Command',
  Option: 'Option',
  Control: 'Control',
  Shift: 'Shift',
  Return: 'Return',
  Enter: 'Enter',
  Tab: 'Tab',
  Delete: 'Delete',
  ForwardDelete: 'Forward Delete',
  Escape: 'Esc',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
};

/** The platform only affects the key surfaces and does not alter the physical keys or matching; the qualifier is always displayed in the interface language. */
function keyLabel(
  locale: DisplayLocale,
  key: ShortcutKey,
  platform: string,
  full: boolean,
): string {
  const { symbol, qualifier } = describeShortcutKey(key);
  const base = key.replace(/^(Left|Right)(?=[A-Z])|^Keypad/u, '');
  const label =
    key === 'Space'
      ? t(locale, 'shortcut.key_space')
      : platform === 'win32'
        ? (WINDOWS_NAMES[base] ?? symbol)
        : ((full ? FULL_NAMES : MAC_SYMBOLS)[base] ?? symbol);
  return qualifier ? t(locale, QUALIFIER_KEYS[qualifier], { key: label }) : label;
}

export function formatShortcutKey(
  locale: DisplayLocale,
  key: ShortcutKey,
  platform: string,
): string {
  return keyLabel(locale, key, platform, false);
}

export function formatShortcutKeyName(
  locale: DisplayLocale,
  key: ShortcutKey,
  platform: string,
): string {
  return keyLabel(locale, key, platform, true);
}

/** Generate visible key names and complete accessible names from the same entrance; combine fixed modifier keys in front of each other. */
export function formatShortcutLabel(
  locale: DisplayLocale,
  binding: readonly ShortcutKey[],
  platform: string,
  full = false,
): string {
  return orderShortcutKeys(binding)
    .map((key) => keyLabel(locale, key, platform, full))
    .join(' + ');
}
