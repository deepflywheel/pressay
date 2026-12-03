/* eslint-disable @typescript-eslint/no-require-imports */
const { createMobileMetroConfig } = require('./scripts/metro-config.cjs');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * Shared by iOS and Android; HarmonyOS uses metro.harmony.config.js.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
module.exports = createMobileMetroConfig(__dirname);
