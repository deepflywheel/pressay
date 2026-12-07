/**
 * Stand-in for `@lodev09/react-native-true-sheet/reanimated` in the HarmonyOS bundle (mapped by
 * metro.harmony.config.js).
 *
 * TrueSheet has no HarmonyOS native implementation; HeroUI `BottomSheet` only uses a small slice of its API:
 * `ReanimatedTrueSheetProvider`, `ReanimatedTrueSheet` (ref present / dismiss / resize, detents, dimming,
 * header / footer, dismissible, onDidPresent / onDidDismiss) and `useReanimatedTrueSheet`
 * (animatedIndex / animatedPosition). This implements the same API with an RN Modal; the UI is still HeroUI's
 * official BottomSheet components and theme.
 */
import React from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

const SheetContext = React.createContext(null);

/**
 * Sheets currently shown, oldest first. TrueSheetOverlay (index.js) reads this: an overlay that mounts while a
 * sheet is up has to open its own, later window, or the sheet's Modal covers it.
 */
const presentedSheets = [];

function setPresented(entry, presented) {
  const index = presentedSheets.indexOf(entry);
  if (presented === index >= 0) return;
  if (presented) presentedSheets.push(entry);
  else presentedSheets.splice(index, 1);
}

function isAnySheetPresented() {
  return presentedSheets.length > 0;
}

/** Back press for the topmost sheet, as if it had reached that sheet's own Modal. */
function requestCloseTopSheet() {
  presentedSheets[presentedSheets.length - 1]?.requestClose();
}

function ReanimatedTrueSheetProvider({ children }) {
  const animatedIndex = useSharedValue(-1);
  const animatedPosition = useSharedValue(0);
  const animatedDetent = useSharedValue(0);
  const value = React.useMemo(
    () => ({ animatedIndex, animatedPosition, animatedDetent }),
    [animatedIndex, animatedPosition, animatedDetent],
  );
  return React.createElement(SheetContext.Provider, { value }, children);
}

function useReanimatedTrueSheet() {
  const value = React.useContext(SheetContext);
  if (!value)
    throw new Error('useReanimatedTrueSheet must be used within ReanimatedTrueSheetProvider');
  return value;
}

/** detent: 'auto' sizes to content; a fraction in 0~1 is a share of the screen height. */
function detentHeight(detent, windowHeight) {
  return typeof detent === 'number' && detent > 0
    ? Math.round(windowHeight * Math.min(detent, 1))
    : undefined;
}

const ReanimatedTrueSheet = React.forwardRef(function ReanimatedTrueSheet(props, ref) {
  const {
    detents = ['auto'],
    backgroundColor,
    header,
    footer,
    grabber = true,
    dimColor = '#000000',
    dimOpacity = 0.4,
    dismissible = true,
    onDidPresent,
    style,
    children,
  } = props;
  const context = React.useContext(SheetContext);
  const { height: windowHeight } = useWindowDimensions();
  const [visible, setVisible] = React.useState(false);
  const [detentIndex, setDetentIndex] = React.useState(0);
  const pending = React.useRef({ present: null, dismiss: null });

  // Callers may hold on to the first handle for good (HeroUI's wrappers expose it with empty deps), so the handle
  // is created once and reads everything live: the open state from a ref that changes in the same call as the
  // state, the callbacks from the latest render. A handle that closed over `visible` once made dismiss() think
  // the sheet was already closed, and the menu sheet stayed up.
  const visibleRef = React.useRef(false);
  const latest = React.useRef(props);
  latest.current = props;
  const geometry = React.useRef({ context, windowHeight });
  geometry.current = { context, windowHeight };

  const presentedEntry = React.useRef(null);
  if (!presentedEntry.current)
    presentedEntry.current = { requestClose: () => requestCloseRef.current() };
  React.useEffect(() => () => setPresented(presentedEntry.current, false), []);

  const show = (next) => {
    visibleRef.current = next;
    setPresented(presentedEntry.current, next);
    setVisible(next);
  };

  const settleDismiss = () => {
    const { context: shared, windowHeight: screenHeight } = geometry.current;
    if (shared) {
      shared.animatedIndex.value = -1;
      shared.animatedPosition.value = screenHeight;
    }
    latest.current.onDidDismiss?.();
    pending.current.dismiss?.();
    pending.current.dismiss = null;
  };

  const close = () => {
    latest.current.onWillDismiss?.();
    show(false);
    // RN Modal only calls onDismiss on iOS; on other platforms closing counts as done.
    setTimeout(settleDismiss, 0);
  };

  React.useImperativeHandle(
    ref,
    () => ({
      present: (index = 0) =>
        new Promise((resolve) => {
          setDetentIndex(index);
          latest.current.onWillPresent?.();
          pending.current.present = resolve;
          show(true);
        }),
      dismiss: () =>
        new Promise((resolve) => {
          if (!visibleRef.current) {
            resolve();
            return;
          }
          pending.current.dismiss = resolve;
          close();
        }),
      resize: (index) => {
        setDetentIndex(index);
        return Promise.resolve();
      },
    }),
    [],
  );

  const requestClose = () => {
    if (!dismissible || !visibleRef.current) return;
    close();
  };
  const requestCloseRef = React.useRef(requestClose);
  requestCloseRef.current = requestClose;

  const height = detentHeight(detents[Math.min(detentIndex, detents.length - 1)], windowHeight);
  return React.createElement(
    Modal,
    {
      visible,
      transparent: true,
      animationType: 'slide',
      statusBarTranslucent: true,
      onRequestClose: requestClose,
      onShow: () => {
        if (context) {
          context.animatedIndex.value = detentIndex;
          context.animatedPosition.value =
            height === undefined ? windowHeight / 2 : windowHeight - height;
        }
        onDidPresent?.({ index: detentIndex });
        pending.current.present?.();
        pending.current.present = null;
      },
    },
    React.createElement(
      View,
      { style: styles.root },
      React.createElement(Pressable, {
        accessibilityRole: 'button',
        accessible: false,
        onPress: requestClose,
        style: [StyleSheet.absoluteFill, { backgroundColor: dimColor, opacity: dimOpacity }],
      }),
      // The fixed height goes on the outer layer: callers often give the sheet `flex: 1` (Pressay's tall sheets),
      // and in Yoga flexBasis 0 overrides a height on the same node.
      React.createElement(
        KeyboardAvoidingView,
        { behavior: 'padding', style: [styles.avoider, height === undefined ? null : { height }] },
        React.createElement(
          View,
          {
            style: [
              styles.sheet,
              { backgroundColor },
              height === undefined ? null : styles.fill,
              style,
            ],
          },
          grabber
            ? React.createElement(
                View,
                { style: styles.grabberRow },
                React.createElement(View, { style: styles.grabber }),
              )
            : null,
          // HeroUI's sticky header / footer carry flexGrow: 1 (each has its own slot in the native sheet); here they
          // size to content and the remaining height goes to the body.
          header ? React.createElement(View, { style: styles.slot }, header) : null,
          React.createElement(View, { style: height === undefined ? null : styles.fill }, children),
          footer ? React.createElement(View, { style: styles.slot }, footer) : null,
        ),
      ),
    ),
  );
});

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  avoider: { justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
    paddingBottom: 16,
  },
  fill: { flex: 1 },
  slot: { flexGrow: 0, flexShrink: 0 },
  grabberRow: { alignItems: 'center', paddingTop: 8, paddingBottom: 4 },
  grabber: { width: 36, height: 5, borderRadius: 3, backgroundColor: 'rgba(128,128,128,0.4)' },
});

export {
  ReanimatedTrueSheet,
  ReanimatedTrueSheetProvider,
  isAnySheetPresented,
  requestCloseTopSheet,
  useReanimatedTrueSheet,
};
