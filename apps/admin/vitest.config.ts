import { defineConfig } from 'vitest/config';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';

/**
 * Separate vitest configuration for admin.
 *
 * Without this configuration, vitest will load `vite.config.ts`, while that configuration is at the top level.
 * `await resolveDevPort(...)`——Running a unit test will actually lead to applying for ports and writing code
 * Repository shared port lease file. Testing changes in the shared state of the development environment is an unacceptable side effect:
 * It will allow another process being developed to access the modified lease.
 *
 * vite.config is not reused here: component usage is specified by the jsdom environment in the file, and HeroUI styles are compiled by Tailwind during build.
 * Unit testing does not require loading styles and does not need a Vite plugin.
 */
export default defineConfig({
  test: {
    allowOnly: false,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts'],
    /*
     * The inner process declaration states 'unconditional parallelism', but the writing order being true does not imply the declaration holds.
     * Let the machine change the order in each round, so that residual states have no hiding places; the seed is printed in each round, and `--sequence.seed=<seed>` is used for reproduction.
     */
    sequence: { shuffle: true },
    /*
     * DOM scenarios in jsdom actually mount the HeroUI component, complete filtering and pop-up operations, with a duration of 0.5 to 3 seconds per scenario.
     * When running parallel with all test cases and when the host is busy, the default 5-second timeout will be exceeded. What is relaxed is just the timeout; assertions do not depend on the duration.
     */
    testTimeout: 30_000,
    environment: 'node',
    // Let jsdom supply Web Storage in browser tests.
    execArgv: ['--no-experimental-webstorage'],
    // jsdom is missing browser APIs when rendering HeroUI (React Aria) components; in a node environment, this is an empty operation.
    setupFiles: ['vitest.setup.ts'],
    coverage: pressayCoverage('admin', ['src/**/*.{ts,tsx}'], {
      lines: 59,
      functions: 40,
      branches: 56,
      statements: 56,
    }),
  },
});
