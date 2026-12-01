import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareBundlerDownloadCache } from '../../scripts/development/cache/bundler-download-cache.mjs';
import { codeRoot } from '../../scripts/runtime/local-environment.mjs';

test('两个 home 共享下载件，安装、配置、插件与扩展仍独立，嵌套调用路径稳定', (t) => {
  const parent = path.resolve(codeRoot, 'artifacts/commands/verify/tmp');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'bundler-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const shared = path.join(root, 'shared'),
    a = path.join(root, 'first'),
    b = path.join(root, 'second');
  fs.mkdirSync(path.join(a, 'cache/gems'), { recursive: true });
  fs.writeFileSync(path.join(a, 'cache/gems/legacy.gem'), 'old');
  const first = prepareBundlerDownloadCache(a, { DF_BUNDLER_DOWNLOAD_CACHE_ROOT: shared }),
    second = prepareBundlerDownloadCache(b, first);
  assert.equal(first.DF_BUNDLER_DOWNLOAD_CACHE_ROOT, second.DF_BUNDLER_DOWNLOAD_CACHE_ROOT);
  fs.writeFileSync(path.join(first.BUNDLE_USER_CACHE, 'gems/probe.gem'), 'download');
  assert.equal(
    fs.readFileSync(path.join(second.BUNDLE_USER_CACHE, 'gems/probe.gem'), 'utf8'),
    'download',
  );
  assert.ok(
    fs.readdirSync(path.join(a, 'cache')).some((name) => name.startsWith('gems.previous-')),
  );
  assert.ok(!fs.existsSync(path.join(shared, 'gems/legacy.gem')), '不盲目导入未知下载件');
  fs.mkdirSync(path.join(first.BUNDLE_USER_CACHE, 'extensions'), { recursive: true });
  fs.writeFileSync(path.join(first.BUNDLE_USER_CACHE, 'extensions/private.so'), 'build');
  assert.ok(!fs.existsSync(path.join(second.BUNDLE_USER_CACHE, 'extensions/private.so')));
  for (const key of [
    'BUNDLE_USER_CONFIG',
    'BUNDLE_USER_PLUGIN',
    'BUNDLE_APP_CONFIG',
    'BUNDLE_PATH',
  ])
    assert.notEqual(first[key], second[key], key);
  assert.equal(first.BUNDLE_GLOBAL_GEM_CACHE, 'true');
  assert.equal(first.BUNDLE_DISABLE_SHARED_GEMS, 'true');
  assert.throws(
    () => prepareBundlerDownloadCache(a, { DF_BUNDLER_DOWNLOAD_CACHE_ROOT: path.join(a, 'cache') }),
    /私有 home/u,
  );
});
