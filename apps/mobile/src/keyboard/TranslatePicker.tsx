import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  TRANSLATE_CANCEL_FONT,
  TRANSLATE_CANCEL_LABEL_OFFSET,
  TRANSLATE_CANCEL_TOP,
  TRANSLATE_PILL_FONT,
  TRANSLATE_PILL_LINE,
  TRANSLATE_TITLE_CENTER,
  VOICE_STATUS_FONT,
  VOICE_STATUS_HEIGHT,
  translatePills,
} from './geometry';
import { KText } from './KText';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';
import { translationPillLabel } from './translation-language-name';

export interface TranslatePickerProps {
  readonly languages: readonly string[];
  /** The language block where the finger is located; -1 indicates the cancel area. */
  readonly selected: number;
  readonly width: number;
  readonly height: number;
  readonly palette: KeyboardPalette;
  readonly strings: KeyboardStrings;
}

/**
 * Translation target selection, identical to Typeless: Hide the entire keyboard.
 * At the top line, there is "Slide Up Translation", followed by a language block arranged in a curve. Below that is a whole section labeled "Release Cancel".
 * It does not accept touch itself: the fingers slide over the capsule, and the touch flow always belongs to the capsule. Hits are determined by the root with the same geometric rules.
 */
export function TranslatePicker({
  languages,
  selected,
  width,
  height,
  palette,
  strings,
}: TranslatePickerProps): React.JSX.Element {
  const pills = translatePills(width, languages.length);
  const diameter = width * 2;
  return (
    <View
      pointerEvents="none"
      accessibilityViewIsModal
      style={[styles.root, { width, height, backgroundColor: palette.panel }]}
    >
      <View
        style={[styles.title, { top: TRANSLATE_TITLE_CENTER - VOICE_STATUS_HEIGHT / 2, width }]}
      >
        <KText numberOfLines={1} style={[styles.titleText, { color: palette.caption }]}>
          {strings.swipeToTranslate}
        </KText>
      </View>
      {/* Cancel zone first drawing: The corners that sink on both sides of the language block are pressed on it. */}
      <View
        style={[
          styles.cancel,
          {
            top: TRANSLATE_CANCEL_TOP,
            left: (width - diameter) / 2,
            width: diameter,
            height: diameter,
            borderRadius: diameter / 2,
            backgroundColor: selected < 0 ? palette.actionKeyPressed : palette.actionKey,
          },
        ]}
      >
        <KText
          numberOfLines={1}
          style={[
            styles.cancelText,
            { color: palette.foreground, marginTop: TRANSLATE_CANCEL_LABEL_OFFSET },
          ]}
        >
          {strings.releaseToCancel}
        </KText>
      </View>
      {pills.map((pill, index) => {
        const active = index === selected;
        const code = languages[index] ?? '';
        return (
          <View
            key={code}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={[
              styles.pill,
              {
                left: pill.left,
                top: pill.top,
                width: pill.width,
                height: pill.height,
                borderRadius: pill.height / 2,
                // Select to set the foreground color to solid black. The text will have two appearances: light and dark, both of which will contrast with the unselected keycaps. (On actual device, the dark appearance will have a lower floating background color than the keycaps.)
                backgroundColor: active ? palette.foreground : palette.key,
                transform: [{ rotate: `${pill.tiltDeg}deg` }],
              },
            ]}
          >
            <KText
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              numberOfLines={2}
              style={[styles.pillText, { color: active ? palette.panel : palette.foreground }]}
            >
              {translationPillLabel(code, pills.length)}
            </KText>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', left: 0, top: 0, overflow: 'hidden' },
  title: {
    position: 'absolute',
    left: 0,
    height: VOICE_STATUS_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleText: { fontSize: VOICE_STATUS_FONT, lineHeight: VOICE_STATUS_HEIGHT },
  cancel: { position: 'absolute', alignItems: 'center' },
  cancelText: { fontSize: TRANSLATE_CANCEL_FONT, lineHeight: TRANSLATE_PILL_LINE },
  pill: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  pillText: { fontSize: TRANSLATE_PILL_FONT, lineHeight: TRANSLATE_PILL_LINE, textAlign: 'center' },
});
