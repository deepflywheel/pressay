import React from 'react';
import { Text, type TextProps } from 'react-native';

/**
 * All text in the keyboard: Turn off system font scaling—the geometry of keycaps and the top bar is fixed.
 * Enlarging the font size following the system's guidelines will cause the text to overflow the keycap.
 *
 * Not related to Android: `includeFontPadding` - On systems from Samsung and other manufacturers, disabling this will make the line boxes appear even smaller than the characters themselves.
 * The extended strokes of g, j, p, q, y have their bottom parts cut off (as seen on the actual device).
 */
export function KText(props: TextProps): React.JSX.Element {
  return <Text allowFontScaling={false} {...props} />;
}
