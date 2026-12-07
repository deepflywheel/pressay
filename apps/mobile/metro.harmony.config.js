/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * HarmonyOS (RNOH) Metro config: layers RNOH's resolver and serializer rules on top of the main config.
 *
 * Not merged into metro.config.js: RNOH replaces InitializeCore and AssetRegistry, which would also affect the
 * iOS / Android bundles, so only HarmonyOS bundling and the HarmonyOS dev server opt in explicitly
 * (--config metro.harmony.config.js).
 */
const path = require('path');
const { mergeConfig } = require('@react-native/metro-config');
const { createHarmonyMetroConfig } = require('@react-native-oh/react-native-harmony/metro.config');
const { createMobileMetroConfig } = require('./scripts/metro-config.cjs');

const stubs = path.join(__dirname, 'harmony', 'js-stubs');
/**
 * Modules the HarmonyOS bundle swaps for files under harmony/js-stubs: third-party libraries with no HarmonyOS
 * native implementation that the main app only loads on demand (the stubs explicitly report unavailability or
 * reimplement the slice HeroUI uses), and RNOH ports that need a fix-up around their entry.
 */
const HARMONY_STUBS = Object.freeze({
  'react-native-purchases': path.join(stubs, 'react-native-purchases.js'),
  'react-native-quick-crypto': path.join(stubs, 'react-native-quick-crypto.js'),
  // The RNOH port with an event type registration it misses (see the file).
  'react-native-gesture-handler': path.join(stubs, 'react-native-gesture-handler.js'),
  // Native host of HeroUI BottomSheet: on HarmonyOS the same API is implemented with an RN Modal.
  '@lodev09/react-native-true-sheet': path.join(stubs, 'react-native-true-sheet', 'index.js'),
  '@lodev09/react-native-true-sheet/reanimated': path.join(
    stubs,
    'react-native-true-sheet',
    'reanimated.js',
  ),
});

const WORKLETS_HARMONY = 'react-native-worklets-harmony';

module.exports = createMobileMetroConfig(__dirname, (config) => {
  const harmony = createHarmonyMetroConfig({
    reactNativeHarmonyPackageName: '@react-native-oh/react-native-harmony',
  });
  const harmonyResolve = harmony.resolver.resolveRequest;
  // The main config's resolver (which pins runtime singletons to the app entry) sits downstream of the RNOH
  // resolver: after RNOH rewrites a module name, it resolves through this one.
  const baseResolve = config.resolver.resolveRequest;
  const basePolyfills = config.serializer?.getPolyfills ?? (() => []);
  return mergeConfig(config, harmony, {
    // RNOH's Hermes has no Intl: polyfill the parts the app uses before any module is evaluated.
    serializer: {
      getPolyfills: (options) => [
        ...basePolyfills(options),
        path.join(__dirname, 'harmony', 'js-polyfills', 'intl.js'),
      ],
    },
    resolver: {
      resolveRequest: (context, moduleName, platform) => {
        if (platform === 'harmony' && HARMONY_STUBS[moduleName])
          return { type: 'sourceFile', filePath: HARMONY_STUBS[moduleName] };
        // RNOH's native Worklets port implements the 0.11 JS<->native interface; the HarmonyOS bundle switches to
        // the JS runtime of the same version, bypassing RNOH's alias mapping (which would fall back to the 0.10
        // the app itself pins).
        if (
          platform === 'harmony' &&
          (moduleName === 'react-native-worklets' ||
            moduleName.startsWith('react-native-worklets/'))
        ) {
          // The alias package is installed only in the app itself, so always resolve from the app entry (under
          // pnpm it is not visible from reanimated's directory).
          return context.resolveRequest(
            { ...context, originModulePath: path.join(__dirname, 'index.js') },
            moduleName.replace('react-native-worklets', WORKLETS_HARMONY),
            platform,
          );
        }
        return harmonyResolve(
          {
            ...context,
            resolveRequest: baseResolve
              ? (ctx, name, p) =>
                  baseResolve({ ...ctx, resolveRequest: context.resolveRequest }, name, p)
              : context.resolveRequest,
          },
          moduleName,
          platform,
        );
      },
    },
  });
});
