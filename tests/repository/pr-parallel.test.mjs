import assert from 'node:assert/strict';
import test from 'node:test';
import { batches, schedule } from '../../scripts/verification/pr/parallel.mjs';
import { taskKey } from '../../scripts/verification/pr/reuse.mjs';
import { selectPullRequestScope } from '../../scripts/verification/pr/scope.mjs';
import { pressayPullRequestPlan } from '../../scripts/verification/pr/run.mjs';
import {
  workspacePackages,
  verificationStep,
} from '../../scripts/toolchain/scripts/verification.mjs';

const command = (name, ...resources) =>
  verificationStep('pressay', name, 'node', ['-e', 'process.exit(0)'], {
    resources: ['worktree', ...resources],
  });
const passed = { status: 'passed', exitCode: 0 };
test('预检和依赖构建隔开并发组，未知步骤独立执行', () => {
  const plan = [
    'preflight',
    'admin:verify',
    'mobile:verify',
    'unknown',
    'macos-host',
    'ios-host',
    'e2e',
  ].map((name) => command(name));
  assert.deepEqual(
    batches(plan).map((group) => group.length),
    [1, 2, 1, 3],
  );
  assert.deepEqual(batches(plan).flat(), plan);
});
test('桌面宿主和端到端测试互斥，iOS 和 Web 并行且结果按计划归档', async () => {
  const active = new Set();
  let high = 0;
  const plan = [
    command('macos-host', 'macos-desktop'),
    command('e2e', 'macos-desktop'),
    command('ios-host', 'ios-host'),
    command('web-e2e', 'browser'),
  ];
  const records = await schedule(
    plan,
    async (step) => {
      const key = step.resources.at(-1);
      assert.ok(!active.has(key));
      active.add(key);
      high = Math.max(high, active.size);
      await new Promise((resolve) => setImmediate(resolve));
      active.delete(key);
      return passed;
    },
    3,
  );
  assert.equal(high, 2);
  assert.deepEqual(
    records.map((r) => r.status),
    ['passed', 'passed', 'passed', 'passed'],
  );
  assert.deepEqual(
    records.map((r) => r.name),
    plan.map((s) => '验证 pressay/' + s.gateId),
  );
});
test('并发失败后等待在途任务收尾，不为未启动步骤生成通过记录', async () => {
  const plan = ['a', 'b', 'c'].map((name) => command(name));
  const results = await schedule(
    plan,
    async (step) => {
      if (step.gateId === 'a') throw new Error('failure');
      await new Promise((resolve) => setImmediate(resolve));
      return passed;
    },
    2,
  );
  assert.deepEqual(
    results.map((r) => r.status),
    ['failed', 'passed'],
  );
});
test('任务定义、输入树或环境变化均使复用失效，宿主与构建始终重跑', () => {
  const step = command('test:product');
  const key = taskKey(step, 'tree', 'env');
  assert.ok(key);
  assert.notEqual(key, taskKey({ ...step, environment: { flag: '1' } }, 'tree', 'env'));
  assert.notEqual(key, taskKey(step, 'changed', 'env'));
  assert.notEqual(key, taskKey(step, 'tree', 'changed'));
  for (const id of [
    'macos-host',
    'ios-host',
    'windows-helper',
    'e2e',
    'default',
    'app-deps-build',
    'preflight',
  ])
    assert.equal(taskKey(command(id), 'tree', 'env'), null);
});
test('桌面镜像脚本保留仓库回归和桌面门禁，叠加移动端或公共输入后按并集验证', () => {
  const packages = workspacePackages();
  const select = (...files) =>
    selectPullRequestScope(
      ['scripts/verification/e2e/desktop-mirror-inputs.mjs', ...files],
      packages,
      packages,
    );
  const scope = select();
  assert.deepEqual(scope.apps, ['desktop']);
  const ids = pressayPullRequestPlan(scope, packages).map((s) => s.gateId);
  for (const id of ['repository-tests', 'macos-host', 'desktop:verify', 'e2e'])
    assert.ok(ids.includes(id));
  assert.deepEqual(select('apps/mobile/android/example.kt').platforms, ['android', 'macos']);
  assert.equal(select('scripts/unknown.mjs').full, true);
});

test('客机探针仅重试明确的通信错误，重复失败三次或校验失败时阻断', async () => {
  const { probeGuest } = await import('../../scripts/toolchain/scripts/windows-host/channel.mjs');
  let calls = 0;
  const unavailable = () => {
    calls++;
    throw new Error(
      calls === 2
        ? 'exit=255\nPrlJob_GetResult: Invalid argument'
        : 'exit=255\nPrlJob_GetRetCode: Invalid argument',
    );
  };
  const wait = () => {};
  assert.equal(await probeGuest(() => (calls === 0 ? unavailable() : 'ok'), wait), 'ok');
  calls = 0;
  await assert.rejects(probeGuest(unavailable, wait), /Invalid argument/u);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(
    probeGuest(() => {
      calls++;
      throw new Error('exit=1');
    }, wait),
    /exit=1/u,
  );
  assert.equal(calls, 1);
});

test('客机幂等探针等待通信失败后须重获真实结果，连续三次通信失败仍阻断', async () => {
  const { probeGuest } = await import('../../scripts/toolchain/scripts/windows-host/channel.mjs');
  const failure = new Error(
    'exit=255\nPrlJob_Wait: Invalid argument. An invalid argument was passed.',
  );
  let attempts = 0;
  const probe = () => {
    if (++attempts !== 2) throw failure;
    return 'observed';
  };
  assert.equal(await probeGuest(probe, () => {}), 'observed');
  await assert.rejects(
    probeGuest(probe, () => {}),
    failure,
  );
  assert.equal(attempts, 5);
});

test('跨进程重复检查命中成功记录，改变环境或强制刷新时实际重跑', async () => {
  const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const cwd = mkdtempSync(join(tmpdir(), 'pressay-reuse-'));
  try {
    for (const file of [
      'scripts/verification/pr/reuse.mjs',
      'scripts/runtime/private-inputs.mjs',
    ]) {
      mkdirSync(join(cwd, file, '..'), { recursive: true });
      copyFileSync(new URL('../../' + file, import.meta.url), join(cwd, file));
    }
    writeFileSync(join(cwd, '.gitignore'), 'artifacts/\n');
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=CI', '-c', 'user.email=ci@example.invalid', 'commit', '-qm', 'fixture');
    const head = git('rev-parse', 'HEAD');
    const check = (id, env = {}) =>
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
 import {withReceipt} from './scripts/verification/pr/reuse.mjs';
 const result=withReceipt({gateId:'mobile:lint'},()=>({status:'passed',exitCode:0}));
 console.log(result.reused?'hit':'miss');
 `,
        ],
        {
          cwd,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, DF_PR_HEAD: head, CODEX_TOOL_CALL_ID: id, ...env },
        },
      )
        .trim()
        .split('\n')
        .at(-1);
    assert.equal(check('one'), 'miss');
    assert.equal(check('two'), 'hit');
    assert.equal(check('three', { NODE_ENV: 'production' }), 'miss');
    assert.equal(check('original'), 'hit');
    assert.equal(check('four', { NODE_ENV: 'production', DF_PRESSAY_PR_FRESH: '1' }), 'miss');
    writeFileSync(join(cwd, 'dirty'), 'changed');
    assert.equal(check('five', { NODE_ENV: 'production' }), 'miss');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('Windows 独占后执行两项桌面验证，最后并发执行 iOS 与 Web，归档保留计划顺序', async () => {
  const steps = ['web-e2e', 'ios-host', 'macos-host', 'windows-helper', 'e2e'].map((id) =>
    command(id, ...(['e2e', 'macos-host'].includes(id) ? ['macos-desktop'] : [])),
  );
  const seen = [];
  let ready = false,
    active = 0,
    peak = 0;
  const results = await schedule(
    steps,
    async (step) => {
      seen.push(step.gateId);
      if (step.gateId === 'windows-helper') {
        await new Promise((resolve) => setImmediate(resolve));
        ready = true;
      } else {
        assert.ok(ready);
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setImmediate(resolve));
        active--;
      }
      return passed;
    },
    3,
  );
  assert.equal(seen[0], 'windows-helper');
  assert.deepEqual(seen, ['windows-helper', 'macos-host', 'e2e', 'ios-host', 'web-e2e']);
  assert.equal(peak, 2);
  assert.deepEqual(
    results.map((r) => r.status),
    steps.map(() => 'passed'),
  );
  assert.deepEqual(
    results.map((r) => r.name),
    steps.map((step) => '验证 pressay/' + step.gateId),
  );
  const failed = await schedule(
    steps,
    async () => {
      throw new Error('transport');
    },
    3,
  );
  assert.deepEqual(
    failed.map((r) => r.status),
    ['failed'],
  );
  assert.match(failed[0].name, /windows-helper/u);
});

test('移动端验证排在短任务之后时优先启动，归档仍按原计划排列', async () => {
  const ids = ['admin:verify', 'desktop:verify', 'mobile:verify'];
  const starts = [];
  const records = await schedule(
    ids.map((id) => command(id)),
    async (step) => {
      starts.push(step.gateId);
      return passed;
    },
    2,
  );
  assert.equal(starts[0], 'mobile:verify');
  assert.deepEqual(
    records.map((record) => record.name),
    ids.map((id) => '验证 pressay/' + id),
  );
});

test('跨包收集失败时停止派发新包并等待另一包收尾', async () => {
  const { collectPackages } = await import('../../scripts/verification/preflight/run.mjs');
  const events = [];
  await assert.rejects(
    collectPackages(['a', 'b', 'c'], async (name) => {
      events.push(name);
      if (name === 'a') throw new Error('collection failed');
      await new Promise((resolve) => setImmediate(resolve));
      events.push('finished');
    }),
    /collection failed/u,
  );
  assert.deepEqual(events, ['a', 'b', 'finished']);
});

test('双平台 PR 的 iOS 失败后等待并行的 Android 插桩收尾，单测由同一 Gradle 任务执行', async () => {
  const { runNativeChecks, mobileNativeChecks } =
    await import('../../apps/mobile/scripts/verification/test-native.mjs');
  const calls = [];
  await assert.rejects(
    runNativeChecks(mobileNativeChecks(null), true, async (name) => {
      calls.push(name);
      if (name === 'test:ios') throw new Error('ios failed');
      if (name === 'test:android:instrumentation') {
        await new Promise((resolve) => setImmediate(resolve));
        calls.push('done');
      }
    }),
    /ios failed/u,
  );
  assert.deepEqual(calls, [
    'test:recording-codec',
    'test:ime',
    'test:ios',
    'test:android:instrumentation',
    'done',
  ]);
  const release = [];
  await runNativeChecks(mobileNativeChecks(null), false, async (name) => release.push(name));
  assert.deepEqual(release, mobileNativeChecks(null));
});

test('完整应用计划含文档构建时移动端先启动，Web 覆盖率与文档构建互斥', async () => {
  const ids = [
    'admin:verify',
    'desktop:verify',
    'docs:verify',
    'mobile:verify',
    'server:verify',
    'web:verify',
  ];
  const groups = batches(ids.map((id) => command(id)));
  assert.equal(groups.length, 1);
  let building = false;
  const started = [];
  const results = await schedule(
    groups[0],
    async ({ gateId }) => {
      started.push(gateId);
      if (['docs:verify', 'web:verify'].includes(gateId)) {
        assert.equal(building, false);
        building = true;
        await new Promise((resolve) => setImmediate(resolve));
        building = false;
      }
      return passed;
    },
    2,
  );
  assert.equal(started[0], 'mobile:verify');
  assert.deepEqual(
    results.map((r) => r.status),
    ids.map(() => 'passed'),
  );
});

test('iOS 排在前面时仍先运行两项桌面验证，iOS 与 Web 后续并行且归档保留原顺序', async () => {
  const plan = [
    command('ios-host', 'ios-host'),
    command('web-e2e'),
    command('e2e', 'macos-desktop'),
    command('macos-host', 'macos-desktop', 'df-macos-host'),
  ];
  const events = [];
  const records = await schedule(
    plan,
    async ({ gateId }) => {
      events.push('start ' + gateId);
      await new Promise((resolve) => setImmediate(resolve));
      events.push('stop ' + gateId);
      return passed;
    },
    3,
  );
  assert.deepEqual(events.slice(0, 6), [
    'start macos-host',
    'stop macos-host',
    'start e2e',
    'stop e2e',
    'start ios-host',
    'start web-e2e',
  ]);
  assert.ok(events.indexOf('start web-e2e') > events.indexOf('stop e2e'));
  assert.ok(events.includes('stop web-e2e'));
  assert.deepEqual(
    records.map((record) => record.name),
    plan.map((step) => '验证 pressay/' + step.gateId),
  );
  assert.ok(records.every((record) => record.hostSchedule === 'desktop-guests-first'));
});

test('macOS 冷编译失败后不再派发等待的 iOS、桌面和 Web 端到端', async () => {
  const plan = [
    command('ios-host', 'ios-host'),
    command('macos-host', 'macos-desktop'),
    command('e2e', 'macos-desktop'),
    command('web-e2e'),
  ];
  const finished = [];
  const records = await schedule(
    plan,
    async ({ gateId }) => {
      if (gateId === 'macos-host') throw new Error('compile failed');
      await new Promise((resolve) => setImmediate(resolve));
      finished.push(gateId);
      return passed;
    },
    3,
  );
  assert.deepEqual(finished, []);
  assert.deepEqual(
    records.map((record) => record.status),
    ['failed'],
  );
  assert.equal(records[0].error, 'compile failed');
});

test('按实测重叠与新调度分别统计成功耗时和失败率，缺失必跑步骤计为失败，未进入宿主阶段的样本排除', async () => {
  const { hostMetrics } = await import('../../scripts/verification/pr/host-metrics.mjs');
  const evidence = (id, start, end) => ({
    ...passed,
    name: '验证 pressay/' + id,
    startedAt: new Date(start).toISOString(),
    finishedAt: new Date(end).toISOString(),
  });
  const plannedSteps = ['macos-host', 'ios-host', 'e2e'];
  const mac = { ...evidence('macos-host', 0, 20), hostSchedule: 'macos-first' };
  const summaries = [
    {
      plannedSteps,
      steps: [evidence('macos-host', 0, 30), evidence('ios-host', 0, 40), evidence('e2e', 30, 50)],
    },
    { plannedSteps, steps: [mac, evidence('ios-host', 20, 60), evidence('e2e', 20, 40)] },
    { plannedSteps, steps: [{ ...mac, status: 'failed', exitCode: 1 }] },
    { plannedSteps, steps: [mac] },
    { plannedSteps, steps: [] },
  ];
  assert.deepEqual(hostMetrics(summaries), [
    {
      policy: 'overlap',
      gates: ['ios-host', 'macos-host', 'e2e'],
      attempts: 1,
      failures: 0,
      completeMs: [50],
      iosE2eOverlapMs: [10],
      failureRate: 0,
    },
    {
      policy: 'macos-first',
      gates: ['ios-host', 'macos-host', 'e2e'],
      attempts: 3,
      failures: 2,
      completeMs: [60],
      iosE2eOverlapMs: [20],
      failureRate: 2 / 3,
    },
  ]);
});

test('同一提交重跑保留失败样本，汇总与最新记录一同读取也不重复计数', async (t) => {
  const { default: archive } = await import('../../scripts/repository/ci-summary.mjs');
  const { hostMetrics } = await import('../../scripts/verification/pr/host-metrics.mjs');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { tmpdir } = await import('node:os');
  const root = fs.mkdtempSync(path.join(tmpdir(), 'host-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plannedSteps = ['macos-host', 'ios-host'];
  const summary = { head: 'a'.repeat(40), products: ['pressay'], plannedSteps };
  const steps = plannedSteps.map((id, i) => ({
    ...passed,
    name: '验证 pressay/' + id,
    hostSchedule: 'macos-first',
    startedAt: new Date(i).toISOString(),
    finishedAt: new Date(i + 1).toISOString(),
    error: 'do not retain arbitrary output',
  }));
  archive({
    root,
    summary: {
      ...summary,
      status: 'failed',
      startedAt: new Date(0).toISOString(),
      steps: [{ ...steps[0], status: 'failed', exitCode: 1 }],
    },
  });
  const latest = archive({
    root,
    summary: { ...summary, status: 'passed', startedAt: new Date(10).toISOString(), steps },
  });
  const dir = path.join(path.dirname(latest), 'host-attempts');
  const records = fs
    .readdirSync(dir)
    .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file))));
  assert.equal(records.length, 2);
  assert.ok(records.every((row) => row.steps.every((step) => !('error' in step))));
  const verdict = JSON.parse(fs.readFileSync(latest));
  assert.equal(verdict.status, 'passed');
  const [metrics] = hostMetrics([...records, verdict]);
  assert.equal(metrics.attempts, 2);
  assert.equal(metrics.failureRate, 0.5);
});

test('缺少 iOS 或任一个客机门禁的局部计划也不能让浏览器和客机抢占资源', async () => {
  for (const guest of ['macos-host', 'e2e']) {
    const events = [];
    const result = await schedule(
      [command('web-e2e'), command(guest, 'macos-desktop')],
      async ({ gateId }) => {
        events.push('start ' + gateId);
        await new Promise((resolve) => setImmediate(resolve));
        events.push('stop ' + gateId);
        return passed;
      },
      3,
    );
    assert.deepEqual(events, ['start ' + guest, 'stop ' + guest, 'start web-e2e', 'stop web-e2e']);
    assert.deepEqual(
      result.map((r) => r.name),
      ['验证 pressay/web-e2e', '验证 pressay/' + guest],
    );
  }
});

test('桌面端到端结束后 iOS 与浏览器可同时执行', async () => {
  const events = [];
  const done = Promise.withResolvers();
  const records = await schedule(
    [
      command('macos-host', 'macos-desktop'),
      command('ios-host'),
      command('web-e2e'),
      command('e2e', 'macos-desktop'),
    ],
    async ({ gateId }) => {
      events.push('start ' + gateId);
      if (gateId === 'ios-host') await done.promise;
      if (gateId === 'web-e2e') done.resolve();
      events.push('stop ' + gateId);
      return passed;
    },
    3,
  );
  assert.equal(records.length, 4);
  assert.ok(events.indexOf('start ios-host') > events.indexOf('stop e2e'));
  assert.ok(events.indexOf('start web-e2e') > events.indexOf('stop e2e'));
  assert.ok(events.indexOf('stop ios-host') > events.indexOf('start web-e2e'));
});

test('局部计划中单个桌面客机也不与 iOS 重叠，失败即停止派发', async () => {
  for (const guest of ['e2e', 'macos-host']) {
    const plan = [command('ios-host'), command(guest, 'macos-desktop')];
    const events = [];
    const records = await schedule(
      plan,
      async ({ gateId }) => {
        events.push('start ' + gateId);
        await new Promise((resolve) => setImmediate(resolve));
        events.push('stop ' + gateId);
        return passed;
      },
      2,
    );
    assert.deepEqual(events, [
      'start ' + guest,
      'stop ' + guest,
      'start ios-host',
      'stop ios-host',
    ]);
    assert.deepEqual(
      records.map((r) => r.name),
      ['验证 pressay/ios-host', '验证 pressay/' + guest],
    );
    const stopped = await schedule(plan, async () => ({ status: 'failed', exitCode: 1 }), 2);
    assert.deepEqual(
      stopped.map((r) => r.name),
      ['验证 pressay/' + guest],
    );
  }
});
