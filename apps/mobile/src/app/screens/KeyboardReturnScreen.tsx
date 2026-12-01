import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Spinner } from 'heroui-native';

import type { KeyboardVoiceSession } from '../AppProvider';
import { Card, Heading, Screen, Wordmark } from '../../ui/primitives';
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

  return (
    <Screen style={styles.screen}>
      <Wordmark height={32} />

      <View style={styles.heading}>
        <Heading align="center">{isRefining ? '正在整理文字' : '滑回原 App 继续'}</Heading>
        <Text style={styles.description}>
          {isRefining
            ? 'mobile.keyboard_return.refining_direct_body'
            : '麦克风已由 Pressay 开启。现在从屏幕底部横向滑动，回到刚才的 App。'}
        </Text>
      </View>

      <Card style={styles.guideCard}>
        <View style={styles.phone}>
          <View style={styles.island} />
          <View style={styles.previousApp}>
            <Text style={styles.previousLabel}>原 App</Text>
            <View style={styles.inputLine} />
            <View style={styles.inputLineShort} />
          </View>
          <View style={styles.pressayApp}>
            <Wordmark height={24} />
          </View>
          <View style={styles.homeIndicator} />
          {/* The system gesture is to slide right along the bottom bar: the arrow is centered with the bar, pointing to the right. */}
          <View style={styles.gesture}>
            <View style={styles.gestureShaft} />
            <View style={styles.gestureHead} />
          </View>
        </View>
        <Heading style={styles.guideTitle} type="h5">
          从底部边缘横向滑动
        </Heading>
        <Text style={styles.guideText}>也可以打开 App 切换器，再点回刚才的 App。</Text>
      </Card>

      {/*
       * Connecting the microphone with organizing text is an independent wait: follow the official loading prompts to select a muted color for `sm` HeroUI Spinner with a short status message.
       * The microphone is on, not waiting, just leaving that short status.
       * Connecting the microphone and organizing are both oral machine activities. The circular motion does not emphasize the blue color; no colored dots are displayed, as the dots would be interpreted as recording instructions.
       * There is a short status next to the loop, hidden from screen readers. Only that one sentence is readable.
       */}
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
      <Text style={styles.footnote}>点按开始连续口述，再次点按停止。</Text>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingTop: 18, paddingBottom: 28 },
    heading: { marginTop: 38, alignItems: 'center' },
    description: {
      fontSize: 16,
      lineHeight: 24,
      color: theme.muted,
      textAlign: 'center',
      marginTop: 10,
      maxWidth: 340,
    },
    guideCard: { marginTop: 28, padding: 24, alignItems: 'center' },
    phone: {
      width: 190,
      height: 260,
      borderRadius: 34,
      borderWidth: 5,
      borderColor: theme.foreground,
      backgroundColor: theme.surfaceSecondary,
      overflow: 'hidden',
    },
    island: {
      position: 'absolute',
      top: 10,
      alignSelf: 'center',
      width: 74,
      height: 21,
      borderRadius: 11,
      backgroundColor: theme.foreground,
      zIndex: 2,
    },
    previousApp: {
      position: 'absolute',
      left: -130,
      top: 0,
      width: 180,
      height: 250,
      // The original app only serves as a placeholder for the host: neutral `default` color, without decorative status indicators.
      backgroundColor: theme.default,
      paddingTop: 58,
      paddingLeft: 18,
    },
    previousLabel: { fontSize: 15, fontWeight: '600', color: theme.foreground },
    inputLine: {
      height: 8,
      width: 92,
      borderRadius: 4,
      backgroundColor: theme.border,
      marginTop: 16,
    },
    inputLineShort: {
      height: 8,
      width: 64,
      borderRadius: 4,
      backgroundColor: theme.border,
      marginTop: 8,
    },
    pressayApp: {
      position: 'absolute',
      left: 50,
      top: 0,
      width: 140,
      height: 250,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surface,
    },
    homeIndicator: {
      position: 'absolute',
      bottom: 8,
      alignSelf: 'center',
      width: 68,
      height: 5,
      borderRadius: 3,
      backgroundColor: theme.foreground,
    },
    gesture: {
      position: 'absolute',
      bottom: 22,
      alignSelf: 'center',
      width: 80,
      flexDirection: 'row',
      alignItems: 'center',
    },
    gestureShaft: { flex: 1, height: 4, borderRadius: 2, backgroundColor: theme.accent },
    gestureHead: {
      width: 0,
      height: 0,
      borderTopWidth: 7,
      borderBottomWidth: 7,
      borderLeftWidth: 11,
      borderTopColor: 'transparent',
      borderBottomColor: 'transparent',
      borderLeftColor: theme.accent,
    },
    guideTitle: { marginTop: 20 },
    guideText: { fontSize: 13, color: theme.muted, textAlign: 'center', marginTop: 7 },
    status: {
      marginTop: 20,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    statusText: { fontSize: 14, lineHeight: 20, color: theme.muted },
    footnote: { fontSize: 12, color: theme.muted, textAlign: 'center', marginTop: 12 },
  });
