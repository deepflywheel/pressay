/* eslint-disable @typescript-eslint/no-require-imports -- RN static images can only be included in the bundle through require. */
import React from 'react';
import { Image, type ImageStyle, type StyleProp } from 'react-native';
import { WORDMARK_HEIGHT, WORDMARK_WIDTH } from './geometry';

/**
 * Keyboard Icon: A single PNG file with identical icons on both ends, generated from icons/*.svg, colored according to the theme `tintColor`.
 * No longer using SF Symbols and Android vector graphics separately.
 */
const SOURCES = {
  backspace: require('./icons/backspace.png'),
  'backspace-filled': require('./icons/backspace-filled.png'),
  capslock: require('./icons/capslock.png'),
  'chevron-down': require('./icons/chevron-down.png'),
  'chevron-up': require('./icons/chevron-up.png'),
  close: require('./icons/close.png'),
  globe: require('./icons/globe.png'),
  hand: require('./icons/hand.png'),
  mic: require('./icons/mic.png'),
  info: require('./icons/info.png'),
  'circle-alert': require('./icons/circle-alert.png'),
  'mic-outline': require('./icons/mic-outline.png'),
  plus: require('./icons/plus.png'),
  shift: require('./icons/shift.png'),
  undo: require('./icons/undo.png'),
  'shift-filled': require('./icons/shift-filled.png'),
  waveform: require('./icons/waveform.png'),
  write: require('./icons/write.png'),
} as const;

export type IconName = keyof typeof SOURCES;

export function Icon({
  name,
  color,
  size = 24,
  style,
}: {
  name: IconName;
  color: string;
  size?: number;
  style?: StyleProp<ImageStyle>;
}): React.JSX.Element {
  return (
    <Image
      source={SOURCES[name]}
      style={[{ width: size, height: size, tintColor: color }, style]}
    />
  );
}

/** Topbar Banner: Brand horizontal combination markers are rasterized as is, only ink-colored, without using the system font for additional formatting. */
export function Wordmark({ color }: { color: string }): React.JSX.Element {
  return (
    <Image
      source={require('./icons/wordmark.png')}
      style={{ width: WORDMARK_WIDTH, height: WORDMARK_HEIGHT, tintColor: color }}
      accessibilityLabel="Pressay"
    />
  );
}
