import { fileURLToPath } from 'node:url';
import { assertPressayDesktopExecution } from '../../scripts/verification/e2e/desktop-execution.mjs';
import { defineConfig } from '@playwright/test';

if (!process.argv.includes('--list'))
  assertPressayDesktopExecution('df-macos-e2e', fileURLToPath(new URL('../../', import.meta.url)));

export default defineConfig({
  testDir: './e2e',
  testMatch: 'mac-packaged-update.smoke.spec.ts',
  forbidOnly: true,
  fullyParallel: false,
  workers: 1,
  timeout: 300_000,
  reporter: process.env['CI'] ? 'line' : [['list']],
  outputDir: '../../artifacts/desktop/update-smoke-e2e',
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
