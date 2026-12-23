import { fileURLToPath } from 'node:url';
import { assertPressayDesktopExecution } from '../../scripts/verification/e2e/desktop-execution.mjs';
import { defineConfig } from '@playwright/test';

if (!process.argv.includes('--list'))
  assertPressayDesktopExecution('df-macos-e2e', fileURLToPath(new URL('../../', import.meta.url)));

/**
 * Electron e2e。
 *
 * All serial, single worker: These test cases will actually launch the application, register global buttons, and write to the user directory.
 * Parallel running sessions compete for instance locks.
 */
export default defineConfig({
  testDir: './e2e',
  testIgnore: 'mac-packaged-update.smoke.spec.ts',
  forbidOnly: true,
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: process.env['CI'] ? 'line' : [['list']],
  outputDir: '../../artifacts/desktop/e2e',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
