/**
 * Entry of `react-native-gesture-handler` in the HarmonyOS bundle (mapped by metro.harmony.config.js): the RNOH
 * port, plus the one direct event type it relies on but never gets registered.
 *
 * For gestures driven by Reanimated worklets (HeroUI Dialog's swipe to dismiss, for one) the port's native side
 * emits `onGestureHandlerStateChange` as a component event, which reaches the renderer as
 * `topGestureHandlerStateChange`. The port registers that type in its own `handlers/createHandler`, but nothing in
 * the bundle loads that module: its index only re-exports it lazily, through `ForceTouchGestureHandler`. The
 * upstream `createHandler` that GestureDetector does load (2.32) registers `topGestureHandlerEvent` only. So the
 * first state change of such a gesture made the renderer throw `Unsupported top level event type
 * "topGestureHandlerStateChange" dispatched`.
 *
 * The registration goes into the same table the port's `createHandler` writes to (RN's view config registry).
 */
import { customDirectEventTypes } from 'react-native-gesture-handler/src/handlers/customDirectEventTypes';

if (!customDirectEventTypes.topGestureHandlerStateChange) {
  customDirectEventTypes.topGestureHandlerStateChange = {
    registrationName: 'onGestureHandlerStateChange',
  };
}

export * from '@react-native-ohos/react-native-gesture-handler';
