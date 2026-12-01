import React, { useRef } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';

import { Icon } from './Icon';
import { useTheme } from './theme';

/**
 * Drag the handle: Pressing it recognizes the gesture and locks the page scrolling immediately (iOS native scrolling cancels the JS gesture once it starts).
 * Callback retrieves the latest value via ref: During a gesture, rebuilding the PanResponder will discard the accumulated displacement.
 */
export function DragHandle({
  onStart,
  onMove,
  onEnd,
}: {
  onStart(): void;
  onMove(dy: number): void;
  onEnd(dy: number, commit: boolean): void;
}): React.JSX.Element {
  const theme = useTheme();
  const callbacks = useRef({ onStart, onMove, onEnd });
  callbacks.current = { onStart, onMove, onEnd };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => callbacks.current.onStart(),
      onPanResponderMove: (_event, gesture) => callbacks.current.onMove(gesture.dy),
      onPanResponderRelease: (_event, gesture) => callbacks.current.onEnd(gesture.dy, true),
      onPanResponderTerminate: (_event, gesture) => callbacks.current.onEnd(gesture.dy, false),
    }),
  ).current;
  return (
    <View
      {...responder.panHandlers}
      hitSlop={{ top: 10, bottom: 10, left: 12, right: 12 }}
      style={styles.handle}
    >
      <Icon color={theme.muted} name="grip" size={22} />
    </View>
  );
}

const styles = StyleSheet.create({
  handle: { paddingVertical: 8, paddingLeft: 8 },
});
