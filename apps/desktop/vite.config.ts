import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

import { resolveDevPort } from '@deepflywheel/ports';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, type PluginOption } from 'vite';
import electron from 'vite-plugin-electron';
import { desktopArtifacts, prepareDesktopRuntime } from './scripts/desktop-artifacts.mjs';
import { validateDevMain } from './scripts/dev/dev-electron-entry.mjs';

import {
  createDebouncedElectronStartup,
  createGuardedPreloadReload,
} from './scripts/dev/dev-electron-supervisor.mjs';

const appRoot = fileURLToPath(new URL('.', import.meta.url));
const firstPaintCss = readFileSync(
  new URL('./src/renderer/shared/discord-first-paint.generated.css', import.meta.url),
  'utf8',
);
// The product version is always from package.json: app.getVersion() returns the Electron version when not packaged for runtime.
// Self-version (tray displayed as 39.8.10), not to be used as a source for product versions.
const { version: productVersion } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };
// The third parameter of startup is the package specifier passed to ESM import().
// The Windows absolute path will be interpreted as d:, and the file URL must be retained.
const devElectronRuntime = new URL('./scripts/dev/dev-electron-runtime.mjs', import.meta.url).href;
const devElectronSupervisor = fileURLToPath(
  new URL('./scripts/dev/dev-electron-supervisor.mjs', import.meta.url),
);
const DEV_CSP_NONCE = 'pressay-vite-development';
const queueDevElectronStartup = createDebouncedElectronStartup({
  validateBuild: () => validateDevMain(resolve(desktopArtifacts, 'dist-dev/main/index.js')),
  // The delivery will repeatedly rewrite the shared package dist, and watching for rebuild does not mean that the executable content has changed.
  getBuildFingerprint: () =>
    createHash('sha256')
      .update(readFileSync(resolve(desktopArtifacts, 'dist-dev/main/index.js')))
      .digest('hex'),
});
const reloadDevPreload = createGuardedPreloadReload();

// When the specified port is occupied, adapt according to the port lease rules.
// The main process uses vite-plugin-electron to inject VITE_DEV_SERVER_URL, which is automatically followed.
const rendererPort = await resolveDevPort({
  appKey: process.env.PRESSAY_PORT_LEASE_KEY ?? 'pressay',
  service: 'desktop',
  port: 10044,
});

/**
 * The tray icon is read by the main process along with the path, without going through the packer, so it must be explicitly copied to the output directory.
 * Placed under `dist/assets` instead of the public of the renderer: It belongs to the main process resources.
 * Introducing renderer resources can make it unclear who owns this file.
 */
function copyMainAssets(targetDir: string, runtimeProfile: string) {
  return {
    name: 'pressay-copy-main-assets',
    closeBundle() {
      const sourceDir = resolve(appRoot, 'src/main/assets');
      const profileIcon =
        runtimeProfile === 'development'
          ? 'appIconDev.png'
          : runtimeProfile === 'e2e'
            ? 'appIconE2E.png'
            : null;

      mkdirSync(targetDir, { recursive: true });
      for (const fileName of ['appIconDev.png', 'appIconE2E.png']) {
        rmSync(resolve(targetDir, fileName), { force: true });
      }
      for (const fileName of readdirSync(sourceDir)) {
        if (fileName.startsWith('appIcon') && fileName !== profileIcon) continue;
        copyFileSync(resolve(sourceDir, fileName), resolve(targetDir, fileName));
      }
    },
  };
}

/**
 * Package reverse lookup: The production build actually loads each module from the package.
 * Note that the product artifacts/desktop should be checked by `bundle:scope` to ensure they are compatible with macOS and Windows.
 * To start building, delete this list first. If the build fails or this package no longer produces results, no expired list will be left behind.
 */
const repositoryRoot = resolve(appRoot, '../..');
const BUNDLE_INPUTS_DIR = resolve(desktopArtifacts, 'bundle-inputs');
function recordBundleInputs(part: 'main' | 'preload' | 'renderer', enabled: boolean): Plugin {
  const file = resolve(BUNDLE_INPUTS_DIR, `${part}.json`);
  return {
    name: 'pressay-record-bundle-inputs',
    apply: () => enabled,
    buildStart() {
      rmSync(file, { force: true });
    },
    generateBundle() {
      // Virtual module (\0 begins) does not correspond to a file; query strings (such as ?worker) do not change the source file.
      const sources = [...this.getModuleIds()]
        .filter((id) => isAbsolute(id))
        .map((id) => id.split('?')[0]!)
        .map((id) => relative(repositoryRoot, id).split('\\').join('/'));
      if (sources.some((id) => id.startsWith('../') || isAbsolute(id)))
        throw new Error('桌面包输入越过仓库边界');
      mkdirSync(BUNDLE_INPUTS_DIR, { recursive: true });
      writeFileSync(
        file,
        `${JSON.stringify({ sourcesFormat: 'repository-relative-v1', sources: [...new Set(sources)].sort() }, null, 2)}\n`,
      );
    },
  };
}

/**
 * HTML is placed in the renderer root directory instead of individual subdirectories: This results in a built product that looks like this.
 * `renderer/hub.html` has the same path as the main process `loadFile`, and the URL of the dev server is exactly the same.
 * Do not maintain two separate sets of path derivation in different locations.
 */
const RENDERER_ENTRIES = {
  hub: resolve(appRoot, 'src/renderer/hub.html'),
  login: resolve(appRoot, 'src/renderer/login.html'),
  onboarding: resolve(appRoot, 'src/renderer/onboarding.html'),
  capsule: resolve(appRoot, 'src/renderer/capsule.html'),
  audio: resolve(appRoot, 'src/renderer/audio.html'),
  alert: resolve(appRoot, 'src/renderer/alert.html'),
  translation: resolve(appRoot, 'src/renderer/translation.html'),
};

/**
 * React Fast Refresh injects an inline startup script at the top of the dev HTML. The production build does not contain this script.
 * Therefore, it is not advisable to relax the formal CSP for development convenience; it is necessary to add fixed development versions of scripts injected for Vite only during serve.
 * nonce, and let the static CSP recognize it before returning to the development window.
 */
function developmentRendererCsp() {
  return {
    name: 'pressay-development-renderer-csp',
    apply: 'serve' as const,
    transformIndexHtml(html: string) {
      return html.replace("script-src 'self';", `script-src 'self' 'nonce-${DEV_CSP_NONCE}';`);
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build';
  const isUpdateSmoke = isBuild && mode === 'update-smoke';
  const runtimeProfile =
    command === 'serve' ? 'development' : mode === 'e2e' ? 'e2e' : 'production';
  const runtimeProfileDefinition = resolve(
    appRoot,
    `src/shared/runtime-profiles/${isUpdateSmoke ? 'update-smoke' : runtimeProfile}.ts`,
  );
  const runtimeProfileDataDefinition = resolve(
    appRoot,
    isUpdateSmoke
      ? 'src/main/runtime/profile-data/update-smoke.ts'
      : `src/main/runtime/profile-data/${runtimeProfile}.ts`,
  );
  const runtimeProfileInputCoordinator = resolve(
    appRoot,
    `src/main/runtime/input-coordinators/${runtimeProfile}.ts`,
  );
  const runtimeProfileUi = resolve(
    appRoot,
    runtimeProfile === 'production'
      ? 'src/renderer/shared/runtime-profile-ui/production.tsx'
      : 'src/renderer/shared/runtime-profile-ui/non-production.tsx',
  );
  // Three profiles produce binary outputs with different semantics; they must never share the same output directory: the clean on one side and the other side.
  // Incremental writes will overlap with each other, resulting in fragmented or mixed Profile outputs. The failure is silent, and symptoms appear far from the root cause.
  // Local development services and E2E build should run simultaneously. The avoidance direction should be consistent with the visible markers, and this responsibility lies with the non-production side.
  // Non-production files are moved to a **same-level** directory instead of being nested in dist. Otherwise, the clean command for production will also delete the other side.
  const outDir = resolve(
    desktopArtifacts,
    { production: 'dist', development: 'dist-dev', e2e: 'dist-e2e' }[runtimeProfile],
  );
  if (runtimeProfile !== 'production') prepareDesktopRuntime();
  // Only the released version is recorded: the updated smoke candidate is also a production Profile, but not an official product.
  const recordsBundleInputs = isBuild && runtimeProfile === 'production' && !isUpdateSmoke;
  // pnpm will create different peer instances for Vite based on the Node type version.
  // The plugin of vite-plugin-electron is compatible with the current Vite during runtime, but private types across peer instances are not compatible.
  const electronPlugins = electron([
    {
      entry: resolve(appRoot, 'src/main/index.ts'),
      onstart: ({ startup }) =>
        queueDevElectronStartup(() =>
          startup(
            // Do not pass '.': This will cause Electron to read the `main` in package.json, while `main` points to
            // The dist of production. After creating the Profile directory, the entry must be explicitly assigned to the product of this Profile.
            [
              devElectronSupervisor,
              resolve(outDir, 'main', 'index.js'),
              '--no-sandbox',
              '--pressay-profile=development',
            ],
            undefined,
            devElectronRuntime,
          ),
        ),
      vite: {
        plugins: [
          isUpdateSmoke && {
            name: 'packaged-smoke-version',
            enforce: 'pre',
            transform(_code, id) {
              if (id === resolve(appRoot, 'src/main/app-version.ts')) {
                return "import {app} from 'electron'; export const APP_VERSION = app.getVersion();";
              }
              return null;
            },
          },
          copyMainAssets(resolve(outDir, 'assets'), runtimeProfile),
          recordBundleInputs('main', recordsBundleInputs),
        ],
        define: {
          __PRESSAY_VERSION__: JSON.stringify(productVersion),
          __PRESSAY_DESKTOP_BUNDLE__: 'true',
        },
        resolve: {
          alias: {
            '@runtime-profile-definition': runtimeProfileDefinition,
            '@runtime-profile-data-definition': runtimeProfileDataDefinition,
            '@runtime-profile-input-coordinator': runtimeProfileInputCoordinator,
          },
        },
        build: {
          outDir: resolve(outDir, 'main'),
          sourcemap: !isBuild,
          minify: isBuild,
          rollupOptions: {
            // ws will load these two native acceleration packages within the try/catch block as needed; Pressay does not require them.
            // Also, don't let Vite change "optional dependency missing" to a throw at the module top-level during startup.
            // After being retained as external, ws will safely revert to the built-in pure JavaScript implementation.
            external: ['bufferutil', 'utf-8-validate', 'koffi', 'codec-parser'],
            output: { format: 'es', entryFileNames: 'index.js' },
          },
        },
      },
    },
    {
      entry: resolve(appRoot, 'src/preload/index.ts'),
      // Cannot directly call reload(): When there are no managed processes, it will revert to `startup('.')`, and the production entry will be triggered again.
      onstart: ({ reload }) => reloadDevPreload(reload),
      vite: {
        plugins: [recordBundleInputs('preload', recordsBundleInputs)],
        build: {
          outDir: resolve(outDir, 'main'),
          sourcemap: !isBuild,
          minify: isBuild,
          /**
           * Preload must be done in the lib mode to produce a real CJS.
           * It is not enough to only write format: 'cjs' in rollupOptions—
           * Vite will still be packaged in application mode, and ESM import statements will be left in the output.
           * And a layer of lazy packaging that will never be called, as a result, contextBridge never executes.
           * The rendering layer cannot obtain the bridge, and does not report any errors.
           */
          lib: {
            entry: resolve(appRoot, 'src/preload/index.ts'),
            fileName: () => 'preload.cjs',
          },
          rollupOptions: {
            external: ['electron'],
            // package.json is `type: module`, and vite-plugin-electron will use this as the default format.
            // Set as ESM. Cannot write CJS: Vite will merge the two sets together
            // [ESM, CJS] both output concurrent versions that cover the same preload.cjs, resulting in a syntax corrupted file.
            // Lock the CJS on the unique Rollup output, covering both plugin default values and generating only one file.
            // Vite completely ignores the lib.formats injected by plugins only when the output is an array.
            output: [{ format: 'cjs', inlineDynamicImports: true }],
          },
        },
      },
    },
  ]) as unknown as PluginOption;

  return {
    root: resolve(appRoot, 'src/renderer'),
    base: './',
    define: { __PRESSAY_VERSION__: JSON.stringify(productVersion) },
    publicDir: resolve(appRoot, 'public'),

    plugins: [
      developmentRendererCsp(),
      {
        name: 'pressay-discord-first-paint',
        transformIndexHtml: (html) =>
          html.replace('/* pressay-discord-first-paint */', firstPaintCss),
      },
      react(),
      tailwindcss(),
      recordBundleInputs('renderer', recordsBundleInputs),
      electronPlugins,
    ],

    resolve: {
      alias: {
        '@runtime-profile-definition': runtimeProfileDefinition,
        '@runtime-profile-ui': runtimeProfileUi,
        '@': resolve(appRoot, 'src'),
      },
    },

    build: {
      outDir: resolve(outDir, 'renderer'),
      emptyOutDir: true,
      rollupOptions: { input: RENDERER_ENTRIES },
    },

    ...(command === 'serve' ? { html: { cspNonce: DEV_CSP_NONCE } } : {}),

    server: {
      port: rendererPort,
      // The port is guaranteed to be available by resolveDevPort. If it is still preempted, a explicit failure must be reported instead of drifting again.
      strictPort: true,
    },

    clearScreen: false,
  };
});
