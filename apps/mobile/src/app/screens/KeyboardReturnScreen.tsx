import React, { useMemo } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View, Pressable } from 'react-native';
import { Spinner } from 'heroui-native';

import type { KeyboardVoiceSession } from '../AppProvider';
import { Icon } from '../../ui/Icon';
import { SoundBars } from '../../ui/SoundBars';
import { Heading, Screen, Wordmark } from '../../ui/primitives';
import { useTheme, withAlpha, type Theme } from '../../ui/theme';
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
        Animated.timing(position, { toValue: 122, duration: 850, useNativeDriver: true }),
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
      <Wordmark height={24} />
      <View style={styles.center}>
        <View style={styles.signature}>
          <SoundBars scale={2.4} />
          <View style={styles.mic}>
            <View style={styles.micCore}>
              <Icon name="mic" color={theme.accentForeground} size={34} />
            </View>
          </View>
          <SoundBars scale={2.4} />
        </View>
        <Heading align="center">
          {isRefining ? '正在整理文字' : 'mobile.keyboard_return.title'}
        </Heading>
        {isRefining ? (
          <Text style={styles.statusText}>mobile.keyboard_return.refining_direct_body</Text>
        ) : null}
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
                  : '正在连接麦克风',
            )}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.disclosure}
        >
          <Text style={styles.help}>mobile.keyboard_return.alternate</Text>
          <Icon
            name="chevron-right"
            style={{ transform: [{ rotate: expanded ? '-90deg' : '90deg' }] }}
            size={14}
            color={theme.muted}
          />
        </Pressable>
        {expanded ? (
          <View>
            <Text style={styles.help}>也可以打开 App 切换器，再点回刚才的 App。</Text>
            <Text style={styles.help}>点按开始连续口述，再次点按停止。</Text>
          </View>
        ) : null}
      </View>
      <View
        accessible
        accessibilityLabel={translate(locale, '滑回原 App 继续')}
        style={styles.hint}
      >
        <Text style={styles.guideTitle}>mobile.keyboard_return.swipe</Text>
        <View style={styles.gesture}>
          <Animated.View style={[styles.finger, { transform: [{ translateX: position }] }]}>
            <View style={styles.touchPoint} />
          </Animated.View>
          <View style={styles.gestureHead} />
        </View>
      </View>
    </Screen>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingTop: 12, paddingBottom: 20, alignItems: 'center' },
    center: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 36,
      paddingBottom: 74,
    },
    signature: { flexDirection: 'row', gap: 14, alignItems: 'center', marginBottom: 28 },
    mic: {
      width: 88,
      height: 88,
      borderRadius: 44,
      backgroundColor: withAlpha(theme.accent, 0.15),
      alignItems: 'center',
      justifyContent: 'center',
    },
    micCore: {
      width: 72,
      height: 72,
      borderRadius: 36,
      backgroundColor: theme.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    status: {
      marginTop: 12,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 8,
    },
    statusText: { color: theme.muted, fontSize: 16, textAlign: 'center', lineHeight: 24 },
    disclosure: { flexDirection: 'row', alignItems: 'center', gap: 5, padding: 14, marginTop: 12 },
    help: { color: theme.muted, fontSize: 14, textAlign: 'center', lineHeight: 22 },
    hint: { alignItems: 'center', gap: 26 },
    guideTitle: { fontSize: 18, fontWeight: '600', color: theme.foreground },
    gesture: { width: 136, height: 2, backgroundColor: theme.accent, justifyContent: 'center' },
    gestureHead: {
      width: 14,
      height: 14,
      borderTopWidth: 2,
      borderLeftWidth: 2,
      borderTopColor: theme.accent,
      borderLeftColor: theme.accent,
      transform: [{ rotate: '135deg' }],
      alignSelf: 'flex-end',
    },
    finger: {
      position: 'absolute',
      left: -10,
      borderRadius: 13,
      width: 26,
      height: 26,
      backgroundColor: withAlpha(theme.accent, 0.15),
      alignItems: 'center',
      justifyContent: 'center',
    },
    touchPoint: {
      width: 12,
      height: 12,
      borderRadius: 6,
      backgroundColor: theme.accent,
    },
  });
