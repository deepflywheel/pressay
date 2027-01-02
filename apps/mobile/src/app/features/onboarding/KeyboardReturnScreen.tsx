import React, { useMemo } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View, Pressable } from 'react-native';
import { Spinner } from 'heroui-native';

import type { KeyboardVoiceSession } from '../../AppProvider';
import { Icon } from '../../../ui/Icon';
import { BrandMark, Heading, Screen } from '../../../ui/primitives';
import { useTheme, type Theme } from '../../../ui/theme';
import { Text, translate, useLocale } from '../../../ui/i18n';

export function KeyboardReturnScreen({
  session,
}: {
  session: KeyboardVoiceSession;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isRecording = session.phase === 'sustained';
  const isRefining = session.phase === 'refining';
  // Connecting the microphone to the text is just waiting for a result; the rest of the phases do not change, and changes cannot promise a result that will not come.
  const isWaiting = session.phase === 'preparing' || isRefining;

  const [expanded, setExpanded] = React.useState(false);
  const position = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    let active = true;
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(position, { toValue: -36, duration: 0, useNativeDriver: true }),
        Animated.timing(position, { toValue: 0, duration: 920, useNativeDriver: true }),
        Animated.delay(450),
      ]),
      { iterations: 2 },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (active && !reduced) animation.start();
    });
    return () => {
      active = false;
      animation.stop();
    };
  }, [position]);
  return (
    <Screen style={styles.screen} surface>
      <View style={styles.intro}>
        <BrandMark size={58} />
        <Heading align="center" style={styles.title}>
          {isRefining ? '正在整理文字' : 'mobile.keyboard_return.title'}
        </Heading>
        <View accessibilityLiveRegion="polite" accessible style={styles.status}>
          {isWaiting ? (
            <Spinner
              accessibilityElementsHidden
              color={theme.muted}
              importantForAccessibility="no-hide-descendants"
              size="sm"
            />
          ) : null}
          <Text localize={false} style={styles.statusText}>
            {translate(
              locale,
              isRefining
                ? 'mobile.keyboard_return.refining_direct_status'
                : isRecording
                  ? '麦克风已开启，回去后开始说话'
                  : isWaiting
                    ? '正在连接麦克风'
                    : '滑回原 App 继续',
            )}
          </Text>
        </View>
      </View>
      <View style={styles.options}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={({ pressed }) => [styles.disclosure, pressed && { opacity: 0.55 }]}
        >
          <Text style={styles.link}>mobile.keyboard_return.alternate</Text>
          <Icon
            name="chevron-right"
            style={{ transform: [{ rotate: expanded ? '-90deg' : '90deg' }] }}
            size={13}
            color={theme.foreground}
          />
        </Pressable>
        {expanded ? <Text style={styles.help}>mobile.keyboard_return.more</Text> : null}
      </View>
      <View style={{ flexGrow: 5 }} />
      <Text style={styles.guideTitle}>mobile.keyboard_return.swipe</Text>
      <Animated.View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.direction, { transform: [{ translateX: position }] }]}
      >
        {[0.16, 0.34, 0.56].map((opacity) => (
          <View key={opacity} style={[styles.trail, { opacity }]} />
        ))}
        <View style={styles.shaft} />
        <View style={styles.gestureHead} />
      </Animated.View>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingTop: 24, paddingBottom: 20, alignItems: 'center' },
    intro: { flexGrow: 4, justifyContent: 'flex-end', alignItems: 'center', paddingTop: 32 },
    title: { marginTop: 24, marginBottom: 10, fontSize: 30, lineHeight: 39, letterSpacing: -0.8 },
    status: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
    statusText: {
      flexShrink: 1,
      color: theme.muted,
      fontSize: 16,
      lineHeight: 24,
      textAlign: 'center',
    },
    // Reserve space for the disclosure so the heading and gesture stay anchored.
    options: { minHeight: 156, alignItems: 'center', paddingTop: 18 },
    disclosure: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: 22,
      backgroundColor: theme.background,
    },
    link: { color: theme.foreground, fontWeight: '500', fontSize: 14, flexShrink: 1 },
    help: {
      color: theme.muted,
      fontSize: 15,
      textAlign: 'center',
      lineHeight: 23,
      maxWidth: 290,
      marginTop: 14,
      paddingBottom: 20,
    },
    guideTitle: {
      fontSize: 17,
      lineHeight: 24,
      fontWeight: '600',
      textAlign: 'center',
      color: theme.foreground,
    },
    direction: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, marginTop: 10 },
    trail: { width: 4, height: 4, borderRadius: 2, backgroundColor: theme.foreground },
    shaft: { width: 58, height: 3, borderRadius: 2, backgroundColor: theme.foreground },
    gestureHead: {
      position: 'absolute',
      right: 1,
      width: 15,
      height: 15,
      borderTopWidth: 3,
      borderLeftWidth: 3,
      borderTopColor: theme.foreground,
      borderLeftColor: theme.foreground,
      transform: [{ rotate: '135deg' }],
    },
  });
