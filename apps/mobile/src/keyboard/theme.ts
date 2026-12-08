import { darkTheme, lightTheme, withAlpha, type Theme } from '../ui/theme';

const KEYBOARD_DISABLED_OPACITY = 0.5;

/**
 * Keyboard color scheme.
 *
 * Two categories, with different sources:
 * - Brand and Machine State: Background color, floating surface, status color, and emphasis blue are all set to the default settings of HeroUI Discord.
 * - System Material: The keyboard bottom and keycaps should resemble the host system keyboard. They do not belong to any brand color. The values should be aligned with Typeless and only appear in this document.
 * The keyboard background in iOS is provided by the system material (the native system only applies the material background to third-party keyboards), while the root view in RN is transparent.
 */
/** A transparent background that can catch touch (iOS keyboard extension). */
export const IOS_TOUCHABLE_CLEAR = 'rgba(128,128,128,0.02)';

export interface KeyboardPalette {
  readonly background: string;
  /** Transparent background for overlay panels (candidate expansion): The root view of iOS is transparent, and the panel must have a background similar to the system keyboard. */
  readonly panel: string;
  readonly key: string;
  readonly keyPressed: string;
  /** Voice-based circular action keys (⌫, @, ×) and return press: translucent gray, values aligned with Typeless. */
  readonly actionKey: string;
  readonly actionKeyPressed: string;
  readonly returnPressed: string;
  readonly foreground: string;
  readonly muted: string;
  readonly faint: string;
  readonly returnFill: string;
  readonly returnInk: string;
  readonly switcherTrack: string;
  readonly focus: string;
  readonly float: string;
  readonly floatForeground: string;
  /** Voice interface title line, recording prompt, and action key icons: 75% foreground color (same as Typeless). */
  readonly caption: string;
  /** Light halo outside the recording circle: 5% of the foreground color (same as Typeless). */
  readonly glow: string;
  /** Progress bar for organizing capsules: 25% of the floating surface color (same as Typeless). */
  readonly refiningBand: string;
  /** Edit layout: the material preview is marked like a text selection, and two hairlines frame it (same as Typeless). */
  readonly selection: string;
  readonly divider: string;
  readonly success: string;
  readonly warning: string;
  readonly danger: string;
  readonly floatShadow: string;
  /** The tutorial overlay uses a translucent layer in the keyboard material color, approximating the Typeless blur overlay. */
  readonly veil: string;
}

const MATERIAL = {
  light: {
    androidBackground: '#F1F1F1',
    iosPanel: '#CFD2D8',
    key: '#FFFFFF',
    keyPressed: '#DCDCDF',
    actionKey: 'rgba(119,119,119,0.1)',
    actionKeyPressed: 'rgba(119,119,119,0.3)',
    returnPressed: 'rgba(119,119,119,0.3)',
  },
  dark: {
    androidBackground: '#323232',
    iosPanel: '#2B2B2D',
    key: 'rgba(119,119,119,0.4)',
    keyPressed: 'rgba(160,160,160,0.55)',
    actionKey: 'rgba(119,119,119,0.2)',
    actionKeyPressed: 'rgba(119,119,119,0.3)',
    returnPressed: 'rgba(119,119,119,0.1)',
  },
} as const;

function build(
  theme: Theme,
  appearance: 'light' | 'dark',
  platform: 'ios' | 'android',
): KeyboardPalette {
  const material = MATERIAL[appearance];
  return {
    // iOS allows the system keyboard to be translucent, but not completely transparent: areas that are completely translucent in the keyboard extension do not respond to touch.
    // Starting from the blank space, the horizontal slide cannot reach the surface. Apply a layer of invisible base.
    background: platform === 'android' ? material.androidBackground : IOS_TOUCHABLE_CLEAR,
    panel: platform === 'android' ? material.androidBackground : material.iosPanel,
    key: material.key,
    keyPressed: material.keyPressed,
    actionKey: material.actionKey,
    actionKeyPressed: material.actionKeyPressed,
    returnPressed: material.returnPressed,
    foreground: theme.foreground,
    muted: theme.muted,
    faint: withAlpha(theme.muted, KEYBOARD_DISABLED_OPACITY),
    // The Enter key is the only active key on the keyboard: HeroUI primary (highlighted with a blue background and snow-white text).
    returnFill: theme.accent,
    returnInk: theme.accentForeground,
    switcherTrack: withAlpha(theme.foreground, appearance === 'dark' ? 0.15 : 0.07),
    focus: theme.accent,
    float: theme.float,
    floatForeground: theme.floatForeground,
    caption: withAlpha(theme.foreground, 0.75),
    glow: withAlpha(theme.foreground, 0.05),
    refiningBand: withAlpha(theme.floatForeground, 0.25),
    selection: withAlpha(theme.accent, appearance === 'dark' ? 0.32 : 0.16),
    divider: withAlpha(theme.foreground, 0.08),
    // The state color on the floating surface has the same value in brightness.
    success: theme.floatSuccess,
    warning: theme.floatWarning,
    danger: theme.floatDanger,
    floatShadow: theme.floatShadow,
    veil: withAlpha(platform === 'android' ? material.androidBackground : material.iosPanel, 0.88),
  };
}

export function keyboardPalette(
  appearance: 'light' | 'dark',
  platform: 'ios' | 'android',
): KeyboardPalette {
  return build(appearance === 'dark' ? darkTheme : lightTheme, appearance, platform);
}
