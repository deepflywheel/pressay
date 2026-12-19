import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Button as HeroButton, PressableFeedback, useThemeColor } from 'heroui-native';

import { Icon, type IconName } from './Icon';
import { translate, useLocale } from './i18n';
import { useTheme, type Theme } from './theme';

export interface SwipeAction {
  key: string;
  label: string;
  icon: IconName;
  /** Primary for copy, danger-soft for destructive actions and tertiary for the rest. */
  emphasis?: 'accent' | 'danger';
  /** Click this to keep the lines open (e.g., "More": the lines do not retract during the menu opening and after closing); closes automatically after clicking. */
  keepOpen?: boolean;
  onPress(): void;
}

/**
 * The rebound on Android is driven by JS: During native rendering, the displacement value on the JS side does not update with the animation, and the React re-rendering still submits the old displacement.
 * The lines will be re-arranged to a more spacious position; when driven by JS, both sides will always have the same value. iOS does not have this issue, so the native driver is retained.
 */
const NATIVE_DRIVER = Platform.OS !== 'android';

const ACTION_GAP = 5;
const TRAY_INSET = 8;
/** A lateral displacement exceeding this value, and significantly larger than the vertical one, is recognized as a lateral slide; otherwise, it is given to list scrolling and point tapping. */
const CLAIM_DISTANCE = 10;

/**
 * Swipe left to reveal the ending action.
 *
 * Only one line can be opened at a time: Opening and closing are controlled by the parent level (`open` / `onOpenChange`). Opening a new line means closing the old one.
 * During horizontal scrolling, `onSwipingChange` locks the parent level to prevent vertical scrolling—iOS's native scrolling starts immediately.
 * Cancel the JS gesture; it can only be turned off from the outside. Screen-reader users cannot perceive the gesture, so the same set of actions is also marked as accessible.
 */
export function SwipeRow({
  actions,
  open,
  onOpenChange,
  onSwipingChange,
  onPress,
  accessibilityLabel,
  accessibilityExtras = [],
  keepStartVisible = false,
  style,
  children,
}: {
  actions: readonly SwipeAction[];
  open: boolean;
  onOpenChange(open: boolean): void;
  onSwipingChange(swiping: boolean): void;
  /** Single tap on the line itself; when not tapped, the line is not read as a button, nor does it highlight when pressed (as on the keyboard page). */
  onPress?(): void;
  accessibilityLabel?: string;
  /** The accessibility actions such as up and down navigation of the keyboard page are listed after the left swipe action. */
  accessibilityExtras?: readonly { name: string; label: string; onPerform(): void }[];
  /** Shrink a single-line label to keep the item identifiable while revealing its actions. */
  keepStartVisible?: boolean;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  const dangerSoftForeground = useThemeColor('danger-soft-foreground');
  // Reserve room for the longest localized action ("Copy result").
  const actionWidth = locale === 'en-US' ? 76 : 62;
  const openOffset = -(
    TRAY_INSET +
    actionWidth * actions.length +
    ACTION_GAP * (actions.length - 1)
  );
  const translateX = useRef(new Animated.Value(0)).current;
  const revealStyle = useMemo(
    () =>
      keepStartVisible
        ? {
            marginRight: translateX.interpolate({
              inputRange: [openOffset, 0],
              outputRange: [-openOffset, 0],
              extrapolate: 'clamp',
            }),
          }
        : { transform: [{ translateX }] },
    [keepStartVisible, openOffset, translateX],
  );
  const origin = useRef(0);
  const latest = useRef({ open, onOpenChange, onSwipingChange, openOffset });
  latest.current = { open, onOpenChange, onSwipingChange, openOffset };

  /** Last destination to be visited: Adjust accordingly during the final retracement, only recognizing the last one. */
  const target = useRef(0);
  const [, setSettled] = useState(0);
  const settle = (toOpen: boolean) => {
    const toValue = toOpen ? latest.current.openOffset : 0;
    target.current = toValue;
    Animated.spring(translateX, {
      toValue,
      // The native driver supports transforms but cannot animate layout margins.
      useNativeDriver: NATIVE_DRIVER && !keepStartVisible,
      bounciness: 0,
      speed: 18,
    }).start(() => {
      // At the end, fix the position to the last landing point and re-render once, so that the displacement submitted by React is consistent with the screen:
      // Otherwise, any subsequent submission may cause the line to return to its previous position before the animation starts (on Android, this means the line remains stretched even after the button is released).
      if (target.current !== toValue) return;
      translateX.setValue(toValue);
      setSettled((count) => count + 1);
    });
  };

  useEffect(() => {
    // Settle: Read-only reference. The number of actions performed when the width is expanded has changed (e.g., the feedback capability arrives later, two become three), and the expanded width is updated to the new value.
    // Otherwise, only the last few items on the tray are visible, and the actions in the front row are covered by a cover.
    settle(open);
  }, [open, openOffset]);

  const responder = useMemo(() => {
    const claims = (dx: number, dy: number) =>
      Math.abs(dx) > CLAIM_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.5;
    const finish = (dx: number, vx: number) => {
      const position = origin.current + dx;
      const toOpen = vx < -0.3 || (vx <= 0.3 && position < latest.current.openOffset / 2);
      latest.current.onSwipingChange(false);
      settle(toOpen);
      if (toOpen !== latest.current.open) latest.current.onOpenChange(toOpen);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, gesture) => claims(gesture.dx, gesture.dy),
      onMoveShouldSetPanResponder: (_, gesture) => claims(gesture.dx, gesture.dy),
      onPanResponderGrant: () => {
        origin.current = latest.current.open ? latest.current.openOffset : 0;
        // Finger takeover position: The previous rebound finishing correction is invalidated, and the row being dragged cannot be pulled back.
        target.current = Number.NaN;
        latest.current.onSwipingChange(true);
      },
      onPanResponderMove: (_, gesture) => {
        // Only can be pulled to the left; if pulled too far, a damping effect is applied to prevent it from being pulled out to the right.
        const raw = origin.current + gesture.dx;
        const overshoot = latest.current.openOffset;
        translateX.setValue(
          raw > 0 ? 0 : raw < overshoot ? overshoot + (raw - overshoot) / 3 : raw,
        );
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_, gesture) => finish(gesture.dx, gesture.vx),
      onPanResponderTerminate: (_, gesture) => finish(gesture.dx, gesture.vx),
    });
    // Gesture callback read-only ref and stable Animated.Value, can be created once.
  }, []);

  return (
    <View style={[styles.container, style]}>
      <View
        style={styles.tray}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      >
        {actions.map((action) => (
          <HeroButton
            key={action.key}
            accessibilityLabel={translate(locale, action.label)}
            onPress={() => {
              if (!action.keepOpen) onOpenChange(false);
              action.onPress();
            }}
            style={{
              ...styles.action,
              width: actionWidth,
              ...(action.emphasis === 'accent' ? { backgroundColor: theme.foreground } : {}),
            }}
            variant={variantOf(action.emphasis)}
          >
            <Icon
              color={
                action.emphasis === 'danger'
                  ? dangerSoftForeground
                  : foregroundOf(theme, action.emphasis)
              }
              name={action.icon}
              size={18}
            />
            <HeroButton.Label
              numberOfLines={1}
              style={[styles.actionLabel, action.emphasis === 'accent' && { color: theme.surface }]}
            >
              {translate(locale, action.label)}
            </HeroButton.Label>
          </HeroButton>
        ))}
      </View>
      <Animated.View {...responder.panHandlers} style={[styles.front, revealStyle]}>
        {/* The line itself is HeroUI PressableFeedback: the list line does not zoom out, only iOS-style highlighting when pressed. */}
        <PressableFeedback
          accessibilityActions={[
            ...actions.map((action) => ({
              name: action.key,
              label: translate(locale, action.label),
            })),
            ...accessibilityExtras.map((extra) => ({ name: extra.name, label: extra.label })),
          ]}
          accessibilityLabel={accessibilityLabel}
          accessibilityRole={onPress ? 'button' : undefined}
          animation={false}
          onAccessibilityAction={(event) => {
            const name = event.nativeEvent.actionName;
            (
              actions.find((action) => action.key === name)?.onPress ??
              accessibilityExtras.find((extra) => extra.name === name)?.onPerform
            )?.();
          }}
          onPress={() => {
            // Close the open row first, don't mistake this for a click.
            if (latest.current.open) onOpenChange(false);
            else onPress?.();
          }}
          style={styles.pressable}
        >
          {onPress ? <PressableFeedback.Highlight /> : null}
          {children}
        </PressableFeedback>
      </Animated.View>
    </View>
  );
}

/** Actions for HeroUI buttons: perform `primary`, delete entries `danger-soft`, and others `tertiary`. */
function variantOf(emphasis: SwipeAction['emphasis']): 'primary' | 'danger-soft' | 'tertiary' {
  if (emphasis === 'accent') return 'primary';
  if (emphasis === 'danger') return 'danger-soft';
  return 'tertiary';
}

/** The icon uses the corresponding foreground color when the button variant changes, matching the color of the button text; the foreground color of `danger-soft` is retrieved from the HeroUI theme at the calling location. */
function foregroundOf(theme: Theme, emphasis: SwipeAction['emphasis']): string {
  if (emphasis === 'accent') return theme.surface;
  return theme.defaultForeground;
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { overflow: 'hidden', backgroundColor: theme.surface },
    tray: {
      position: 'absolute',
      top: 0,
      right: TRAY_INSET,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: ACTION_GAP,
    },
    action: {
      height: 46,
      flexDirection: 'column',
      gap: 2,
      borderRadius: 12,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
    },
    actionLabel: { fontSize: 11, lineHeight: 14 },
    front: { backgroundColor: theme.surface },
    pressable: { backgroundColor: theme.surface },
  });
