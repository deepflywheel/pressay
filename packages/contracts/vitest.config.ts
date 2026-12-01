import { defineConfig } from 'vitest/config';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';

export default defineConfig({
  test: {
    allowOnly: false,
    include: ['src/**/*.test.ts'],
    /*
     * The inner process declaration states 'unconditional parallelism', but the writing order being true does not imply the declaration holds.
     * Let the machine change the order in each round, so that residual states have no hiding places; the seed is printed in each round, and `--sequence.seed=<seed>` is used for reproduction.
     */
    sequence: { shuffle: true },
    coverage: pressayCoverage('contracts', ['src/**/*.ts'], {
      lines: 93,
      functions: 87,
      branches: 82,
      statements: 91,
    }),
  },
});
