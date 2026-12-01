import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  electronToolCaches,
  bindElectronDownloadCache,
} from '../../scripts/development/cache/electron-cache.mjs';
import { codeRoot, localEnvironment } from '../../scripts/runtime/local-environment.mjs';

const product = path.basename(path.dirname(codeRoot));
function temporary(t) {
  const root = path.resolve(codeRoot, 'artifacts/commands/verify/tmp');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'electron-cache-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
test('Electron 与 builder 缓存遵循原生平台默认位置及用户覆盖', () => {
  const mac = electronToolCaches({}, { platform: 'darwin', home: '/member' });
  assert.equal(mac.ELECTRON_CACHE, '/member/Library/Caches/electron');
  assert.equal(mac.electron_config_cache, mac.ELECTRON_CACHE);
  assert.equal(mac.ELECTRON_BUILDER_CACHE, '/member/Library/Caches/electron-builder');
  const linux = electronToolCaches(
    { XDG_CACHE_HOME: '/shared/cache' },
    { platform: 'linux', home: '/member' },
  );
  assert.equal(linux.ELECTRON_CACHE, '/shared/cache/electron');
  assert.equal(linux.ELECTRON_BUILDER_CACHE, '/shared/cache/electron-builder');
  const windows = electronToolCaches(
    { LOCALAPPDATA: 'C:/Users/member/AppData/Local' },
    { platform: 'win32', home: 'C:/Users/member' },
  );
  assert.equal(
    windows.ELECTRON_CACHE,
    path.win32.join('C:/Users/member/AppData/Local', 'electron/Cache'),
  );
  assert.equal(
    windows.ELECTRON_BUILDER_CACHE,
    path.win32.join('C:/Users/member/AppData/Local', 'electron-builder/Cache'),
  );
  const system = electronToolCaches(
    { USERNAME: 'SYSTEM' },
    { platform: 'win32', home: 'C:/Windows/System32', temporary: 'C:/Temp' },
  );
  assert.equal(system.ELECTRON_BUILDER_CACHE, path.win32.join('C:/Temp', 'electron-builder-cache'));
  const source = {
    electron_config_cache: '/shared/electron',
    ELECTRON_BUILDER_CACHE: '/shared/builder',
  };
  const environment = localEnvironment(source, codeRoot);
  assert.equal(environment.ELECTRON_CACHE, source.electron_config_cache);
  assert.equal(environment.electron_config_cache, source.electron_config_cache);
  assert.equal(environment.ELECTRON_BUILDER_CACHE, source.ELECTRON_BUILDER_CACHE);
  assert.equal(
    localEnvironment(environment, codeRoot).electron_config_cache,
    source.electron_config_cache,
  );
});
test('两个 checkout 只共享工具下载缓存，临时目录保持独立', async (t) => {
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
    const { localEnvironment: environment } = await import(
      pathToFileURL(path.join(code, 'scripts/runtime/local-environment.mjs'))
    );
    environments.push(environment({}, code));
  }
  for (const key of ['ELECTRON_CACHE', 'electron_config_cache', 'ELECTRON_BUILDER_CACHE'])
    assert.equal(environments[0][key], environments[1][key], key);
  assert.notEqual(environments[0].TMPDIR, environments[1].TMPDIR);
});
test('真实打包钩子将 Electron 下载接入共享缓存，保留签名与输出配置', async () => {
  const config = { directories: { output: 'product-output' }, win: { forceCodeSigning: true } };
  const before = JSON.parse(JSON.stringify(config));
  const filename = 'mac-package/before-pack-macos.mjs';
  const hook = (await import(pathToFileURL(path.join(codeRoot, 'apps/desktop/scripts', filename))))
    .default;
  await hook({ packager: { config }, electronPlatformName: 'win32' });
  assert.equal(config.electronDownload.cache, electronToolCaches().electron_config_cache);
  assert.deepEqual(config.directories, before.directories);
  assert.deepEqual(config.win, before.win);
  const custom = {
    electronDownload: { cache: '/explicit/cache', mirror: 'https://example.test/' },
  };
  bindElectronDownloadCache(custom);
  assert.equal(custom.electronDownload.cache, '/explicit/cache');
});
test('真实 Electron 下载器跨两个调用复用缓存，不重复请求资源', async (t) => {
  const root = temporary(t),
    cache = path.join(root, 'shared-cache'),
    body = Buffer.from('verified-electron-cache-probe');
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/cache-probe.bin`;
  const require = createRequire(path.join(codeRoot, 'apps/desktop/package.json'));
  const electronRequire = createRequire(require.resolve('electron/package.json'));
  const { downloadArtifact } = await import(
    pathToFileURL(electronRequire.resolve('@electron/get'))
  );
  const options = {
    version: '1.0.0',
    artifactName: 'cache-probe.bin',
    isGeneric: true,
    cacheRoot: cache,
    checksums: { 'cache-probe.bin': createHash('sha256').update(body).digest('hex') },
    mirrorOptions: { resolveAssetURL: async () => url },
  };
  const first = await downloadArtifact(options);
  const second = await downloadArtifact(options);
  assert.equal(first, second);
  assert.ok(first.startsWith(cache + path.sep));
  assert.deepEqual(fs.readFileSync(first), body);
  assert.equal(requests, 1);
});
test('electron-builder 在产品私有 XDG 下仍解析用户级共享工具缓存', () => {
  const environment = localEnvironment(process.env, codeRoot);
  const source = `const {createRequire}=require('node:module');const requireDesktop=createRequire(${JSON.stringify(path.join(codeRoot, 'apps/desktop/package.json'))});const builder=createRequire(requireDesktop.resolve('electron-builder/package.json'));const core=createRequire(builder.resolve('app-builder-lib/package.json'));console.log(core('./out/util/electronGet.js').getCacheDirectory({allowEnvVarOverride:true}));`;
  const result = spawnSync(process.execPath, ['-e', source], {
    cwd: codeRoot,
    env: environment,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), environment.ELECTRON_BUILDER_CACHE);
});
