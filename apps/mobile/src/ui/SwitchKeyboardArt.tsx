import React from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from './i18n';
import { Dim, GuideFrame, useGuidePalette } from './permission-guide/parts';

/**
 * Schematic diagram of switching to Pressay: The system input method selection box on the lower half of the phone screen, with Pressay selected.
 * The same outer frame and color values as the permission page demo.
 * Drawn by code using HeroUI semantic colors, following the system's depth, no longer distributed with bitmap images; the image contains only the brand name, used in three languages.
 * The coordinates are 312 × 300, converted to the size of the mobile phone's inner screen (the inner screen origin is inside the outer frame 11, and on the canvas, it corresponds to an inner screen y=49).
 */
const ART_HEIGHT = 300;
const SHEET = { left: 22, top: 64, width: 202, height: 218 };
const ROW_TOPS = [40, 82, 124, 166] as const;
const SELECTED = 1;
const PLACEHOLDER_WIDTHS = [92, 0, 76, 104] as const;

export function SwitchKeyboardArt(): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <GuideFrame height={ART_HEIGHT} label="Pressay">
      <Dim opacity={1} />
      <View style={[styles.sheet, { backgroundColor: palette.sheet }]}>
        <View style={[styles.titleBar, { backgroundColor: palette.tile }]} />
        {ROW_TOPS.map((top, index) => {
          const selected = index === SELECTED;
          return (
            <View
              key={top}
              style={[styles.row, { top }, selected && { backgroundColor: palette.pressed }]}
            >
              {selected ? (
                <View
                  style={[styles.radio, styles.radioOn, { backgroundColor: palette.foreground }]}
                >
                  <View style={[styles.radioDot, { backgroundColor: palette.sheet }]} />
                </View>
              ) : (
                <View style={[styles.radio, { borderColor: palette.faint }]} />
              )}
              {/* The system input method selection box has only a single-choice circle and a name, without an app icon: Only the brand name appears in the diagram. */}
              {selected ? (
                <Text
                  allowFontScaling={false}
                  localize={false}
                  style={[styles.name, { color: palette.foreground }]}
                >
                  Pressay
                </Text>
              ) : (
                <View
                  style={[
                    styles.placeholder,
                    { width: PLACEHOLDER_WIDTHS[index], backgroundColor: palette.tile },
                  ]}
                />
              )}
            </View>
          );
        })}
      </View>
      <View style={[styles.homeIndicator, { backgroundColor: palette.knob }]} />
    </GuideFrame>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    left: SHEET.left,
    top: SHEET.top,
    width: SHEET.width,
    height: SHEET.height,
    borderRadius: 24,
    overflow: 'hidden',
  },
  titleBar: { position: 'absolute', left: 22, top: 16, width: 108, height: 10, borderRadius: 5 },
  row: {
    position: 'absolute',
    left: 10,
    width: SHEET.width - 20,
    height: 42,
    borderRadius: 21,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    gap: 12,
  },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2 },
  radioOn: { borderWidth: 0, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 7, height: 7, borderRadius: 4 },
  placeholder: { height: 8, borderRadius: 4 },
  name: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  homeIndicator: {
    position: 'absolute',
    left: 77,
    top: 316,
    width: 92,
    height: 5,
    borderRadius: 3,
    opacity: 0.75,
  },
});
