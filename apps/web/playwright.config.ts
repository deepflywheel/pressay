import { defineConfig } from '@playwright/test';
import { webTestResults } from './scripts/artifact-paths.mjs';

const port = Number(process.env['PRESSAY_BROWSER_TEST_PORT'] ?? 14321);

export default defineConfig({
  globalSetup: '../../scripts/verification/e2e/web-playwright-setup.mjs',
  testDir: './tests/browser',
  outputDir: webTestResults,
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  webServer: {
    // The website's E2E functionality always runs on the host machine: local preview is performed using a headless browser, without affecting the user session.
    // Directly start the installed binary without modifying shared dependencies using pnpm; the preview port is fixed by --port.
    command: `${process.platform === 'win32' ? '' : 'exec '}node ../../scripts/toolchain/scripts/playwright-preview.mjs`,
    env: {
      // Playwright owns the preview process, so prevent Astro from detaching it in agent sessions.
      ASTRO_PREVIEW_BACKGROUND: '1',
      DF_PLAYWRIGHT_SERVER_OWNER: String(process.pid),
      DF_PLAYWRIGHT_SERVER_COMMAND: `node node_modules/astro/bin/astro.mjs preview --host 127.0.0.1 --port ${port}`,
    },
    url: `http://127.0.0.1:${port}/en/`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
