import React, { useMemo } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View, Pressable } from 'react-native';
import { Spinner } from 'heroui-native';

import type { KeyboardVoiceSession } from '../AppProvider';
import { Icon } from '../../ui/Icon';
import { BrandMark, Heading, Screen, Wordmark } from '../../ui/primitives';
import { useTheme, type Theme } from '../../ui/theme';
import { Text, translate, useLocale } from '../../ui/i18n';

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
        Animated.timing(position, { toValue: 29, duration: 850, useNativeDriver: true }),
        Animated.delay(250),
        Animated.timing(position, { toValue: 0, duration: 0, useNativeDriver: true }),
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
    <Screen style={styles.screen}>
      <BrandMark size={49} />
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
      <View style={styles.center}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.phone}
        >
          <Wordmark height={22} />
          <View style={styles.gesture}>
            <Animated.View style={[styles.arrow, { transform: [{ translateX: position }] }]}>
              <View style={styles.gestureHead} />
            </Animated.View>
            <View style={styles.homeIndicator} />
          </View>
        </View>
        <Text style={styles.guideTitle}>mobile.keyboard_return.swipe</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.disclosure}
        >
          <Text style={styles.link}>mobile.keyboard_return.alternate</Text>
          <Icon
            name="chevron-right"
            style={{ transform: [{ rotate: expanded ? '-90deg' : '90deg' }] }}
            size={14}
            color={theme.accent}
          />
        </Pressable>
        {expanded ? (
          <View>
            <Text style={styles.help}>mobile.keyboard_return.more</Text>
            <Text style={styles.help}>点按开始连续口述，再次点按停止。</Text>
          </View>
        ) : null}
      </View>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingTop: 35, paddingBottom: 20, alignItems: 'center' },
    title: { marginTop: 20, marginBottom: 9, fontSize: 28, lineHeight: 36, letterSpacing: -0.7 },
    status: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
    statusText: {
      flexShrink: 1,
      color: theme.muted,
      fontSize: 16,
      textAlign: 'center',
      lineHeight: 24,
    },
    center: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 28,
    },
    phone: {
      width: 166,
      height: 300,
      backgroundColor: theme.surface,
      borderWidth: 5,
      borderColor: theme.foreground,
      borderRadius: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    gesture: { position: 'absolute', bottom: 6, alignItems: 'center' },
    homeIndicator: { width: 72, height: 4, borderRadius: 2, backgroundColor: theme.foreground },
    arrow: {
      width: 34,
      height: 4,
      borderRadius: 2,
      marginBottom: 21,
      backgroundColor: theme.accent,
      justifyContent: 'center',
    },
    gestureHead: {
      width: 20,
      height: 20,
      borderTopWidth: 4,
      borderLeftWidth: 4,
      borderTopColor: theme.accent,
      borderLeftColor: theme.accent,
      transform: [{ rotate: '135deg' }],
      alignSelf: 'flex-end',
      marginRight: 3,
    },
    guideTitle: {
      marginTop: 29,
      fontSize: 17,
      lineHeight: 24,
      fontWeight: '600',
      textAlign: 'center',
      color: theme.foreground,
    },
    disclosure: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 44,
      paddingHorizontal: 14,
    },
    link: { color: theme.accent, fontWeight: '500', fontSize: 15 },
    help: { color: theme.muted, fontSize: 14, textAlign: 'center', lineHeight: 22 },
  });
