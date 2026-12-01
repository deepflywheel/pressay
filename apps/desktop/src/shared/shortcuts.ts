import { z } from 'zod';

/**
 * Shortcut model.
 *
 * The three desktop modes share the same binding type; default values, Profile exceptions, and migrations are categorized by mode.
 *
 * A set of shortcut keys is a "collection of key names pressed simultaneously", reported by the native helper.
 * Both binding and the current state are determined by sets: order does not matter, members cannot be repeated, only full equality results in a hit.
 *
 * The value domains must be aligned with the `KeyCodeTable` of the native helper one by one. If there is any inconsistency on either side,
 * The keys recorded by the user will be deemed invalid in the zod validation step, while the interface only shows "no response after pressing" —
 * No error messages point to the real cause. Therefore, it is better to list every key name that the helper can generate here.
 * Also, no trimming of "common keys" is performed.
 */
export const SHORTCUT_KEY_SCHEMA = z.enum([
  'Fn',
  'Command',
  'LeftCommand',
  'RightCommand',
  'Windows',
  'LeftWindows',
  'RightWindows',
  'Shift',
  'LeftShift',
  'RightShift',
  'Control',
  'LeftControl',
  'RightControl',
  'Option',
  'LeftOption',
  'RightOption',
  'Alt',
  'LeftAlt',
  'RightAlt',
  'CapsLock',
  'Space',
  'Return',
  'Tab',
  'Escape',
  /** On macOS, the key for deleting is labeled "delete", which corresponds to the Backspace key on other platforms. Key 117 is used for right-deletion operations. */
  'Delete',
  'ForwardDelete',
  'Left',
  'Right',
  'Up',
  'Down',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'F13',
  'F14',
  'F15',
  'F16',
  'F17',
  'F18',
  'F19',
  'F20',
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'Minus',
  'Equal',
  'LeftBracket',
  'RightBracket',
  'Backslash',
  'Semicolon',
  'Quote',
  'Comma',
  'Period',
  'Slash',
  'Grave',
  'Keypad0',
  'Keypad1',
  'Keypad2',
  'Keypad3',
  'Keypad4',
  'Keypad5',
  'Keypad6',
  'Keypad7',
  'Keypad8',
  'Keypad9',
  'KeypadDecimal',
  'KeypadPlus',
  'KeypadMinus',
  'KeypadMultiply',
  'KeypadDivide',
  'KeypadEquals',
  'KeypadEnter',
  'KeypadClear',
]);
export type ShortcutKey = z.infer<typeof SHORTCUT_KEY_SCHEMA>;

/** General modifier keys indicate either side; key names with "Left/Right" indicate a unique physical key. */
const SHORTCUT_SIDE_FAMILIES: Partial<Record<ShortcutKey, readonly ShortcutKey[]>> = {
  Command: ['LeftCommand', 'RightCommand'],
  Windows: ['LeftWindows', 'RightWindows'],
  Shift: ['LeftShift', 'RightShift'],
  Control: ['LeftControl', 'RightControl'],
  Option: ['LeftOption', 'RightOption'],
  Alt: ['LeftAlt', 'RightAlt'],
};

// Zod's message is used for diagnosis. The input interface searches for the verification reasons returned by IPC to find the three language versions.
export const SHORTCUT_BINDING_SCHEMA = z
  .array(SHORTCUT_KEY_SCHEMA)
  .min(1)
  .superRefine((binding, context) => {
    if (new Set(binding).size !== binding.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A shortcut cannot contain duplicate keys',
      });
    }
    for (const [generic, sides] of Object.entries(SHORTCUT_SIDE_FAMILIES)) {
      if (
        binding.includes(generic as ShortcutKey) &&
        sides.some((side) => binding.includes(side))
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `The generic modifier ${generic} cannot be bound with one of its side-specific keys`,
        });
      }
    }
  });
export type ShortcutBinding = z.infer<typeof SHORTCUT_BINDING_SCHEMA>;

export type ShortcutPlatform = 'darwin' | 'win32';

export interface ShortcutPlatformValidationOptions {
  /** For compatibility reading and migration only for the default left Command value in old macOS Dev. */
  readonly allowStandaloneLeftCommand?: boolean;
  /** For exclusive use as the right Option default entry for the macOS Development Profile. */
  readonly allowStandaloneRightOption?: boolean;
}

const MACOS_UNSUPPORTED_KEYS = new Set<ShortcutKey>([
  'Windows',
  'LeftWindows',
  'RightWindows',
  'Alt',
  'LeftAlt',
  'RightAlt',
  'CapsLock',
]);
const WINDOWS_UNSUPPORTED_KEYS = new Set<ShortcutKey>([
  'Fn',
  'Command',
  'LeftCommand',
  'RightCommand',
  'Option',
  'LeftOption',
  'RightOption',
  'KeypadEquals',
  'KeypadClear',
]);

/** Each platform is allowed to store keys that can be reliably distinguished between pressed and released by its native helper. */
export const MACOS_SHORTCUT_KEYS = SHORTCUT_KEY_SCHEMA.options.filter(
  (key) => !MACOS_UNSUPPORTED_KEYS.has(key),
);
export const WINDOWS_SHORTCUT_KEYS = SHORTCUT_KEY_SCHEMA.options.filter(
  (key) => !WINDOWS_UNSUPPORTED_KEYS.has(key),
);

/**
 * The global binding must include an anchor point that does not naturally appear in regular typing.
 * Otherwise, using just “Space”, “A”, or “A+B” will cause the system to continuously trigger the “oral input” function during normal user input.
 */
const GLOBAL_SHORTCUT_ANCHOR_KEYS = new Set<ShortcutKey>([
  'Fn',
  'Command',
  'LeftCommand',
  'RightCommand',
  'Windows',
  'LeftWindows',
  'RightWindows',
  'Shift',
  'LeftShift',
  'RightShift',
  'Control',
  'LeftControl',
  'RightControl',
  'Option',
  'LeftOption',
  'RightOption',
  'Alt',
  'LeftAlt',
  'RightAlt',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'F13',
  'F14',
  'F15',
  'F16',
  'F17',
  'F18',
  'F19',
  'F20',
]);

/**
 * The bare modifier keys are naturally prefixes to other shortcut keys: swallow them in case the next key might not arrive.
 * Normal operations such as copying and switching layouts will be input as regular commands. Fn is the only reserved key on macOS.
 * Single-key voice shortcut keys, with the right Alt key being the only one retained in Windows; other modifier keys must form a complete combination with at least one key.
 */
const BARE_MODIFIER_KEYS = new Set<ShortcutKey>([
  'Command',
  'LeftCommand',
  'RightCommand',
  'Windows',
  'LeftWindows',
  'RightWindows',
  'Shift',
  'LeftShift',
  'RightShift',
  'Control',
  'LeftControl',
  'RightControl',
  'Option',
  'LeftOption',
  'RightOption',
  'Alt',
  'LeftAlt',
  'RightAlt',
]);

const MACOS_RESERVED_BINDINGS: readonly ShortcutBinding[] = [
  ['Command', 'Space'],
  ['Command', 'Tab'],
  ['Command', 'Q'],
  ['Command', 'Option', 'Escape'],
  ['Control', 'Command', 'Q'],
];

function bindingsOverlap(left: ShortcutBinding, right: ShortcutBinding): boolean {
  const rightCandidates = expandShortcutBindingSides(right);
  return expandShortcutBindingSides(left).some((leftCandidate) =>
    rightCandidates.some(
      (rightCandidate) =>
        leftCandidate.length === rightCandidate.length &&
        leftCandidate.every((key) => rightCandidate.includes(key)),
    ),
  );
}

export function shortcutBindingSchemaForPlatform(
  platform: ShortcutPlatform,
  options: ShortcutPlatformValidationOptions = {},
): z.ZodType<ShortcutBinding> {
  const supported = new Set(platform === 'win32' ? WINDOWS_SHORTCUT_KEYS : MACOS_SHORTCUT_KEYS);
  return SHORTCUT_BINDING_SCHEMA.superRefine((binding, context) => {
    if (!binding.some((key) => GLOBAL_SHORTCUT_ANCHOR_KEYS.has(key))) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A global shortcut must include a modifier, Fn, or a function key',
        params: { shortcutReason: 'anchor' },
      });
    }
    binding.forEach((key, index) => {
      if (!supported.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index],
          message: `${key} is not supported on this platform`,
          params: { shortcutReason: 'unsupported' },
        });
      }
    });
    const allowedDevelopmentLeftCommand =
      platform === 'darwin' &&
      options.allowStandaloneLeftCommand === true &&
      binding.length === 1 &&
      binding[0] === 'LeftCommand';
    const allowedDevelopmentRightOption =
      platform === 'darwin' &&
      options.allowStandaloneRightOption === true &&
      binding.length === 1 &&
      binding[0] === 'RightOption';
    // The default Windows key is the right Alt key shortcut (WINDOWS_DEFAULT_VOICE_SHORTCUT), which is on the same level as the Fn key on macOS.
    const allowedWindowsRightAlt =
      platform === 'win32' && binding.length === 1 && binding[0] === 'RightAlt';
    if (
      binding.length === 1 &&
      BARE_MODIFIER_KEYS.has(binding[0]!) &&
      !allowedDevelopmentLeftCommand &&
      !allowedDevelopmentRightOption &&
      !allowedWindowsRightAlt
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A modifier alone cannot be used as a global shortcut',
        params: { shortcutReason: 'modifier' },
      });
    }
    if (platform === 'win32' && binding.some((key) => key.includes('Windows'))) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Shortcuts with the Windows key are reserved by the operating system',
        params: { shortcutReason: 'reserved' },
      });
    }
    if (platform === 'win32' && binding.includes('F12')) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'F12 is reserved by the system debugger',
        params: { shortcutReason: 'reserved' },
      });
    }
    if (
      platform === 'darwin' &&
      MACOS_RESERVED_BINDINGS.some((reserved) => bindingsOverlap(binding, reserved))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'This shortcut is reserved by macOS',
        params: { shortcutReason: 'reserved' },
      });
    }
  });
}

/**
 * Default binding. Fn is located in the lower left corner on macOS. When used separately, it does not generate text input.
 * Users can still change the binding to avoid system-level Fn/Globe settings such as "changing the input source".
 */
export const DEFAULT_VOICE_SHORTCUT: ShortcutBinding = ['Fn'];

/**
 * Right Alt Single Key: Located to the right of the space bar. The website's help and guidance recommend using this key as the default key for Windows.
 * The Helper ignores its own press and release events, so the target application will not enter the menu bar with just Alt pressed.
 * Cost: The keyboard layout where the right Alt is used as AltGr, resulting in the combination of left Ctrl + right Alt being treated as text input by the Helper.
 * Full passthrough, default binding does not trigger, users must modify the key.
 */
export const WINDOWS_DEFAULT_VOICE_SHORTCUT: ShortcutBinding = ['RightAlt'];

/**
 * Long-press prompt threshold (gestures unique product threshold).
 *
 * Click to confirm before releasing; hold to skip without entering any working state, only prompt.
 * "No need to long press, just tap to start recording". Take 600ms: The release of the natural tap is almost complete.
 * Fall within 350ms, a generous threshold ensures that slow presses are not misjudged, while accommodating users who want to hold the button to speak.
 * Tips can be seen in one breath. This is not a delay in audio transmission: the pre-record starts when the full binding is formed.
 */
export const SHORTCUT_HOLD_HINT_MS = 600;

/** Double-click interval upper limit, used for quick operations such as "double-click to cancel the previous result". */
export const SHORTCUT_DOUBLE_PRESS_MS = 400;

/**
 * Language-neutral writing of shortcut keys on keycaps.
 *
 * The key name is an identifier for verification purposes and is not suitable to be directly placed on the keycap. What users look for on the keyboard is «;».
 * Not 'Semicolon'. Therefore, all keys with the symbol printed on the keycap will be replaced with that symbol here.
 * "Left/Right" and "Number Keypad" are natural languages, presented only in a restrictive structure, and are written in the interface language by each end.
 * This package does not produce any user-visible language text.
 */
export type ShortcutKeyQualifier = 'left' | 'right' | 'keypad';

export interface ShortcutKeyDescription {
  /** Symbols or literals on keycaps: no text or language content. */
  readonly symbol: string;
  readonly qualifier: ShortcutKeyQualifier | null;
}

const KEY_SYMBOLS: Partial<Record<ShortcutKey, string>> = {
  Command: '⌘',
  Windows: '⊞',
  Shift: '⇧',
  Option: '⌥',
  Alt: 'Alt',
  Control: '⌃',
  Space: 'Space',
  Return: '↩',
  Tab: '⇥',
  Escape: '⎋',
  Delete: '⌫',
  ForwardDelete: '⌦',
  Left: '←',
  Right: '→',
  Up: '↑',
  Down: '↓',
  Home: '↖',
  End: '↘',
  PageUp: '⇞',
  PageDown: '⇟',
  Minus: '-',
  Equal: '=',
  LeftBracket: '[',
  RightBracket: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Grave: '`',
};

/** Unilateral modifier keys: Keycaps written outside the side direction. In Windows, the unilateral keycaps are marked as Win / Ctrl, not the common notation ⊞ / ⌃. */
const SIDED_KEYS: Partial<Record<ShortcutKey, ShortcutKeyDescription>> = {
  LeftCommand: { symbol: '⌘', qualifier: 'left' },
  RightCommand: { symbol: '⌘', qualifier: 'right' },
  LeftWindows: { symbol: 'Win', qualifier: 'left' },
  RightWindows: { symbol: 'Win', qualifier: 'right' },
  LeftShift: { symbol: 'Shift', qualifier: 'left' },
  RightShift: { symbol: 'Shift', qualifier: 'right' },
  LeftOption: { symbol: '⌥', qualifier: 'left' },
  RightOption: { symbol: '⌥', qualifier: 'right' },
  LeftAlt: { symbol: 'Alt', qualifier: 'left' },
  RightAlt: { symbol: 'Alt', qualifier: 'right' },
  LeftControl: { symbol: 'Ctrl', qualifier: 'left' },
  RightControl: { symbol: 'Ctrl', qualifier: 'right' },
};

const KEYPAD_SYMBOLS: Partial<Record<ShortcutKey, string>> = {
  KeypadDecimal: '.',
  KeypadPlus: '+',
  KeypadMinus: '-',
  KeypadMultiply: '*',
  KeypadDivide: '/',
  KeypadEquals: '=',
  KeypadEnter: '↩',
  KeypadClear: 'Clear',
};

/**
 * Keycap arrangement order: Modifier keys come first, main keys come after, and keys of the same category are arranged on the left.
 * Key matching is based on set comparison, and the order only affects display; the recorded order is the sequence of pressing, and cannot be directly displayed on the screen.
 */
const MODIFIER_DISPLAY_ORDER: readonly string[] = [
  'Fn',
  'Windows',
  'LeftWindows',
  'RightWindows',
  'Control',
  'LeftControl',
  'RightControl',
  'Option',
  'LeftOption',
  'RightOption',
  'Alt',
  'LeftAlt',
  'RightAlt',
  'Shift',
  'LeftShift',
  'RightShift',
  'Command',
  'LeftCommand',
  'RightCommand',
];

export function orderShortcutKeys<Key extends string>(keys: readonly Key[]): Key[] {
  const rank = (key: string): number => {
    const index = MODIFIER_DISPLAY_ORDER.indexOf(key);
    return index < 0 ? MODIFIER_DISPLAY_ORDER.length : index;
  };
  return keys
    .map((key, index) => ({ key, index }))
    .sort((a, b) => rank(a.key) - rank(b.key) || a.index - b.index)
    .map(({ key }) => key);
}

export function describeShortcutKey(key: ShortcutKey): ShortcutKeyDescription {
  const sided = SIDED_KEYS[key];
  if (sided) return sided;
  if (key.startsWith('Keypad')) {
    return { symbol: KEYPAD_SYMBOLS[key] ?? key.slice('Keypad'.length), qualifier: 'keypad' };
  }
  return { symbol: KEY_SYMBOLS[key] ?? key, qualifier: null };
}

/**
 * Physical key combinations that can be directly matched at the native layer on either side.
 * For example, `Command + Space` is expanded to two candidates: left and right Command.
 * `LeftCommand + RightCommand` It is originally designed to use two buttons simultaneously, and they will not be merged.
 */
export function expandShortcutBindingSides(binding: ShortcutBinding): ShortcutBinding[] {
  let expanded: ShortcutKey[][] = [[]];
  for (const key of binding) {
    const choices = SHORTCUT_SIDE_FAMILIES[key] ?? [key];
    expanded = expanded.flatMap((prefix) => choices.map((choice) => [...prefix, choice]));
  }
  return expanded as ShortcutBinding[];
}

export function shortcutBindingMatchesPressed(
  binding: ShortcutBinding,
  pressedKeys: readonly string[],
): boolean {
  const pressed = new Set(pressedKeys);
  if (pressed.size !== pressedKeys.length) return false;
  return expandShortcutBindingSides(binding).some(
    (candidate) => candidate.length === pressed.size && candidate.every((key) => pressed.has(key)),
  );
}

export function shortcutBindingHasPrefix(
  binding: ShortcutBinding,
  pressedKeys: readonly string[],
): boolean {
  const pressed = new Set(pressedKeys);
  if (pressed.size !== pressedKeys.length) return false;
  return expandShortcutBindingSides(binding).some(
    (candidate) =>
      pressed.size <= candidate.length &&
      [...pressed].every((key) => candidate.includes(key as ShortcutKey)),
  );
}

export function shortcutBindingAcceptsPhysicalKey(binding: ShortcutBinding, key: string): boolean {
  return expandShortcutBindingSides(binding).some((candidate) =>
    candidate.includes(key as ShortcutKey),
  );
}
