import { selectedPressayReleasePlatforms } from '../scripts/distribution/release-platforms.mjs';

export function releaseTestFiles(platforms) {
  return [
    'scripts/distribution/{acceptance,packaging,transaction}/*.test.mjs',
    'scripts/distribution/publish-ios-app-store.test.ts',
    ...(platforms === null || platforms.includes('macos')
      ? ['scripts/artwork/generate-dmg-artwork.test.ts']
      : []),
    'scripts/qa/full-race-metrics.test.mjs',
    'scripts/verification/verify.test.mjs',
    'scripts/verification/preflight/*.test.mjs',
  ];
}
export default {
  test: {
    allowOnly: false,
    sequence: { shuffle: true },
    include: releaseTestFiles(
      process.platform === 'win32' ? selectedPressayReleasePlatforms() : null,
    ),
    environment: 'node',
    // Manually confirm regression scanning across the entire Git tree and create isolated repositories, using the same I/O budget as desktop source code reconciliation.
    testTimeout: 30_000,
    maxWorkers: 1,
    fileParallelism: false,
  },
};
