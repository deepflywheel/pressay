import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { nativeDependencyCaches } from '../../scripts/development/cache/native-dependency-cache.mjs';
import { codeRoot, localEnvironment } from '../../scripts/runtime/local-environment.mjs';

test('原生下载缓存遵循平台路径及显式覆盖', () => {
  const mac = nativeDependencyCaches(
    {},
    { platform: 'darwin', home: '/member', temporary: '/tmp/member' },
  );
  assert.equal(mac.npm_config_devdir, '/member/Library/Caches/node-gyp');
  assert.equal(mac.CP_CACHE_DIR, '/member/Library/Caches/CocoaPods');
  assert.equal(mac.NUGET_PACKAGES, '/member/.nuget/packages');
  assert.equal(mac.NUGET_HTTP_CACHE_PATH, '/member/.local/share/NuGet/http-cache');
  assert.equal(mac.NUGET_SCRATCH, '/tmp/member/NuGetScratch');
  const linux = nativeDependencyCaches(
    { XDG_CACHE_HOME: '/cache', XDG_DATA_HOME: '/data' },
    { platform: 'linux', home: '/member', temporary: '/tmp', username: 'member' },
  );
  assert.equal(linux.npm_config_devdir, '/cache/node-gyp');
  assert.equal(linux.NUGET_HTTP_CACHE_PATH, '/data/NuGet/http-cache');
  assert.equal(linux.NUGET_SCRATCH, '/tmp/NuGetScratchmember');
  const win = nativeDependencyCaches(
    { LOCALAPPDATA: 'C:/Local' },
    { platform: 'win32', home: 'C:/Member', temporary: 'C:/Temp' },
  );
  assert.equal(win.npm_config_devdir, path.win32.join('C:/Local', 'node-gyp/Cache'));
  assert.equal(win.NUGET_HTTP_CACHE_PATH, path.win32.join('C:/Local', 'NuGet/v3-cache'));
  const override = nativeDependencyCaches({
    npm_config_devdir: '/headers',
    CP_CACHE_DIR: '/pods',
    NUGET_PACKAGES: '/packages',
    NUGET_HTTP_CACHE_PATH: '/http',
    NUGET_SCRATCH: '/locks',
  });
  assert.equal(override.npm_package_config_node_gyp_devdir, '/headers');
  assert.equal(override.NUGET_SCRATCH, '/locks');
  assert.equal(override.CP_CACHE_DIR, '/pods');
});
test('嵌套入口保持共享下载目录，产品 XDG 与临时状态仍私有', () => {
  const first = localEnvironment({ ...process.env, PRESSAY_SOCKET_SAFE_TMPDIR: '' }, codeRoot),
    second = localEnvironment(first, codeRoot);
  for (const key of [
    'npm_config_devdir',
    'npm_package_config_node_gyp_devdir',
    'CP_CACHE_DIR',
    'NUGET_PACKAGES',
    'NUGET_HTTP_CACHE_PATH',
    'NUGET_SCRATCH',
  ]) {
    assert.equal(first[key], second[key], key);
    assert.ok(!first[key].startsWith(path.resolve(codeRoot) + path.sep), key);
  }
  for (const key of ['XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'TMPDIR'])
    assert.ok(first[key].startsWith(path.resolve(codeRoot) + path.sep), key);
});

test('NuGet 使用产品配置，下载锁随共享缓存固定', () => {
  const environment = localEnvironment({}, codeRoot),
    nested = localEnvironment(environment, codeRoot);
  assert.equal(environment.NUGET_SCRATCH, nested.NUGET_SCRATCH);
  assert.ok(environment.RestoreConfigFile.startsWith(codeRoot));
  assert.match(readFileSync(environment.RestoreConfigFile, 'utf8'), /<clear\s*\/>/u);
});
