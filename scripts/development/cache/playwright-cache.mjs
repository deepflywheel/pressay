import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Fix the native sharing location before product coverage of XDG, to avoid Linux browser cache splitting with worktree division.
export function playwrightCacheDirectory(
  source = process.env,
  { platform = process.platform, home = os.homedir() } = {},
) {
  if (source.PLAYWRIGHT_BROWSERS_PATH === '0') return '0';
  if (source.PLAYWRIGHT_BROWSERS_PATH)
    return path.resolve(source.INIT_CWD || process.cwd(), source.PLAYWRIGHT_BROWSERS_PATH);
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const base =
    platform === 'darwin'
      ? join(home, 'Library/Caches')
      : platform === 'win32'
        ? source.LOCALAPPDATA || join(home, 'AppData/Local')
        : source.XDG_CACHE_HOME || join(home, '.cache');
  return join(base, 'ms-playwright');
}

export function playwrightInstallation(from) {
  const require = createRequire(from);
  let manifest;
  try {
    manifest = require.resolve('playwright/package.json');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    manifest = createRequire(require.resolve('@playwright/test/package.json')).resolve(
      'playwright/package.json',
    );
  }
  const playwrightRequire = createRequire(manifest);
  return {
    cli: path.join(path.dirname(manifest), 'cli.js'),
    coreRoot: path.dirname(playwrightRequire.resolve('playwright-core/package.json')),
  };
}

export function ensurePlaywrightBrowsers(
  from,
  browsers,
  { environment = process.env, run = spawnSync } = {},
) {
  const names = [...new Set(browsers)];
  if (!names.length || names.some((name) => !['chromium', 'firefox', 'webkit'].includes(name)))
    throw new Error('必须明确指定所需 Playwright 浏览器');
  const { cli } = playwrightInstallation(from);
  const result = run(process.execPath, [cli, 'install', ...names], {
    env: {
      ...environment,
      PLAYWRIGHT_SKIP_BROWSER_GC: '1',
      PLAYWRIGHT_BROWSERS_PATH: playwrightCacheDirectory(environment),
    },
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `Playwright 浏览器准备失败：${result.error?.message || result.signal || result.status}`,
    );
}

// The Playwright global preparation runs before test execution; the --list command does not trigger downloads, and only the engine actually needed for the configuration is used.
export default function preparePlaywrightTests(config) {
  ensurePlaywrightBrowsers(
    config.configFile,
    config.projects.map((project) => project.use.browserName || 'chromium'),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [from, ...browsers] = process.argv.slice(2);
  if (!from)
    throw new Error(
      '用法：node playwright-cache.mjs <调用方 package.json> <chromium|firefox|webkit>...',
    );
  ensurePlaywrightBrowsers(path.resolve(from), browsers);
}
