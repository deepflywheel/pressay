import { fileURLToPath } from 'node:url';
import { assertPressayDesktopExecution } from '../../scripts/verification/e2e/desktop-execution.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { defineConfig } from 'vitest/config';

import { testAliases } from './vitest.aliases.js';

// Listing the file inventory is cross-platform. Running the helper still requires macOS.
if (process.argv[2] !== 'list' && process.platform !== 'darwin') {
  throw new Error(
    'vitest.host.config.ts 只验证 macOS helper；Windows 必须运行 test:windows-host，禁止静默计绿',
  );
}

if (process.argv[2] !== 'list')
  assertPressayDesktopExecution('df-macos-host', fileURLToPath(new URL('../../', import.meta.url)));

/**
 * Tier 3: Cases of requisitioning host-exclusive resources.
 *
 * A separate configuration rather than an environment variable switch: The range should be visible on the file system at a glance.
 * And by default, acceptance cannot accidentally run into it. Serial execution – host focus, event tap, and foreground target.
 * Having only one copy means parallel processing will cause them to compete with each other.
 */
export default defineConfig({
  // This layer may run in an isolated host, and the repository is mounted to the client in read-only mode—writing the cache back to the repository will directly fail.
  // Read-only mounting is deliberate: The passenger plane must not alter the human workspace.
  cacheDir: path.join(tmpdir(), 'df-macos-host-vitest'),
  resolve: { alias: testAliases },
  test: {
    allowOnly: false,
    // Preflight enumerates cases on a cold checkout without requiring a Swift toolchain.
    globalSetup: process.argv[2] === 'list' ? [] : ['./tests/host/macos/swift-probes.ts'],
    include: ['tests/host/macos/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    // Serial does not equal order independence: The host is exclusive and cannot rely on the order of writing.
    sequence: { shuffle: true },
  },
});
