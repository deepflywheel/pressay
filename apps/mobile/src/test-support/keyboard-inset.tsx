import React from 'react';

/**
 * `ui/KeyboardInsetView` Test Proxy: Each page case is replaced with `react-native`, no keyboard events are heard;
 * The conversion of the height position is covered separately by `keyboard-overlap.test.ts`.
 */
export function KeyboardInsetView({
  children,
  ...props
}: {
  children?: React.ReactNode;
}): React.JSX.Element {
  return React.createElement('KeyboardInsetView', props, children);
}

export function useKeyboardOverlap(): number {
  return 0;
}

export function useRevealEndOnKeyboard(): void {}
