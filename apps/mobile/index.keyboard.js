/**
 * RN entrance on the keyboard surface.
 *
 * The `index.js` of the host app has two entrances and two bundles, which never merge: the screens, navigation, and dependencies of the host app are dragged in once, and they remain separate.
 * The cost is directly tied to the most intensive volume of keyboard expansion and the amount of permanent memory.
 *
 * Explicitly load the RN core runtime, before any other imports: Metro automatically injects this step at the main entry point, with the keyboard being the second entry point.
 * Simplified to only show the surface; no one accidentally pulled it. Without it, when rendering, `setImmediate` does not exist, leaving the entire surface blank while the bundle is successfully loaded.
 */
import 'react-native/Libraries/Core/InitializeCore';

import React from 'react';
import { AppRegistry, NativeModules } from 'react-native';
import { KeyboardApp } from './src/keyboard/KeyboardApp';

/**
 * Under the new architecture, `setImmediate` will be installed from C++ during runtime when `RCTHost` is built; the iOS keyboard extension uses `RCTRootViewFactory`
 * Carrying out, no AppDelegate, that step is not done. Can only use `setTimeout` to supplement: RN's `queueMicrotask` uses Promise.
 * And the Promise polyfill itself calls `setImmediate`, using it will lead back to itself.
 */
if (typeof global.setImmediate !== 'function') {
  global.setImmediate = (callback, ...args) => setTimeout(callback, 0, ...args);
  global.clearImmediate = (handle) => clearTimeout(handle);
}

function report(message) {
  try {
    NativeModules.PressayKeyboardHost?.log(String(message).slice(0, 900));
  } catch {
    // Without a bridge, there are no observable channels. Throwing more things here will only cause the remaining information to be lost.
  }
}

/**
 * In the extended process, there is no red screen or console. Once the rendering fails, the user sees a blank screen while the process continues to run.
 * This layer does not restore the interface—that's not possible—it only sends exceptions to native diagnostics, and no semi-finished state is displayed in case of failure.
 */
class SurfaceBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    report(`surface render failed: ${error && error.message ? error.message : error}`);
    if (info && info.componentStack) report(`surface stack: ${info.componentStack}`);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// Exceptions outside of rendering (event callbacks, timers) will only halt the process midway.
const errorUtils = global.ErrorUtils;
if (errorUtils) {
  const previous = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error, isFatal) => {
    report(
      `js error${isFatal ? ' (fatal)' : ''}: ${error && error.message ? error.message : error}`,
    );
    if (error && error.stack) report(`js stack: ${error.stack}`);
    if (previous) previous(error, isFatal);
  });
}

function KeyboardRoot(props) {
  return (
    <SurfaceBoundary>
      <KeyboardApp initialModel={props.initialModel} />
    </SurfaceBoundary>
  );
}

AppRegistry.registerComponent('PressayKeyboard', () => KeyboardRoot);
