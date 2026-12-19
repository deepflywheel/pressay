import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import {
  hostInputManifest,
  nativeHostInputs,
  packHostWorkspace,
  verifyHostInputs,
} from '../../scripts/repository/host-inputs.mjs';
import { mirrorFilters } from '../../scripts/verification/e2e/desktop-mirror-inputs.mjs';

function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-host-inputs-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'source');
  const extracted = path.join(directory, 'guest');
  const archive = path.join(directory, 'workspace.tar');
  mkdirSync(extracted);
  const create = (relative, data = 'fixture') => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  function link(relative, target) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    symlinkSync(path.relative(path.dirname(file), path.join(root, target)), file);
  }
  const desktop = 'apps/desktop/node_modules';
  const vitest = 'node_modules/.pnpm/vitest@1_peer@2/node_modules';
  const helper = 'node_modules/.pnpm/@scope+helper@2/node_modules/@scope/helper';
  const shell = 'artifacts/desktop/runtime-shells/e2e';
  for (const file of [
    'config/ci.json',
    'scripts/runtime/run-local.mjs',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'apps/desktop/scripts/desktop-artifacts.mjs',
    'apps/desktop/scripts/verification/host-probe.mjs',
    'apps/desktop/vitest.host.config.ts',
    'apps/desktop/tests/host/macos/swift-probes.ts',
    desktop + '/.bin/vitest',
    desktop + '/electron/dist/Electron.app/Contents/MacOS/Electron',
    'artifacts/desktop/dist-e2e/main/index.js',
    shell + '/Pressay E2E.app/Contents/MacOS/Pressay E2E',
    shell + '/stamp.json',
    'artifacts/shared/packages/contracts/dist/index.js',
    ...nativeHostInputs,
  ])
    create(file);
  create('package.json', '{}');
  create(
    'apps/desktop/package.json',
    JSON.stringify({
      dependencies: { '@pressay/contracts': 'workspace:*' },
      devDependencies: { vitest: '1', electron: '1' },
    }),
  );
  create(
    'packages/contracts/package.json',
    '{"main":"./dist/index.js","dependencies":{"leaf":"1"}}',
  );
  create('packages/contracts/node_modules/leaf/package.json', '{"main":"index.cjs"}');
  create('packages/contracts/node_modules/leaf/index.cjs', 'module.exports = 42;');
  create('artifacts/shared/packages/contracts/package.json', '{"type":"module"}');
  link('artifacts/shared/packages/contracts/node_modules', 'packages/contracts/node_modules');
  create(desktop + '/electron/package.json', '{}');
  create(vitest + '/vitest/package.json', '{}');
  create(helper + '/package.json', '{}');
  create(helper + '/文件 名.txt');
  link(desktop + '/vitest', vitest + '/vitest');
  link(vitest + '/@scope/helper', helper);
  link(desktop + '/@pressay/contracts', 'packages/contracts');
  link('packages/contracts/dist', 'artifacts/shared/packages/contracts/dist');
  return { root, archive, extracted, create, link, helper, vitest, desktop };
}

test('宿主归档解包后仍可通过 pnpm 和工作区软链接读取传递依赖和编译产物，统计与实际文件一致', (t) => {
  const { root, archive, extracted, create, helper, vitest } = fixture(t);
  const excluded = [
    'apps/desktop/.env.local',
    'scripts/key.pem',
    'config/local.env',
    'config/custom.local.json',
    'packages/contracts/code/unrelated',
    'packages/contracts/releases/unrelated',
    'apps/desktop/native/mac-helper/.build/temp',
    'apps/desktop/dist/index.js',
    'node_modules/.cache/temp',
    'node_modules/.pnpm/unrelated/node_modules/unused/other',
    'artifacts/desktop/native/mac-helper/temporary',
    'artifacts/shared/packages/contracts/cache/temp',
  ];
  for (const file of excluded) create(file);
  const metrics = packHostWorkspace(root, archive);
  execFileSync('tar', ['-xf', archive, '-C', extracted]);
  verifyHostInputs(extracted);
  const restored = hostInputManifest(extracted);
  assert.deepEqual(restored, hostInputManifest(root));
  assert.equal(metrics.files, restored.files);
  assert.equal(metrics.bytes, restored.bytes);
  assert.equal(metrics.archiveBytes, statSync(archive).size);
  assert.equal(metrics.links, 5);
  assert.ok(metrics.durationMs >= 0);
  assert.equal(
    readFileSync(path.join(extracted, vitest, '@scope/helper/文件 名.txt'), 'utf8'),
    'fixture',
  );
  assert.ok(existsSync(path.join(extracted, helper, 'package.json')));
  assert.equal(
    readFileSync(
      path.join(extracted, 'apps/desktop/node_modules/@pressay/contracts/dist/index.js'),
      'utf8',
    ),
    'fixture',
  );
  for (const file of excluded) assert.equal(existsSync(path.join(extracted, file)), false, file);
});

test('宿主清单与桌面端到端镜像对齐三项原生产物，删除任一项即阻断', (t) => {
  const { root } = fixture(t);
  const rules = mirrorFilters(root);
  for (const file of nativeHostInputs) {
    assert.ok(rules.includes('+ /' + file));
    rmSync(path.join(root, file));
    assert.throws(() => verifyHostInputs(root), /Missing macOS host input/u);
    writeFileSync(path.join(root, file), 'fixture');
  }
});

test('变更 pnpm 依赖指向后新目标进入宿主归档、旧目标退出，断链时拒绝继续', (t) => {
  const { root, create, link, helper, vitest } = fixture(t);
  const previous = vitest + '/@scope/helper';
  const next = 'node_modules/.pnpm/@scope+helper@3/node_modules/@scope/helper';
  rmSync(path.join(root, previous));
  create(next + '/package.json', '{}');
  link(previous, next);
  const { entries } = hostInputManifest(root);
  assert.ok(entries.includes(next + '/package.json'));
  assert.ok(!entries.includes(helper + '/package.json'));
  rmSync(path.join(root, next), { recursive: true });
  assert.throws(() => hostInputManifest(root), /ENOENT/u);
});

test('工作区编译入口缺失或链接指向工作区外时宿主输入检查失败', (t) => {
  const { root } = fixture(t);
  rmSync(path.join(root, 'artifacts/shared/packages/contracts/dist/index.js'));
  assert.throws(() => verifyHostInputs(root), /Missing macOS host input/u);
  symlinkSync('../../private-config', path.join(root, 'config/external'));
  assert.throws(() => hostInputManifest(root), /Non-portable macOS host link/u);
});

test('解包后的编译产物通过真实路径加载运行时依赖，移除相邻依赖链接后预检失败', (t) => {
  const { root, create, archive, extracted } = fixture(t);
  create(
    'artifacts/shared/packages/contracts/dist/index.js',
    "import value from 'leaf'; console.log(value);",
  );
  packHostWorkspace(root, archive);
  execFileSync('tar', ['-xf', archive, '-C', extracted]);
  const output = execFileSync(
    process.execPath,
    ['apps/desktop/node_modules/@pressay/contracts/dist/index.js'],
    {
      cwd: extracted,
      encoding: 'utf8',
    },
  );
  assert.equal(output.trim(), '42');
  rmSync(path.join(extracted, 'artifacts/shared/packages/contracts/node_modules'));
  assert.throws(() => verifyHostInputs(extracted), /Missing macOS host input.*leaf/u);
});
