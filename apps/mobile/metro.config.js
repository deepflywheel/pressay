/* eslint-disable @typescript-eslint/no-require-imports */
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const { withUniwindConfig } = require('uniwind/metro');
const path = require('path');
const { existsSync } = require('node:fs');
const { createRuntimeResolver } = require('./scripts/metro-runtime.cjs');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
// Metro requires both a visible workspace package entry and an external compiled output.
const workspaceRoot = path.resolve(__dirname, '../..');
const libraryArtifacts = path.resolve(workspaceRoot, 'artifacts/shared/packages');
const config = {
  watchFolders: [workspaceRoot, ...[libraryArtifacts].filter((folder) => existsSync(folder))],
  resolver: {
    // The third-party peer directory of pnpm may contain another instance of RN; the event registry and renderer must belong to the same instance.
    resolveRequest: createRuntimeResolver(path.join(__dirname, 'index.js')),
    // Place the browser security entry in the package export `./client`; enable exports after enabling them.
    // Metro will not misinterpret it as the physical client.js file in the root directory.
    unstable_enablePackageExports: true,
    nodeModulesPaths: [
      path.resolve(__dirname, 'node_modules'),
      path.resolve(workspaceRoot, 'node_modules'),
    ],
  },
};

// The interface of the host app is HeroUI Native, and its className is defined by Uniwind during the build process.
// Compiled to style; Uniwind requires itself to be the outermost wrapper. The keyboard entry does not import style sheets, and is not affected.
module.exports = withUniwindConfig(mergeConfig(getDefaultConfig(__dirname), config), {
  cssEntryFile: './src/global.css',
  dtsFile: './src/uniwind-types.d.ts',
});
