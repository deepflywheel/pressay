import React from 'react';

/**
 * `react-native-safe-area-context` test dummy, used only for vitest scenarios
 * `vi.mock('react-native-safe-area-context', () => import('../test-support/safe-area-context'))` Access.
 * The real package will load the Flow source code of React Native; there are no notches or bars in the usage cases, and the safe zone is always zero.
 */
export function SafeAreaProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <>{children}</>;
}

export function useSafeAreaInsets(): { top: number; right: number; bottom: number; left: number } {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function SafeAreaView({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <>{children}</>;
}
