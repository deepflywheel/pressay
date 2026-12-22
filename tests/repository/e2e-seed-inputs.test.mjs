import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installationSources } from '../../scripts/verification/e2e/seed-inputs.mjs';

test('依赖镜像校验范围包含安装入口、间接缓存配置和工具链脚本，不引入格式化与应用构建脚本', () => {
  const inputs = installationSources(path.resolve(import.meta.dirname, '../..'));
  for (const source of [
    'runtime/product-command.mjs',
    'runtime/local-environment.mjs',
    'development/cache/electron-cache.mjs',
    'development/cache/package-manager-cache.mjs',
    'development/cache/NuGet.Config',
    'verification/e2e/electron-seed.mjs',
    'verification/e2e/desktop-mirror-inputs.mjs',
    'toolchain/scripts/e2e-vm/df-macos-e2e',
    'toolchain/scripts/e2e-vm/provision-base.sh',
  ])
    assert.ok(inputs.includes('scripts/' + source), source);
  assert.equal(inputs.includes('scripts/format.mjs'), false);
  assert.equal(inputs.includes('scripts/toolchain/scripts/app-build.mjs'), false);
});

test('安装入口新增循环、转导出和动态依赖时纳入全部文件，越界或缺失输入拒绝生成缓存键', (t) => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'seed-inputs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'nested'));
  fs.writeFileSync(path.join(root, 'entry.mjs'), "export { run } from './nested/run.mjs'");
  fs.writeFileSync(
    path.join(root, 'nested/run.mjs'),
    "import '../entry.mjs'; export const run = () => import('../extra.mjs');",
  );
  const inputs = () => installationSources(root, ['entry.mjs']);
  assert.throws(inputs, /ENOENT/u);
  fs.writeFileSync(path.join(root, 'extra.mjs'), "throw new Error('never run')");
  assert.deepEqual(inputs(), ['entry.mjs', 'extra.mjs', path.join('nested', 'run.mjs')]);
  fs.writeFileSync(path.join(root, 'extra.mjs'), "import '../outside.mjs';");
  assert.throws(inputs, /越界/u);
});
