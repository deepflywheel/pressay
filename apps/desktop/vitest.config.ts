import { configDefaults, defineConfig } from 'vitest/config';

import { testAliases } from './vitest.aliases.js';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';

/**
 * Separate vitest configuration: The root of vite.config.ts points to src/renderer (required for multi-entry building).
 * Direct reuse will cause Vitest to only search for test cases in the rendering layer directory.
 */
export default defineConfig({
  define: { __PRESSAY_VERSION__: JSON.stringify('0.0.0-test') },
  resolve: { alias: testAliases },
  test: {
    allowOnly: false,
    include: ['tests/**/*.test.ts'],
    // Source code reconciliation case studies (host exit boundary, external ownership, projection reconciliation) require reading all source files.
    // When full parallel acceptance is in place, such I/O-intensive test cases may misjudge timeouts within the default 5s budget. Relaxing the budget only increases the margin for judgment.
    // Do not change any assertions, nor alter their hierarchical structure, which is "intra-process, unconditional parallelizable".
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // `tests/host/**` Expropriate host-exclusive resources (actual AX, event tap, foreground target).
    // Cannot coexist with humans on the same machine; executed only through product `verify --gate macos-host` routing.
    exclude: [...configDefaults.exclude, 'tests/host/**'],
    environment: 'node',
    // jsdom is missing browser APIs when rendering HeroUI (React Aria) components; in a node environment, this is an empty operation.
    setupFiles: ['tests/support/dom-polyfills.ts'],
    /**
     * The execution order is randomized by default. Most of the store operations in the main process are module-level singletons (historyStore, localData,
     * Once the reset between test cases is not clean, the test will still pass in the order in which it is written, but will fail if the order is changed.
     * Let the machine change the order in each round, so that these residues have no hiding places. The seed is printed in each round, and `--sequence.seed=<seed>` is used for reproduction.
     */
    sequence: { shuffle: true },
    coverage: pressayCoverage('desktop', ['src/**/*.{ts,tsx}'], {
      // All production source code is included in the denominator; these values are the ratchet after truncating the current true baseline downward.
      // Adding zero coverage files or a complete regression will directly block the verification.
      lines: 51,
      functions: 38,
      statements: 49,
      branches: 45,
      // Additional higher aggregate thresholds are set for authentication, network, persistence, voice, and update boundaries.
      'src/main/{api/api-client,account/auth-store,storage/device-store,updates/mac-update-readiness,updates/update-service,voice/speech-stream-connector,voice/speech-stream-host}.ts':
        {
          lines: 79.8,
          functions: 64.7,
          statements: 76.7,
          branches: 69.6,
        },
    }),
  },
});
