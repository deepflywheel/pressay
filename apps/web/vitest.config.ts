import { getViteConfig } from 'astro/config';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';

export default getViteConfig({
  test: {
    allowOnly: false,
    include: ['tests/**/*.test.ts'],
    /*
     * The inner process declaration states 'unconditional parallelism', but the writing order being true does not imply the declaration holds.
     * Let the machine change the order in each round, so that residual states have no hiding places; the seed is printed in each round, and `--sequence.seed=<seed>` is used for reproduction.
     */
    sequence: { shuffle: true },
    /*
     * The interaction island scenario actually mounts the HeroUI component in jsdom, completes the press and pop-up actions, and takes only 0.5 to 3 seconds.
     * When running parallel with all test cases and when the host is busy, the default 5-second timeout will be exceeded. What is relaxed is just the timeout; assertions do not depend on duration (countdown is advanced using a fake timer).
     */
    testTimeout: 30_000,
    environment: 'node',
    // Let jsdom supply Web Storage in browser tests.
    execArgv: ['--no-experimental-webstorage'],
    coverage: pressayCoverage(
      'web',
      // Interactive Island (src/react/*.tsx) is counted equally with templates: The login, menu, and retrieval processes in React must be included in the coverage.
      ['src/**/*.{astro,ts,tsx}'],
      { lines: 100, functions: 100, branches: 99, statements: 100 },
    ),
  },
});
