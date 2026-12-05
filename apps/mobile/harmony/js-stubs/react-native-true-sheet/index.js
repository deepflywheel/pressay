/**
 * Stand-in for `@lodev09/react-native-true-sheet` in the HarmonyOS bundle (see reanimated.js in this directory).
 * HeroUI only takes TrueSheetProvider and TrueSheetOverlay from here: on HarmonyOS sheets are RN Modals, so both
 * pass their children through unchanged.
 */
import React from 'react';
import { ReanimatedTrueSheet } from './reanimated';

const passthrough = ({ children }) => React.createElement(React.Fragment, null, children);

export {
  ReanimatedTrueSheet as TrueSheet,
  passthrough as TrueSheetProvider,
  passthrough as TrueSheetOverlay,
};
