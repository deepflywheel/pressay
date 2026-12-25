import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';

import {
  assertResourceLockContext,
  spawnWithResourceLocks,
  lockedCommand,
  resourceLockPath,
} from '../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

test('资源锁子进程继承调用方给出的产品环境', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-lock-environment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.notEqual(
    resourceLockPath('worktree', root),
    resourceLockPath('worktree', process.cwd()),
    '预检已持有调用方仓库锁，自测必须派生自己的 worktree 身份',
  );
  const result = spawnWithResourceLocks(
    process.execPath,
    ['-e', 'process.stdout.write(process.env.DF_TEST_PRODUCT_STATE)'],
    {
      cwd: root,
      resources: ['darwin', 'win32'].includes(process.platform) ? ['worktree'] : [],
      env: { ...process.env, DF_TEST_PRODUCT_STATE: '/product/local-state' },
      stdio: 'pipe',
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '/product/local-state');
});

test('产品资源锁区分宿主资源与 worktree 输出', () => {
  assert.equal(
    resourceLockPath('windows-host', '/work/a'),
    resourceLockPath('windows-host', '/work/b'),
  );
  assert.notEqual(resourceLockPath('worktree', '/work/a'), resourceLockPath('worktree', '/work/b'));
  assert.throws(() => resourceLockPath('../guest', '/work/a'), /resource/u);
});

test('多资源按稳定顺序嵌套 lockf，重复声明只取得一次', () => {
  const root = '/work/pressay';
  const plan = lockedCommand(
    '/usr/bin/node',
    ['gate.mjs'],
    ['windows-host', 'worktree', 'windows-host'],
    root,
  );
  const worktreeLock = resourceLockPath('worktree', root);
  const windowsLock = resourceLockPath('windows-host', root);
  assert.deepEqual(plan.resources, ['windows-host', 'worktree']);
  assert.equal(plan.executable, '/usr/bin/lockf');
  assert.deepEqual(plan.args, [
    '-k',
    windowsLock,
    '/usr/bin/lockf',
    '-k',
    worktreeLock,
    '/usr/bin/node',
    'gate.mjs',
  ]);
  assert.equal(path.basename(worktreeLock).startsWith('deepflywheel-pressay-worktree-'), true);
});

test('任务 TMPDIR 不改变产品资源锁目录与锁身份', () => {
  if (process.platform !== 'darwin') return;
  const script = `import {resourceLockPath} from ${JSON.stringify(new URL('../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs', import.meta.url).href)};console.log(resourceLockPath('windows-host','/work/a'));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TMPDIR: '/a/task-specific-directory' },
    encoding: 'utf8',
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), resourceLockPath('windows-host', '/work/a'));
  assert.equal(
    path.dirname(child.stdout.trim()),
    path.resolve(import.meta.dirname, '../../artifacts/commands/verify/locks'),
  );
});

test('workload 拒绝缺少、无关、已退出的父进程资源归属', () => {
  const root = '/work/pressay';
  const lock = resourceLockPath('worktree', root);
  const run = (text) => () => ({ status: 0, stdout: text });
  assert.throws(
    () =>
      assertResourceLockContext(['worktree'], root, {
        parentPid: 4,
        run: run('4 1 node workload.mjs'),
      }),
    /缺少资源/u,
  );
  assert.throws(
    () =>
      assertResourceLockContext(['worktree'], root, {
        parentPid: 4,
        run: run(`5 1 /usr/bin/lockf -k ${lock} node unrelated.mjs\n4 1 node workload.mjs`),
      }),
    /缺少资源/u,
  );
  assert.throws(
    () => assertResourceLockContext(['worktree'], root, { parentPid: 4, run: run('') }),
    /已退出/u,
  );
  assert.throws(
    () =>
      assertResourceLockContext(['worktree'], root, {
        parentPid: 4,
        run: run(`4 1 /usr/bin/lockf -k /unrelated /usr/bin/lockf -k ${lock} node runner.mjs`),
      }),
    /缺少资源/u,
  );
  assert.doesNotThrow(() =>
    assertResourceLockContext(['worktree'], root, {
      parentPid: 4,
      run: run(`4 3 node runner.mjs\n3 1 /usr/bin/lockf -k ${lock} node runner.mjs`),
    }),
  );
});

test('真实持锁父进程可核验，本机其他进程持锁不能替代父 runner', (t) => {
  if (!['darwin', 'win32'].includes(process.platform)) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-lock-context-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.notEqual(
    resourceLockPath('worktree', root),
    resourceLockPath('worktree', path.resolve('.')),
    '预检可能已经持有调用方仓库锁，自测必须派生自己的 worktree 身份',
  );
  const token = path.basename(root).toLowerCase();
  const resources = [`${token}-host`, `${token}-desktop`, 'worktree'];
  const moduleUrl = new URL(
    '../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs',
    import.meta.url,
  ).href;
  const command = `import {assertResourceLockContext} from ${JSON.stringify(moduleUrl)};assertResourceLockContext(${JSON.stringify(resources)},${JSON.stringify(root)});console.log('owned');`;
  const owned = spawnWithResourceLocks(process.execPath, ['--input-type=module', '-e', command], {
    cwd: root,
    resources,
    stdio: 'pipe',
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: root },
    measureLock: true,
  });
  assert.equal(owned.status, 0, owned.stderr);
  assert.match(owned.stdout, /owned/u);
  assert.ok(Number.isFinite(owned.lockWaitMs) && owned.lockWaitMs >= 0);
  const unowned = spawnSync(process.execPath, ['--input-type=module', '-e', command], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DF_RESOURCE_LOCKED: '1' },
  });
  assert.notEqual(unowned.status, 0);
  assert.match(unowned.stderr, /缺少资源/u);
});

// This is the public lock identity before renaming, to prevent different processes from using the same lock.
test('通用命名保留既有全机锁和 worktree 锁文件身份', () => {
  assert.equal(
    path.basename(resourceLockPath('ios-host', '/work/a')),
    'deepflywheel-pressay-global-ios-host.lock',
  );
  assert.equal(
    path.basename(resourceLockPath('worktree', '/work/a')),
    process.platform === 'win32'
      ? 'deepflywheel-pressay-worktree-' +
          createHash('sha256')
            .update(path.resolve('/work/a').toLowerCase())
            .digest('hex')
            .slice(0, 16) +
          '.lock'
      : 'deepflywheel-pressay-worktree-d7f9747246691548.lock',
  );
});

test('两个 Windows 调度器以相反顺序申请相同资源时串行运行且保留退出码', async (t) => {
  if (process.platform !== 'win32') return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-lock-race-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = path.basename(root).toLowerCase();
  const url = new URL(
    '../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs',
    import.meta.url,
  );
  const launch = (resources) =>
    new Promise((resolve, reject) => {
      const work =
        "const fs = require('fs'); fs.writeFileSync('active','1',{flag:'wx'});setTimeout(()=>{fs.unlinkSync('active');process.exit(17)},650)";
      const source =
        'import {spawnWithResourceLocks as run} from ' +
        JSON.stringify(url.href) +
        ";process.exit(run(process.execPath,['-e'," +
        JSON.stringify(work) +
        '],{cwd:process.cwd(),resources:' +
        JSON.stringify(resources) +
        '}).status ?? 1)';
      const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
        cwd: root,
        windowsHide: true,
      });
      child.once('error', reject);
      child.once('close', resolve);
    });
  assert.deepEqual(
    await Promise.all([launch([token, 'worktree']), launch(['worktree', token])]),
    [17, 17],
  );
});
