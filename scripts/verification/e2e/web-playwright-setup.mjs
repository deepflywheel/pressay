import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import prepareTests, {
  playwrightInstallation,
  playwrightCacheDirectory,
} from '../../development/cache/playwright-cache.mjs';

export default function preparePressayWebTests(config) {
  prepareTests(config);
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return;

  const { coreRoot } = playwrightInstallation(config.configFile);
  const { browsers } = JSON.parse(readFileSync(path.join(coreRoot, 'browsers.json'), 'utf8'));
  const browser = browsers?.find(
    (candidate) => candidate.name === 'chromium-headless-shell' && candidate.installByDefault,
  );
  if (typeof browser?.revision !== 'string' || !/^\d+$/u.test(browser.revision)) {
    throw new Error('当前 Playwright 未声明可安装的 chromium-headless-shell revision');
  }
  const executable = path.join(
    playwrightCacheDirectory(),
    `chromium_headless_shell-${browser.revision}`,
    'chrome-headless-shell-mac-arm64',
    'chrome-headless-shell',
  );
  accessSync(executable, constants.R_OK | constants.X_OK);
  const result = spawnSync('/usr/bin/codesign', ['--verify', '--strict', executable], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `Playwright Chromium 签名校验失败：${executable}\n${result.stderr || result.stdout}`,
    );
  }
}
