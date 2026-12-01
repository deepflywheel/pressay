import React, { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Keyboard,
  LayoutAnimation,
  Platform,
  View,
  type KeyboardEvent,
  type ScrollView,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { mobileRuntime } from '../native/mobile-runtime';
import { keyboardOverlap, overlapMissedBySystem } from './keyboard-overlap';

/**
 * How much the `container` bottom edge is pressed by the keyboard (iOS; Android always 0, determined by the contraction of the window `adjustResize`).
 *
 * Keyboard events are only triggered when there is a signal indicating "it's time to reset". The keyboard layout on the keyboard follows the reference lines of the system (keyboard-overlap.ts).
 * The event arrives before the animation starts, and at that time, the reference line may still be in its old position. Therefore, measure again after the animation is completed.
 *
 * `missedBySystemOnly`: Only the section that was automatically skipped by the system is provided—for the scrolling container that has been automatically skipped, to make up for the missing content, not to overlay it.
 */
export function useKeyboardOverlap(
  container: RefObject<View | null>,
  { missedBySystemOnly = false }: { missedBySystemOnly?: boolean } = {},
): number {
  const applied = useRef(0);
  const [overlap, setOverlap] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    let disposed = false;
    const measure = (event: KeyboardEvent | null, keyboardShown: boolean) => {
      const node = container.current;
      if (!node) return;
      // The outer frame of the container does not change as the bottom area is adjusted. You can measure its bottom edge; it is located in the same coordinate system as the reference line within the main window.
      node.measureInWindow((_x, y, _width, height) => {
        void mobileRuntime
          .keyboardGuide()
          .then((guide) => {
            if (disposed || !guide) return;
            const bottom = y + height;
            const next = missedBySystemOnly
              ? overlapMissedBySystem(
                  bottom,
                  guide.top,
                  keyboardShown && event ? event.endCoordinates.screenY : null,
                )
              : keyboardOverlap(bottom, guide.top);
            if (next === applied.current) return;
            applied.current = next;
            if (event && event.duration > 0) {
              const duration = Math.max(event.duration, 10);
              LayoutAnimation.configureNext({
                duration,
                update: { duration, type: LayoutAnimation.Types[event.easing] ?? 'keyboard' },
              });
            }
            setOverlap(next);
          })
          .catch(() => undefined);
      });
    };
    // The system only starts maintaining the reference lines when the first read is performed: it is read once during mounting, and it is already in place before the keyboard pops up.
    measure(null, false);
    const subscriptions = [
      Keyboard.addListener('keyboardWillChangeFrame', (event) => measure(event, true)),
      Keyboard.addListener('keyboardDidChangeFrame', (event) => measure(event, true)),
      Keyboard.addListener('keyboardDidShow', (event) => measure(event, true)),
      Keyboard.addListener('keyboardDidHide', (event) => measure(event, false)),
    ];
    return () => {
      disposed = true;
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [container, missedBySystemOnly]);

  return overlap;
}

/**
 * After the keyboard pops up, scroll the container to the end: the page with the input box followed by the submit button (delete account). The system only ensures that the input box is visible.
 * The button will remain behind the keyboard. Wait until the keyboard layout changes before scrolling; scrolling too early will still result in the same position as without the keyboard.
 */
export function useRevealEndOnKeyboard(
  scroll: RefObject<ScrollView | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
    });
    return () => shown.remove();
  }, [scroll, enabled]);
}

/**
 * Container that retracts with the keyboard: The bottom is left open to accommodate the height of the keyboard, and the main button at the end is fixed directly above the keyboard (for guiding the practice page).
 *
 * Not using `KeyboardAvoidingView`: It cannot detect occlusion in iPad "Full Screen App" mode. See `keyboard-overlap.ts` for the reason.
 */
export function KeyboardInsetView({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}): React.JSX.Element {
  const container = useRef<View>(null);
  const overlap = useKeyboardOverlap(container);
  return (
    <View ref={container} style={[style, overlap > 0 ? { paddingBottom: overlap } : null]}>
      {children}
    </View>
  );
}
