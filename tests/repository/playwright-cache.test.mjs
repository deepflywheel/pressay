import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import prepareTests, {
  playwrightCacheDirectory,
  ensurePlaywrightBrowsers,
} from '../../scripts/development/cache/playwright-cache.mjs';

const codeRoot = fileURLToPath(new URL('../../', import.meta.url));
const product = path.basename(path.dirname(codeRoot));
function temporary(t) {
  const root = path.resolve(codeRoot, 'artifacts/commands/verify/tmp');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'playwright-cache-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function browserFixture(t) {
  const root = temporary(t),
    manifest = path.join(root, 'package.json');
  fs.writeFileSync(manifest, '{}');
  for (const name of ['playwright', 'playwright-core']) {
    const directory = path.join(root, 'node_modules', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, 'package.json'),
      JSON.stringify({ name, version: '1.0.0' }),
    );
  }
  const calls = path.join(root, 'browser-calls.json');
  fs.writeFileSync(
    path.join(root, 'node_modules/playwright/cli.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2)));`,
  );
  return { root, manifest, calls };
}

test('浏览器缓存遵循原生平台位置与用户覆盖', () => {
  assert.equal(
    playwrightCacheDirectory({}, { platform: 'darwin', home: '/member' }),
    '/member/Library/Caches/ms-playwright',
  );
  assert.equal(
    playwrightCacheDirectory(
      { XDG_CACHE_HOME: '/shared/cache' },
      { platform: 'linux', home: '/member' },
    ),
    '/shared/cache/ms-playwright',
  );
  assert.equal(
    playwrightCacheDirectory(
      { LOCALAPPDATA: 'C:/Users/member/AppData/Local' },
      { platform: 'win32', home: 'C:/Users/member' },
    ),
    path.win32.join('C:/Users/member/AppData/Local', 'ms-playwright'),
  );
  assert.equal(
    playwrightCacheDirectory({ PLAYWRIGHT_BROWSERS_PATH: '/shared/browser' }),
    '/shared/browser',
  );
});
test('准备命令只安装所需引擎，失败阻断后续使用', (t) => {
  const { manifest } = browserFixture(t);
  let actual, installerEnvironment;
  ensurePlaywrightBrowsers(manifest, ['chromium', 'chromium'], {
    run: (_command, args, options) => {
      actual = args;
      installerEnvironment = options.env;
      return { status: 0 };
    },
  });
  assert.deepEqual(actual.slice(1), ['install', 'chromium']);
  assert.equal(installerEnvironment.PLAYWRIGHT_SKIP_BROWSER_GC, '1');
  assert.throws(
    () => ensurePlaywrightBrowsers(manifest, ['webkit'], { run: () => ({ status: 7 }) }),
    /准备失败/u,
  );
  assert.throws(() => ensurePlaywrightBrowsers(manifest, []), /明确指定/u);
});
test('Playwright 测试准备根据所选项目去重引擎', (t) => {
  const { manifest, calls } = browserFixture(t);
  prepareTests({
    configFile: manifest,
    projects: [
      { use: {} },
      { use: { browserName: 'chromium' } },
      { use: { browserName: 'firefox' } },
    ],
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(calls)), ['install', 'chromium', 'firefox']);
});
test('两个 checkout 的浏览器程序共享，临时状态各自独立', async (t) => {
  const root = temporary(t),
    environments = [];
  for (const name of ['first', 'second']) {
    const code = path.join(root, name, 'products', product, 'code');
    fs.mkdirSync(path.join(code, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(code, 'scripts/toolchain/scripts'), { recursive: true });
    for (const directory of ['scripts/runtime', 'scripts/development']) {
      fs.cpSync(path.join(codeRoot, directory), path.join(code, directory), { recursive: true });
    }
    fs.copyFileSync(
      path.join(codeRoot, 'scripts/toolchain/scripts/turbo.mjs'),
      path.join(code, 'scripts/toolchain/scripts/turbo.mjs'),
    );
    const { localEnvironment } = await import(
      pathToFileURL(path.join(code, 'scripts/runtime/local-environment.mjs'))
    );
    const environment = localEnvironment({}, code);
    assert.equal(
      localEnvironment(environment, code).PLAYWRIGHT_BROWSERS_PATH,
      environment.PLAYWRIGHT_BROWSERS_PATH,
    );
    environments.push(environment);
  }
  assert.equal(environments[0].PLAYWRIGHT_BROWSERS_PATH, environments[1].PLAYWRIGHT_BROWSERS_PATH);
  assert.notEqual(environments[0].TMPDIR, environments[1].TMPDIR);
});
test('通用安装成功或失败都不启动浏览器下载', { skip: process.platform === 'win32' }, (t) => {
  const root = temporary(t),
    code = path.join(root, 'products', product, 'code');
  fs.mkdirSync(path.join(code, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(code, 'scripts/toolchain/scripts'), { recursive: true });
  for (const directory of ['scripts/runtime', 'scripts/development']) {
    fs.cpSync(path.join(codeRoot, directory), path.join(code, directory), { recursive: true });
  }
  fs.copyFileSync(
    path.join(codeRoot, 'scripts/toolchain/scripts/turbo.mjs'),
    path.join(code, 'scripts/toolchain/scripts/turbo.mjs'),
  );
  const prepared = path.join(root, 'machine-prepared');
  fs.writeFileSync(
    path.join(code, 'scripts/development/prepare-test-machines.mjs'),
    `import {writeFileSync} from 'node:fs';export function prepareTestMachines() {writeFileSync(${JSON.stringify(prepared)}, 'prepared');}`,
  );
  fs.writeFileSync(
    path.join(code, 'package.json'),
    JSON.stringify({ type: 'module', scripts: {} }),
  );
  const bin = path.join(root, 'bin'),
    calls = path.join(root, 'calls.jsonl');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'pnpm'),
    `#!${process.execPath}\nimport fs from 'node:fs';fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n');process.exit(Number(process.env.DF_FAKE_INSTALL_STATUS||0));\n`,
    { mode: 0o755 },
  );
  for (const [status, flags, expectsPreparation] of [
    [0, [], true],
    [0, ['--skip-test-machine-prep'], false],
    [7, [], false],
  ]) {
    fs.writeFileSync(calls, '');
    fs.rmSync(prepared, { force: true });
    const result = spawnSync(
      process.execPath,
      [path.join(code, 'scripts/runtime/product-command.mjs'), 'install', ...flags],
      {
        cwd: code,
        env: {
          ...process.env,
          PATH: bin + path.delimiter + process.env.PATH,
          DF_FAKE_INSTALL_STATUS: String(status),
        },
        encoding: 'utf8',
      },
    );
    assert.equal(result.status === 0, status === 0, result.stderr);
    const commands = fs
      .readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(commands.length, 1);
    assert.equal(commands[0][0], 'install');
    assert.ok(!commands.flat().includes('playwright'));
    assert.ok(!commands.flat().includes('--skip-test-machine-prep'));
    assert.equal(fs.existsSync(prepared), expectsPreparation);
  }
});
