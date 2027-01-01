import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';

// Offline tests use synthetic credentials. An inherited SSO profile can override them.
delete process.env.AWS_PROFILE;
delete process.env.AWS_DEFAULT_PROFILE;

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'scripts/prompt-test/*.test.ts'],
    // Source code reconciliation case studies (host exit boundary, external ownership, projection reconciliation) require reading all source files.
    // When full parallel acceptance is in place, such I/O-intensive test cases may misjudge timeouts within the default 5s budget. Relaxing the budget only increases the margin for judgment.
    // Do not change any assertions, nor alter their hierarchical structure, which is "intra-process, unconditional parallelizable".
    testTimeout: 30_000,
    hookTimeout: 30_000,
    environment: 'node',
    ...(process.platform === 'darwin' && process.argv.includes('--coverage')
      ? { globalSetup: ['./tests/helpers/postgres-template.ts'] }
      : {}),
    // Each file may start multiple real PostgreSQL clusters. Leave room for
    // initdb and other applications under macOS's shared memory segment limit.
    ...(process.platform === 'darwin' ? { maxWorkers: Math.min(8, availableParallelism()) } : {}),
    // `.only` Also fails locally, preventing the focused test from being submitted quietly.
    allowOnly: false,
    coverage: pressayCoverage('server', ['src/**/*.ts'], {
      // Total production source code divided by denominator; threshold rounded down based on current measured values to avoid leaving empty slots that could be filled by regression.
      lines: 92,
      statements: 89,
      functions: 92,
      branches: 82,
      // A separate local ratchet is set for high-risk boundaries; simple code added elsewhere cannot dilute the regression.
      'src/data-access/**/*.ts': {
        lines: 97,
        statements: 93,
        functions: 94,
        branches: 81,
      },
      'src/modules/admin/**/*.ts': {
        lines: 89,
        statements: 83,
        functions: 100,
        branches: 75,
      },
      'src/modules/auth/**/*.ts': {
        lines: 88,
        statements: 82,
        functions: 80,
        branches: 70,
      },
      'src/modules/metering/**/*.ts': {
        lines: 100,
        statements: 100,
        functions: 100,
        branches: 91,
      },
      'src/modules/product/**/*.ts': {
        lines: 100,
        statements: 100,
        functions: 100,
        branches: 100,
      },
      'src/modules/speech/**/*.ts': {
        lines: 75,
        statements: 77,
        functions: 76,
        branches: 100,
      },
      'src/modules/speech-runs/**/*.ts': {
        lines: 87,
        statements: 84,
        functions: 81,
        branches: 72,
      },
      'src/modules/writing/**/*.ts': {
        lines: 96,
        statements: 92,
        functions: 100,
        branches: 83,
      },
      'src/platform/db/**/*.ts': {
        lines: 85,
        statements: 86,
        functions: 80,
        branches: 87,
      },
      'src/platform/http/**/*.ts': {
        lines: 97,
        statements: 91,
        functions: 100,
        branches: 85,
      },
    }),
    /**
     * Shuffle the execution order by default.
     *
     * The test cases at this level share state within the process (pg-mem library, ticket table, throttling window). When running in the order of writing.
     * One test case can use the data left by the previous one—in actual tests, there have been 20 such cases: scrambling results in red.
     * And their titles claim something else. After shuffling, "Does this test case prepare the premises itself?"
     * Turn into a question that the machine asks every time, rather than being remembered during human review.
     *
     * vitest will print the seed in each output, to reproduce a failed instance using `--sequence.seed=<seed>`.
     */
    sequence: { shuffle: true },
  },
});
