import { defineConfig } from 'vitest/config';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';

/**
 * include recognizes both `.test.ts` and `.test.tsx` simultaneously.
 *
 * Originally only written as `.test.ts`: The first `.test.tsx` written for the UI component will be silently ignored.
 * Never appear in the results without an error or hint, even though the writer believes it has been executed.
 * An undetected empty run is worse than the absence of test cases.
 */
export default defineConfig({
  test: {
    allowOnly: false,
    // Same budget as the other apps: the contract projection suite parses the contract documents and scans the
    // whole source tree, which outlasts the 5-second default while the default gate runs every package in parallel.
    testTimeout: 30_000,
    include: ['{src,tests}/**/*.test.{ts,tsx}'],
    /**
     * Default order of execution: This layer involves module-level state management (e.g., a 60-second cooling period for providers).
     * When running in the order of writing, it will carry the failures of the previous case into the next one. After being disrupted, such residues will immediately turn red.
     * Use `--sequence.seed=<seed>` to reproduce a previous failure, with the seed being printed in each round.
     */
    sequence: { shuffle: true },
    coverage: pressayCoverage('mobile', ['src/**/*.{ts,tsx}'], {
      // Full production source code (including the RN UI that has not been mounted per screen) based on the current real baseline ratchet.
      lines: 37,
      functions: 30,
      branches: 31,
      statements: 35,
      // State, persistence, network, and voice control are high-risk boundaries, with significantly higher aggregate thresholds set.
      'src/{domain/**/*.ts,services/**/*.ts,app/features/history/{feedback,recording-history}.ts,app/features/purchases/{store-purchases,store-purchases-runtime}.ts}':
        {
          lines: 80,
          functions: 78,
          branches: 68,
          statements: 77,
        },
    }),
  },
});
