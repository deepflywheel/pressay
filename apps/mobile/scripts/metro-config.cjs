/* eslint-disable @typescript-eslint/no-require-imports */
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const { withUniwindConfig } = require('uniwind/metro');
const path = require('path');
const { existsSync } = require('node:fs');
const { createRuntimeResolver } = require('./metro-runtime.cjs');

/**
 * The single source of the mobile Metro configuration. `layer` lets platforms such as HarmonyOS add
 * their own rules before the Uniwind wrapper: Uniwind requires itself to be the outermost wrapper
 * and uses the inner resolveRequest as its base resolver.
 *
 * @param {string} projectRoot the apps/mobile directory
 * @param {(config: import('@react-native/metro-config').MetroConfig) => import('@react-native/metro-config').MetroConfig} [layer]
 */
function createMobileMetroConfig(projectRoot, layer = (config) => config) {
  // Metro requires both a visible workspace package entry and an external compiled output.
  const workspaceRoot = path.resolve(projectRoot, '../..');
  const libraryArtifacts = path.resolve(workspaceRoot, 'artifacts/shared/packages');
  const config = {
    // Metro embeds absolute asyncRequire paths in transformed dynamic imports.
    // Do not read another checkout's transforms from the shared temporary cache.
    cacheVersion: workspaceRoot,
    watchFolders: [workspaceRoot, ...[libraryArtifacts].filter((folder) => existsSync(folder))],
    resolver: {
      // The third-party peer directory of pnpm may contain another instance of RN; the event registry and renderer must belong to the same instance.
      resolveRequest: createRuntimeResolver(path.join(projectRoot, 'index.js')),
      // Place the browser security entry in the package export `./client`; enable exports after enabling them.
      // Metro will not misinterpret it as the physical client.js file in the root directory.
      unstable_enablePackageExports: true,
      nodeModulesPaths: [
        path.resolve(projectRoot, 'node_modules'),
        path.resolve(workspaceRoot, 'node_modules'),
      ],
    },
  };

  // The interface of the host app is HeroUI Native, and its className is defined by Uniwind during the build process.
  // Compiled to style; Uniwind requires itself to be the outermost wrapper. The keyboard entry does not import style sheets, and is not affected.
  return withUniwindConfig(layer(mergeConfig(getDefaultConfig(projectRoot), config)), {
    cssEntryFile: './src/global.css',
    dtsFile: './src/uniwind-types.d.ts',
  });
}

module.exports = { createMobileMetroConfig };
