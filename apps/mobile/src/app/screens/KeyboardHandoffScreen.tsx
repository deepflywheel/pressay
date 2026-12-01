import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useTheme } from '../../ui/theme';

/**
 * Brand page when keyboard jumps: Isomorphic to the native launch screen `LaunchScreen.storyboard`—
 * Discord page background color, centered 82pt logo, with a 28pt high text label at 16pt below the logo, and the logo center is 36pt higher than the screen center.
 * During the cold start, it's not noticeable to switch from the startup screen to this screen. Once the return journey is initiated, this screen is the only one that users see.
 *
 * The word mark is the same curved contour in the resource directory that combines the label layer (`LaunchWordmark`), generated from the icon generation chain by cutting from wordmark.svg.
 * Do not spell "Pressay" using the system font (brand/logo/「consumption」).
 * Both the native and JS components follow the system appearance, with the background and text colors set to Discord's background and foreground, respectively.
 */
export function KeyboardHandoffScreen(): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <View style={styles.lockup}>
        <Image
          accessibilityIgnoresInvertColors
          source={{ uri: 'LaunchMark' }}
          style={styles.mark}
        />
        <Image
          accessibilityIgnoresInvertColors
          accessibilityLabel="Pressay"
          resizeMode="contain"
          source={{ uri: 'LaunchWordmark' }}
          style={[styles.wordmark, { tintColor: theme.foreground }]}
        />
      </View>
    </View>
  );
}

const MARK_SIZE = 82;
const NAME_GAP = 16;
const NAME_HEIGHT = 28;
/** The bounding box of the character resources is 182.57 × 45.01 (generate-app-icons.mjs), with the width rounded to the nearest integer, which matches the value of 114 in the storyboard. */
const NAME_WIDTH = 114;
// The startup screen positions the logo center 36pt above the center of the screen. When the entire group is centered, the logo center is only (16 + 28) / 2 = 22pt high. The difference of 14pt should be compensated.
const LOCKUP_OFFSET = -(36 - (NAME_GAP + NAME_HEIGHT) / 2);

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  lockup: { alignItems: 'center', transform: [{ translateY: LOCKUP_OFFSET }] },
  mark: { width: MARK_SIZE, height: MARK_SIZE },
  wordmark: { marginTop: NAME_GAP, width: NAME_WIDTH, height: NAME_HEIGHT },
});
