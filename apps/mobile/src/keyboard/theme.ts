import { darkTheme, lightTheme, withAlpha, type Theme } from '../ui/theme';

const KEYBOARD_DISABLED_OPACITY = 0.5;

/** UIKit paints the keyboard material. A fully transparent RN view would lose swipe starts. */
export const IOS_TOUCHABLE_CLEAR = 'rgba(128,128,128,0.02)';

export interface KeyboardPalette {
  readonly background: string;
  /** Opaque keyboard material for full-surface overlays and reverse text. */
  readonly panel: string;
  readonly key: string;
  readonly keyPressed: string;
  readonly modifier: string;
  readonly foreground: string;
  readonly muted: string;
  readonly faint: string;
  readonly returnFill: string;
  readonly returnInk: string;
  readonly switcherTrack: string;
  readonly focus: string;
  readonly float: string;
  readonly floatForeground: string;
  /** Light halo outside the recording circle: 5% of the foreground color (same as Typeless). */
  readonly glow: string;
  /** Thin progress strip beneath the refining label. */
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

// Only keyboard chrome is platform material. Brand and machine states use the app theme.
const MATERIAL = {
  light: {
    androidBackground: '#D5D8DF',
    key: '#FFFFFF',
    keyPressed: '#C3C7CF',
    modifier: '#B5BAC3',
    track: '#C3C7CF',
  },
  dark: {
    androidBackground: '#222328',
    key: '#46474F',
    keyPressed: '#676973',
    modifier: '#33353C',
    track: '#303137',
  },
} as const;

function build(
  theme: Theme,
  appearance: 'light' | 'dark',
  platform: 'ios' | 'android',
): KeyboardPalette {
  const material = MATERIAL[appearance];
  return {
    background: platform === 'android' ? material.androidBackground : IOS_TOUCHABLE_CLEAR,
    panel: material.androidBackground,
    key: material.key,
    keyPressed: material.keyPressed,
    modifier: material.modifier,
    foreground: theme.foreground,
    muted: theme.muted,
    faint: withAlpha(theme.muted, KEYBOARD_DISABLED_OPACITY),
    // The Enter key is the only active key on the keyboard: HeroUI primary (highlighted with a blue background and snow-white text).
    returnFill: theme.accent,
    returnInk: theme.accentForeground,
    switcherTrack: material.track,
    focus: theme.accent,
    float: theme.float,
    floatForeground: theme.floatForeground,
    glow: withAlpha(theme.foreground, 0.05),
    refiningBand: theme.floatForeground,
    selection: withAlpha(theme.accent, appearance === 'dark' ? 0.32 : 0.16),
    divider: withAlpha(theme.foreground, 0.08),
    // The state color on the floating surface has the same value in brightness.
    success: theme.floatSuccess,
    warning: theme.floatWarning,
    danger: theme.floatDanger,
    floatShadow: theme.floatShadow,
    veil: withAlpha(material.androidBackground, 0.74),
  };
}

export function keyboardPalette(
  appearance: 'light' | 'dark',
  platform: 'ios' | 'android',
): KeyboardPalette {
  return build(appearance === 'dark' ? darkTheme : lightTheme, appearance, platform);
}
