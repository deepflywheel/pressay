/**
 * Stand-in for `@lodev09/react-native-true-sheet` in the HarmonyOS bundle (see reanimated.js in this directory).
 * HeroUI only takes TrueSheetProvider and TrueSheetOverlay from here. On HarmonyOS sheets are RN Modals, so the
 * provider passes its children through, and the overlay lifts its children into a later Modal while a sheet is up.
 */
import React from 'react';
import { BackHandler, DeviceEventEmitter, Modal, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ReanimatedTrueSheet, isAnySheetPresented, requestCloseTopSheet } from './reanimated';

const passthrough = ({ children }) => React.createElement(React.Fragment, null, children);

/**
 * Last-resort back handler for a lifted overlay. It is the first child of the overlay, so its effect runs before
 * those of the overlay's content: it registers earlier and BackHandler asks it last. Dialogs, menus, popovers and
 * selects handle back themselves; for anything else (a toast) back still closes the sheet underneath, as it did
 * before the overlay's window took the key press.
 */
function SheetBackFallback() {
  React.useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      requestCloseTopSheet();
      return true;
    });
    return () => subscription.remove();
  }, []);
  return null;
}

/**
 * HeroUI wraps every overlay (dialog, toast, menu, popover, select) in TrueSheetOverlay to keep it above presented
 * sheets. A sheet here is an RN Modal, a window of its own above the app root where HeroUI's portal host lives, so
 * an overlay that mounts while a sheet is up opens a transparent Modal of its own: Modals stack in the order they
 * are shown. The choice is made once at mount, so closing the sheet underneath never remounts the overlay.
 *
 * The Modal takes the back key from BackHandler and reports it through onRequestClose; it is forwarded to the
 * BackHandler listeners, where the overlay's own handler sits.
 */
function TrueSheetOverlay({ children }) {
  const [lifted] = React.useState(isAnySheetPresented);
  if (!lifted) return React.createElement(React.Fragment, null, children);
  return React.createElement(
    Modal,
    {
      visible: true,
      transparent: true,
      animationType: 'none',
      statusBarTranslucent: true,
      onRequestClose: () => DeviceEventEmitter.emit('hardwareBackPress'),
    },
    // A Modal is a native root of its own: gestures inside it need their own root view.
    React.createElement(
      GestureHandlerRootView,
      { style: styles.root },
      React.createElement(SheetBackFallback),
      children,
    ),
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });

export { ReanimatedTrueSheet as TrueSheet, passthrough as TrueSheetProvider, TrueSheetOverlay };
