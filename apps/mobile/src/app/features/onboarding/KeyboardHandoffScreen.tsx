import React from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';
import { WORDMARK_ASPECT } from '../../../assets/brand';
import { BrandMark, Wordmark } from '../../../ui/primitives';
import { useTheme } from '../../../ui/theme';

/** Match LaunchScreen.storyboard during the iOS keyboard round trip, including dark mode. */
export function KeyboardHandoffScreen(): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <View style={styles.lockup}>
        {Platform.OS === 'ios' ? (
          <>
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
          </>
        ) : (
          <>
            <BrandMark size={MARK_SIZE} />
            <View style={{ marginTop: NAME_GAP }}>
              <Wordmark height={NAME_HEIGHT} />
            </View>
          </>
        )}
      </View>
    </View>
  );
}

const MARK_SIZE = 82;
const NAME_GAP = 16;
const NAME_HEIGHT = 28;
const NAME_WIDTH = Math.round(NAME_HEIGHT * WORDMARK_ASPECT);
// The startup screen positions the logo center 36pt above the center of the screen. When the entire group is centered, the logo center is only (16 + 28) / 2 = 22pt high. The difference of 14pt should be compensated.
const LOCKUP_OFFSET = -(36 - (NAME_GAP + NAME_HEIGHT) / 2);

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  lockup: { alignItems: 'center', transform: [{ translateY: LOCKUP_OFFSET }] },
  mark: { width: MARK_SIZE, height: MARK_SIZE },
  wordmark: { marginTop: NAME_GAP, width: NAME_WIDTH, height: NAME_HEIGHT },
});
