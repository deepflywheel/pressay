import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { codeRoot, localEnvironment } from '../../scripts/runtime/local-environment.mjs';
import {
  databaseIdentity,
  databaseEnvironment,
} from '../../scripts/development/development-database.mjs';
import {
  assertResetConfirmed,
  parseInvocation,
} from '../../scripts/toolchain/scripts/dev-postgres.mjs';
import { assertOwnedDatabase } from '../../scripts/repository/database.mjs';
import {
  assertComponentInput,
  assertOwnedInput,
} from '../../scripts/toolchain/scripts/input-boundary.mjs';
import { findDerivedAssetDrift } from '../../scripts/toolchain/scripts/sync-control-plane-assets.mjs';
import { turboCacheDirectory } from '../../scripts/toolchain/scripts/turbo.mjs';
import { pressayCoverage } from '../../scripts/toolchain/scripts/vitest-coverage.mjs';
import archiveCiSummary from '../../scripts/repository/ci-summary.mjs';
import { cachedBuild } from '../../scripts/toolchain/scripts/build-cache/index.mjs';
import {
  channelProduct,
  loadProductCapability,
} from '../../scripts/toolchain/scripts/product-integration.mjs';

import { DEFAULT_COMMAND } from '../../scripts/repository/host-run.mjs';

const root = path.resolve(codeRoot);
const artifacts = path.resolve(codeRoot, 'artifacts');
const manifest = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json')));
test('Root commands use unprefixed names and registered local scripts', () => {
  const { scripts, dfLocalScripts } = manifest;
  for (const [name, command] of Object.entries(scripts)) {
    assert.ok(!name.startsWith(manifest.name + ':'), name);
    assert.ok(!['install', 'setup', 'doctor', 'deploy'].includes(name), name);
    const local = /run-local\.mjs (?:--strip-arg-separator )?--script (\S+)$/u.exec(command);
    if (local) {
      assert.equal(local[1], name);
      assert.ok(Object.hasOwn(dfLocalScripts, name), name);
    }
  }
  const launcher = 'node scripts/runtime/product-command.mjs ';
  assert.equal(scripts['deps:install'], launcher + 'install');
  assert.equal(scripts.dev, launcher + 'matrix:dev');
  assert.equal(scripts['dev:stream'], launcher + 'matrix:dev --stream');
  assert.equal(scripts['dev:stop'], launcher + 'matrix:dev --stop');
  for (const name of ['deploy:run', 'dev:mobile:ios', 'dev:mobile:android'])
    assert.equal(scripts[name], 'node scripts/runtime/run-local.mjs --script ' + name);
});

test('Development sessions load the server environment and run the worker without re-entering pnpm dev', () => {
  const plan = loadProductCapability('pressay', 'dev');
  for (const stream of [false, true]) {
    const script = stream ? 'dev:stream' : 'dev';
    assert.ok(Object.hasOwn(manifest.dfLocalScripts, script));
    assert.deepEqual(plan({ withEnv: (...args) => args }, { stream }), [
      [
        'pressay',
        'server',
        [process.execPath, 'scripts/runtime/run-local.mjs', '--script', script],
      ],
    ]);
  }
});

test('The local runner finds workspace tools without a pnpm-provided PATH', () => {
  const child = spawnSync(
    process.execPath,
    [
      'scripts/runtime/run-local.mjs',
      'cross-env DF_TEST_LOCAL_BIN=ok node -p process.env.DF_TEST_LOCAL_BIN',
    ],
    {
      cwd: root,
      env: { ...process.env, PATH: path.dirname(process.execPath) },
      encoding: 'utf8',
    },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'ok');
});

test('同一组件的覆盖率运行各自清理和写入报告目录', () => {
  const first = pressayCoverage('server', [], {});
  const second = pressayCoverage('server', [], {});
  for (const { clean, reportsDirectory } of [first, second]) {
    assert.equal(clean, true);
    assert.equal(
      path.dirname(path.resolve(reportsDirectory)),
      path.join(artifacts, 'coverage', 'server'),
    );
  }
  assert.notEqual(first.reportsDirectory, second.reportsDirectory);
});

test('派生资产比较覆盖一致、漂移与缺失的目标文件', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pressay-derived-assets-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'source'), '原始内容');
  fs.writeFileSync(path.join(directory, 'current'), '原始内容');
  fs.writeFileSync(path.join(directory, 'stale'), '旧内容');
  const assets = ['current', 'stale', 'missing'].map((target) => ({ source: 'source', target }));
  assert.deepEqual(
    [...findDerivedAssetDrift(directory, assets)].map(({ asset, source }) => [
      asset.target,
      source.toString(),
    ]),
    [
      ['stale', '原始内容'],
      ['missing', '原始内容'],
    ],
  );
});

test('Host 通道只解析本产品声明，运行与初始化适配都能加载', () => {
  assert.match(DEFAULT_COMMAND, /scripts\/runtime\/run-local\.mjs/u);
  assert.match(DEFAULT_COMMAND, /vitest --run/u);
  assert.match(DEFAULT_COMMAND, /host-probe\.mjs/u);
  assert.doesNotMatch(DEFAULT_COMMAND, /pnpm/u);
  assert.equal(channelProduct('host', 'pressay'), 'pressay');
  assert.equal(channelProduct('e2e', 'pressay'), 'pressay');
  assert.throws(() => channelProduct('unknown', 'pressay'), /未声明/u);
  assert.throws(() => channelProduct('host', 'other'), /owner/u);
  for (const capability of ['host-run', 'host-provision']) {
    assert.equal(typeof loadProductCapability('pressay', capability), 'function');
  }
});
test('命令状态进入产品，Turbo 空值与相对覆盖按调用位置规范化', () => {
  const env = localEnvironment(
    { ...process.env, TURBO_CACHE_DIR: '', PRESSAY_SOCKET_SAFE_TMPDIR: '' },
    codeRoot,
  );
  for (const key of [
    'TMPDIR',
    'TMP',
    'TEMP',
    'XDG_CACHE_HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'GRADLE_USER_HOME',
    'ANDROID_USER_HOME',
    'CP_HOME_DIR',
    'BUNDLE_USER_HOME',
    'BUNDLE_USER_CACHE',
    'TART_HOME',
    'DF_PORTS_LEASE_FILE',
    'DEV_LOG_DIR',
  ]) {
    assert.ok(env[key].startsWith(path.resolve(codeRoot) + path.sep), key);
  }
  assert.equal(env.TURBO_CACHE_DIR, path.join(os.homedir(), '.cache/deepflywheel/turbo'));
  assert.ok(!env.CP_CACHE_DIR.startsWith(path.resolve(codeRoot) + path.sep));
  assert.ok(!env.NUGET_PACKAGES.startsWith(path.resolve(codeRoot) + path.sep));
  assert.equal(env.RCT_SKIP_CACHES, '1');
  assert.equal(localEnvironment({ ...env, RCT_SKIP_CACHES: '0' }, codeRoot).RCT_SKIP_CACHES, '1');
  assert.ok(
    env.JAVA_TOOL_OPTIONS.includes(`-Djava.io.tmpdir="${env.TMPDIR.replaceAll('\\', '/')}"`),
  );
  assert.ok(env.JAVA_TOOL_OPTIONS.includes('kotlin.daemon.options="runFilesPath='));
  assert.equal(
    localEnvironment(env, codeRoot).JAVA_TOOL_OPTIONS,
    env.JAVA_TOOL_OPTIONS,
    '嵌套入口不重复注入',
  );
  assert.ok(
    localEnvironment(
      { ...env, JAVA_TOOL_OPTIONS: '-Dfixture=true' },
      codeRoot,
    ).JAVA_TOOL_OPTIONS.startsWith('-Dfixture=true '),
  );
  assert.equal(
    turboCacheDirectory({ TURBO_CACHE_DIR: 'cache' }, { cwd: codeRoot }),
    path.join(codeRoot, 'cache'),
  );
  assert.throws(() => localEnvironment({}, path.dirname(root)), /必须在 Pressay/u);
  const declared = localEnvironment(
    {
      ...process.env,
      PRESSAY_SOCKET_SAFE_TMPDIR: path.join(os.tmpdir(), 'pressay-release-fixture'),
    },
    codeRoot,
  );
  for (const key of ['TMPDIR', 'TMP', 'TEMP'])
    assert.equal(
      declared[key],
      path.join(os.tmpdir(), 'pressay-release-fixture'),
      '发布事务声明的短路径临时目录优先',
    );
  assert.ok(
    declared.JAVA_TOOL_OPTIONS.includes(
      `-Djava.io.tmpdir="${declared.TMPDIR.replaceAll('\\', '/')}"`,
    ),
  );
  assert.throws(
    () => localEnvironment({ ...process.env, PRESSAY_SOCKET_SAFE_TMPDIR: 'relative' }, codeRoot),
    /必须是绝对路径/u,
  );
  assert.throws(
    () => assertOwnedInput(root, path.join(root, 'unrelated/tools/scripts/turbo.mjs')),
    /越界/u,
  );
  assertOwnedInput(root, path.join(root, 'packages/speech/releases/0.6.0/package.tgz'));
});

test('产品 exec 在产品目录执行并以调用目录解析相对 Turbo 覆盖', () => {
  const env = { ...process.env, TURBO_CACHE_DIR: 'relative-cache' };
  delete env.INIT_CWD;
  delete env.PRESSAY_SOCKET_SAFE_TMPDIR;
  const child = spawnSync(
    process.execPath,
    [
      path.join(codeRoot, 'scripts/runtime/product-command.mjs'),
      'exec',
      '--',
      'node',
      '-e',
      'console.log(JSON.stringify({cwd:process.cwd(),cache:process.env.TURBO_CACHE_DIR,tmp:process.env.TMPDIR}))',
    ],
    { cwd: root, env, encoding: 'utf8' },
  );
  assert.equal(child.status, 0, child.stderr);
  const actual = JSON.parse(child.stdout);
  assert.equal(actual.cwd, path.resolve(codeRoot));
  assert.equal(actual.cache, path.join(root, 'relative-cache'));
  assert.ok(actual.tmp.startsWith(artifacts + path.sep));
});

test('Database help refers to the registered reset command and still requires confirmation', () => {
  assert.throws(() => parseInvocation([]), /pnpm db:</u);
  assert.throws(() => assertResetConfirmed('reset', []), /pnpm db:reset --yes/u);
  assert.doesNotThrow(() => assertResetConfirmed('reset', ['--yes']));
  assert.ok(Object.hasOwn(manifest.scripts, 'db:reset'));
});

test('数据库只接管当前 worktree 的 bind mount，不触碰旧卷与其他 worktree', () => {
  const identity = databaseIdentity();
  assertOwnedDatabase(
    [{ Name: '/pressay-postgres', Mounts: [{ Type: 'bind', Source: identity.data }] }],
    identity,
  );
  assert.throws(
    () =>
      assertOwnedDatabase(
        [
          {
            Name: '/pressay-postgres',
            Mounts: [{ Type: 'volume', Source: '/var/lib/docker/volumes/old' }],
          },
        ],
        identity,
      ),
    /先备份并迁移/u,
  );
  const env = databaseEnvironment({ DATABASE_URL: 'postgres://user:pass@127.0.0.1:5437/pressay' });
  assert.equal(new URL(env.DATABASE_URL).port, String(identity.port));
  assert.equal(
    databaseEnvironment({ DATABASE_URL: 'postgres://user:pass@remote:5432/pressay' }).DATABASE_URL,
    'postgres://user:pass@remote:5432/pressay',
  );
});

test('外部 CI 的成功和失败均归档到当前产品，旧成功不能覆盖新失败', () => {
  const temp = fs.mkdtempSync(path.join(artifacts, 'ci-handoff-'));
  try {
    const summary = { head: 'a'.repeat(40), products: ['pressay'], status: 'passed' };
    const file = archiveCiSummary({ summary, root: temp });
    assert.equal(JSON.parse(fs.readFileSync(file)).status, 'passed');
    archiveCiSummary({ summary: { ...summary, status: 'failed' }, root: temp });
    assert.equal(JSON.parse(fs.readFileSync(file)).status, 'failed');
    assert.throws(
      () => archiveCiSummary({ summary: { ...summary, head: '../escape' }, root: temp }),
      /身份无效/u,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('真实 Turbo 跨 checkout 恢复且源码、文件集合、环境和工具链变化均失效，失败不缓存', async () => {
  const temp = fs.mkdtempSync(path.join(artifacts, 'layout-cache-'));
  const cache = path.join(temp, 'cache');
  const setup = (name) => {
    const repo = path.join(temp, name),
      code = path.join(repo),
      pkg = path.join(code, 'packages/example');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(
      path.join(code, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        private: true,
        type: 'module',
        packageManager: manifest.packageManager,
        devDependencies: { typescript: manifest.devDependencies.typescript },
      }),
    );
    fs.symlinkSync(
      path.join(codeRoot, 'node_modules'),
      path.join(code, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    fs.cpSync(path.join(codeRoot, 'scripts/toolchain'), path.join(code, 'scripts/toolchain'), {
      recursive: true,
    });
    fs.writeFileSync(path.join(code, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    fs.writeFileSync(path.join(code, 'pnpm-workspace.yaml'), 'packages: [packages/*]\n');
    fs.writeFileSync(path.join(code, '.npmrc'), '');
    fs.writeFileSync(
      path.join(pkg, 'package.json'),
      JSON.stringify({
        name: 'example',
        version: '1.0.0',
        type: 'module',
        dfLibraryBuild: { outputs: ['dist'] },
      }),
    );
    fs.writeFileSync(path.join(pkg, 'input.txt'), 'one');
    fs.writeFileSync(
      path.join(pkg, 'build.mjs'),
      `import fs from 'node:fs'; if(process.env.FAIL==='1')throw Error('planned failure'); const output = process.argv[2] ?? 'dist'; fs.mkdirSync(output,{recursive:true}); fs.writeFileSync(output + '/out.txt',fs.readFileSync('input.txt','utf8')+process.env.VALUE); fs.mkdirSync('node_modules',{recursive:true});fs.appendFileSync('node_modules/executions','x');`,
    );
    return { repo, pkg };
  };
  const a = setup('a'),
    b = setup('b');
  const run = (fixture, overrides = {}) =>
    cachedBuild({
      repositoryRoot: fixture.repo,
      packageRoot: fixture.pkg,
      name: 'fixture',
      command: [process.execPath, 'build.mjs'],
      outputs: ['dist'],
      environment: ['VALUE', 'FAIL'],
      toolchain: overrides.toolchain ?? { compiler: 'one' },
      env: { ...process.env, TURBO_CACHE_DIR: cache, VALUE: 'a', ...overrides.env },
    });
  try {
    assert.equal((await run(a)).cached, false);
    fs.mkdirSync(path.join(b.pkg, 'ios/Pods/Headers'), { recursive: true });
    fs.symlinkSync(
      path.join(temp, 'missing-generated-header'),
      path.join(b.pkg, 'ios/Pods/Headers/Generated'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    for (const directory of ['.cxx', '.kotlin']) {
      fs.mkdirSync(path.join(b.pkg, directory));
      fs.writeFileSync(path.join(b.pkg, directory, 'state'), 'generated');
    }
    assert.equal((await run(b)).cached, true);
    assert.equal(
      fs.existsSync(path.join(b.pkg, 'node_modules/executions')),
      false,
      '恢复不执行编译',
    );
    assert.equal(fs.readFileSync(path.join(b.pkg, 'dist/out.txt'), 'utf8'), 'onea');
    fs.writeFileSync(path.join(b.pkg, 'ios/Podfile.lock'), 'locked native dependency');
    assert.equal((await run(b)).cached, false, '原生锁文件仍是实际输入');
    fs.writeFileSync(path.join(b.pkg, 'input.txt'), 'two');
    assert.equal((await run(b)).cached, false);
    fs.writeFileSync(path.join(b.pkg, 'added.txt'), 'new');
    assert.equal((await run(b)).cached, false);
    fs.rmSync(path.join(b.pkg, 'added.txt'));
    assert.equal((await run(b)).cached, true);
    assert.equal((await run(b, { env: { VALUE: 'b' } })).cached, false);
    assert.equal((await run(b, { toolchain: { compiler: 'two' } })).cached, false);
    await assert.rejects(run(b, { env: { FAIL: '1' } }), /失败/u);
    assert.equal((await run(b, { env: { DF_BUILD_CACHE: 'off' } })).cached, false);
    assert.equal(fs.readFileSync(path.join(b.pkg, 'dist/out.txt'), 'utf8'), 'twoa');

    const outputDirectory = '../../artifacts/desktop';
    const artifact = (fixture) => path.join(fixture.pkg, outputDirectory, 'dist/out.txt');
    const runExternal = (fixture, directory = outputDirectory) =>
      cachedBuild({
        repositoryRoot: fixture.repo,
        packageRoot: fixture.pkg,
        name: 'artifact-fixture',
        command: [process.execPath, 'build.mjs', `${directory}/dist`],
        outputs: ['dist'],
        outputDirectory: directory,
        environment: ['VALUE'],
        env: { ...process.env, TURBO_CACHE_DIR: cache, VALUE: 'a' },
      });
    const sameSource = setup('external');
    assert.equal((await runExternal(a)).cached, false);
    assert.equal((await runExternal(a)).materialized, true);
    assert.equal((await runExternal(sameSource)).cached, true);
    assert.equal(fs.readFileSync(artifact(sameSource), 'utf8'), 'onea');
    assert.equal(fs.existsSync(path.join(sameSource.pkg, 'dist')), false);
    await assert.rejects(
      runExternal(a, '../../apps/web'),
      /外置缓存输出必须位于 Pressay artifacts/u,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('应用只能读自己的目录，共享包不能经软链接反向读取应用', () => {
  const sandbox = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), 'pressay-boundary-')),
  );
  try {
    const code = path.join(sandbox);
    const desktop = path.join(code, 'apps/desktop');
    const web = path.join(code, 'apps/web');
    const shared = path.join(code, 'packages/assets');
    for (const directory of [desktop, web, shared]) fs.mkdirSync(directory, { recursive: true });
    const asset = path.join(web, 'asset.png');
    fs.writeFileSync(asset, '');
    const alias = path.join(shared, 'alias.png');
    fs.symlinkSync(asset, alias);
    assertComponentInput(sandbox, web, asset);
    assertComponentInput(sandbox, desktop, shared);
    assert.throws(
      () => assertComponentInput(sandbox, desktop, asset),
      /apps\/desktop → apps\/web/u,
    );
    assert.throws(
      () => assertComponentInput(sandbox, shared, alias),
      /packages\/assets → apps\/web/u,
    );
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
