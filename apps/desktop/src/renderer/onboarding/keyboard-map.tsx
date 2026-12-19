import type { ReactNode } from 'react';

import {
  orderShortcutKeys,
  shortcutBindingAcceptsPhysicalKey,
  shortcutBindingMatchesPressed,
  type ShortcutBinding,
  type ShortcutKey,
} from '../../shared/shortcuts.js';

import { formatShortcutKey } from '../../shared/shortcut-label.js';
import { Card } from '@heroui/react';
import { bridge } from '../shared/bridge.js';
import { GlobeIcon } from '../shared/icons.js';

import { useDesktopLocalization } from '../shared/i18n.js';

/**
 * Keyboard local diagram.
 *
 * In this step of the shortcut testing, two questions actually need to be answered: **Where is this key located**, and **Has it been received?**.
 * "Fn is located at the lower left corner of the keyboard" can be expressed as "Fn is directly below the lower left corner of the keyboard."
 * It's better to let the key on the picture shine than to just say "received".
 *
 * So, the area shown here is the lower left corner of the Mac keyboard, with most keys having blank keycaps.
 * They are only responsible for establishing the 'shape' so that users can locate it at a glance. Only the keys involved in the binding have labels.
 */

/** A keycap. `u` is the unit of width, and 1u is the width of a standard letter key. */
interface Cap {
  readonly u: number;
  /** Corresponding button identifiers; will be highlighted only when there is a value. */
  readonly key?: ShortcutKey;
  readonly label?: string;
  /** The fn key on the real Mac has a globe icon printed on it. */
  readonly globe?: boolean;
}

/**
 * Bottom left corner of the Mac keyboard. The right side is cut off by a container, making it read as "a corner of the keyboard".
 * Instead of a complete keyboard diagram that needs to be recognized; three lines are enough to form the shape, anything more is just drawing a keyboard.
 */
const MAC_ROWS: readonly Cap[][] = [
  [{ u: 1.8 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }],
  [{ u: 2.3 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }],
  [
    { u: 1, key: 'Fn', label: 'fn', globe: true },
    { u: 1, key: 'LeftControl', label: 'control' },
    { u: 1.15, key: 'LeftOption', label: 'option' },
    { u: 1.3, key: 'LeftCommand', label: 'command' },
    { u: 5, key: 'Space', label: '' },
  ],
];

/** Windows keyboard right-bottom corner: The default speak key is Alt to the right of the space key. */
const WINDOWS_ROWS: readonly Cap[][] = [
  [{ u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1 }, { u: 1.8 }],
  [
    { u: 1 },
    { u: 1 },
    { u: 1 },
    { u: 1 },
    { u: 1 },
    { u: 1 },
    { u: 2.3, key: 'RightShift', label: 'shift' },
  ],
  [
    { u: 5, key: 'Space', label: '' },
    { u: 1.15, key: 'RightAlt', label: 'alt' },
    { u: 1, key: 'Windows', label: 'win' },
    { u: 1.45, key: 'RightControl', label: 'ctrl' },
  ],
];

/** Keycap reference width (px). The entire image is proportionally enlarged according to this value. */
const UNIT = 40;
const GAP = 6;

/**
 * The local keyboard diagram is only drawn for the default bindings recommended for each platform: it answers the question "Where is the recommended key located?"
 * Changing the user to another key and then displaying this keyboard corner is essentially showing a position that he no longer uses.
 * At that time, the right column only displayed the key he set (`ShortcutKeyDisplay`) in an enlarged manner.
 */
const MAPPED_BINDINGS: Record<string, ShortcutBinding> = {
  darwin: ['Fn'],
  win32: ['RightAlt'],
};

export function keyboardMapShows(binding: ShortcutBinding, platform: string): boolean {
  const mapped = MAPPED_BINDINGS[platform];
  return (
    mapped !== undefined &&
    mapped.length === binding.length &&
    mapped.every((key) => binding.includes(key))
  );
}

/** Enlarge and display each keycap currently bound; when pressed physically, emphasize the blue color, similar to the physical keyboard image. */
export function ShortcutKeyDisplay({
  binding,
  pressedKeys,
}: {
  binding: ShortcutBinding;
  pressedKeys: readonly string[];
}): ReactNode {
  const { locale } = useDesktopLocalization();
  const pressed = shortcutBindingMatchesPressed(binding, pressedKeys);
  return (
    <Card data-testid="onboarding-key-display" className="onboarding-key-display flex-row">
      {orderShortcutKeys(binding).map((key, index) => (
        <Keycap
          key={`${key}-${index}`}
          cap={{ u: 2.2, key, label: formatShortcutKey(locale, key, bridge().app.getPlatform()) }}
          highlighted
          pressed={pressed}
          large
        />
      ))}
    </Card>
  );
}

export function KeyboardMap({
  binding,
  pressedKeys,
  platform,
}: {
  binding: ShortcutBinding;
  /** Current actual pressed keys, from native helper. */
  pressedKeys: readonly string[];
  platform: string;
}): ReactNode {
  const rows = platform === 'win32' ? WINDOWS_ROWS : MAC_ROWS;

  return (
    <Card data-testid="onboarding-keyboard-map" className="relative overflow-hidden p-4">
      <div className="flex flex-col gap-[6px]">
        {rows.map((row, rowIndex) => (
          <div
            key={rowIndex}
            className={`flex gap-[6px] ${platform === 'win32' ? 'justify-end' : ''}`}
          >
            {row.map((cap, capIndex) => (
              <Keycap
                key={capIndex}
                cap={cap}
                highlighted={
                  cap.key !== undefined && shortcutBindingAcceptsPhysicalKey(binding, cap.key)
                }
                pressed={cap.key !== undefined && pressedKeys.includes(cap.key)}
              />
            ))}
          </div>
        ))}
      </div>

      <div
        className={`pointer-events-none absolute inset-y-0 w-14 from-surface to-transparent ${platform === 'win32' ? 'left-0 bg-gradient-to-r' : 'right-0 bg-gradient-to-l'}`}
      />
    </Card>
  );
}

function Keycap({
  cap,
  highlighted,
  pressed,
  large = false,
}: {
  cap: Cap;
  highlighted: boolean;
  pressed: boolean;
  /** Zoom in to display individual binding keys: higher key caps, labels in readable font size. */
  large?: boolean;
}): ReactNode {
  const width = cap.u * UNIT + (cap.u - 1) * GAP;

  // Three states: Normal keycap (single upright shape), Bound key (with label, outlined with accent), Pressed (highlighted in blue solid with an accent-soft outer ring).
  const tone = pressed
    ? 'border-accent bg-accent text-accent-foreground shadow-[0_0_0_4px_var(--accent-soft)]'
    : highlighted
      ? 'border-border bg-default text-foreground shadow-[0_3px_var(--foreground)]'
      : 'border-transparent bg-default/60 text-transparent shadow-[0_2px_var(--border)]';

  return (
    <div
      aria-pressed={pressed}
      data-key={cap.key}
      data-state={pressed ? 'pressed' : highlighted ? 'bound' : 'idle'}
      className={`flex ${large ? 'h-[72px] rounded-[14px]' : 'h-[51px] rounded-[9px]'} shrink-0 flex-col items-center justify-center border transition-all duration-100 ${tone}`}
      style={{ width, transform: pressed ? 'translateY(1px)' : undefined }}
    >
      {cap.globe ? (
        <>
          <span className="text-[11px] leading-none font-semibold">{cap.label}</span>
          <GlobeIcon size={10} className="mt-[3px]" />
        </>
      ) : cap.label ? (
        <span className={`${large ? 'text-[20px]' : 'text-[10px]'} leading-none font-medium`}>
          {cap.label}
        </span>
      ) : null}
    </div>
  );
}
