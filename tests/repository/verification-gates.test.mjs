import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PRESSAY_GATE_DEFINITIONS,
  PRESSAY_LOCAL_CI_GATE_DEFINITIONS,
  PRESSAY_PREFLIGHT_RESOURCES,
  PRESSAY_RELEASE_GATE_IDS,
  pressayGateById,
  releaseGates,
  parsePressayReleasePlatforms,
  pressayPreflightResources,
} from '../../scripts/verification/gates.mjs';
import {
  prChecks as pressayPlan,
  releasePlan,
  run as pressayRun,
  runPullRequest,
} from '../../scripts/verification/verify.mjs';
import { validateLocalCI } from '../../scripts/distribution/transaction/state.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';

// Release acceptance via DF_PRESSAY_RELEASE_PLATFORMS; the platform selection is passed to the sub-door access; this document is created according to respective parameters, and does not inherit external selections.
delete process.env.DF_PRESSAY_RELEASE_PLATFORMS;
const releaseSteps = (platforms = null) =>
  releasePlan(platforms).map((step) => ({
    id: step.gateId,
    ...step.rawCommand,
    resources: step.resources,
    platform: step.platform,
  }));
import { workspacePackages } from '../../scripts/toolchain/scripts/verification.mjs';

const directory = path.dirname(
  fileURLToPath(new URL('./pressay-gates.test.mjs', import.meta.url).href),
);
const gitRoot = path.resolve(directory, '../..');
const pressayPackage = JSON.parse(readFileSync(path.join(gitRoot, 'package.json'), 'utf8'));
test('Pressay gate registry 唯一拥有完整 release 顺序和资源层级', () => {
  assert.deepEqual(PRESSAY_RELEASE_GATE_IDS, [
    'default',
    'web-e2e',
    'ios-host',
    'ios-ticket-lifecycle',
    'macos-host',
    'windows-helper',
    'windows-package',
    'macos-update',
    'e2e',
  ]);
  assert.equal(
    new Set(PRESSAY_GATE_DEFINITIONS.filter(({ script }) => script).map(({ script }) => script))
      .size,
    8,
  );
  assert.ok(PRESSAY_GATE_DEFINITIONS.every(({ resources }) => resources.length > 0));
  // Website E2E elegant session: Only locks the worktree, without occupying any guest or host-exclusive resources.
  assert.deepEqual(pressayGateById('web-e2e').resources, ['worktree']);
  assert.deepEqual(pressayGateById('windows-helper').resources, ['windows-host', 'worktree']);
  assert.deepEqual(pressayGateById('windows-package').resources, ['windows-host', 'worktree']);
  assert.deepEqual(pressayGateById('macos-host').resources, [
    'df-macos-host',
    'macos-desktop',
    'worktree',
  ]);
  assert.deepEqual(pressayGateById('macos-update').resources, [
    'df-macos-e2e',
    'macos-desktop',
    'worktree',
  ]);
  assert.deepEqual(pressayGateById('e2e').resources, ['df-macos-e2e', 'macos-desktop', 'worktree']);
  assert.deepEqual(PRESSAY_PREFLIGHT_RESOURCES, ['windows-host', 'worktree']);
  // Platform binding: iOS host and two Windows gateways were tested on machines without an execution environment;
  // The macOS desktop channel has host fallback, default acceptance, and website E2E execution, all of which are not bound.
  assert.deepEqual(
    PRESSAY_GATE_DEFINITIONS.map(({ id, platform }) => [id, platform]),
    [
      ['default', null],
      ['web-e2e', null],
      ['ios-host', 'ios-host'],
      ['ios-ticket-lifecycle', 'ios-host'],
      ['macos-host', null],
      ['windows-helper', 'windows-host'],
      ['windows-package', 'windows-host'],
      ['macos-update', null],
      ['e2e', null],
    ],
  );
  assert.deepEqual(
    releaseSteps()
      .slice(0, 2 + PRESSAY_RELEASE_GATE_IDS.length)
      .map(({ platform }) => platform),
    [
      null,
      null,
      null,
      null,
      'ios-host',
      'ios-host',
      null,
      'windows-host',
      'windows-host',
      null,
      null,
    ],
  );
  assert.ok(PRESSAY_GATE_DEFINITIONS.every(({ requiresPreflight }) => requiresPreflight));
  assert.equal(pressayGateById('ios-ticket-lifecycle').localCi, false);
  assert.deepEqual(
    PRESSAY_LOCAL_CI_GATE_DEFINITIONS,
    PRESSAY_GATE_DEFINITIONS.filter(({ localCi }) => localCi),
  );
  assert.equal(PRESSAY_LOCAL_CI_GATE_DEFINITIONS.length, 6);
  assert.ok(!PRESSAY_LOCAL_CI_GATE_DEFINITIONS.some(({ id }) => id === 'ios-ticket-lifecycle'));
  assert.deepEqual(
    releaseGates().map(({ id }) => id),
    PRESSAY_RELEASE_GATE_IDS,
  );
});

test('Release checks run exactly one preflight before all required platform checks', () => {
  const ids = releaseSteps().map((step) => step.id);
  assert.deepEqual(ids, [
    'environment',
    'preflight',
    ...PRESSAY_RELEASE_GATE_IDS,
    'ios-release-qa',
    'harmony',
    'repository-tests',
  ]);
  assert.throws(() => pressayGateById('unknown'), /未知 Pressay gate/u);
});

test('完整产品与 Desktop PR 计划都没有发行门禁或发行准备阶段', () => {
  const packages = workspacePackages();
  for (const appScopes of [{ pressay: null }, { pressay: ['desktop'] }]) {
    const plan = pressayPlan({ apps: appScopes.pressay, packages });
    assert.ok(!plan.some((step) => ['windows-package', 'macos-update'].includes(step.gateId)));
    assert.ok(plan.some((step) => step.gateId === 'windows-helper'));
    assert.ok(plan.some((step) => step.gateId === 'e2e'));
  }
  for (const id of ['windows-package', 'macos-update']) {
    const registry = pressayGateById(id);
    assert.equal(registry.localCi, false);
    assert.ok(releaseSteps().some((step) => step.id === id));
    const preflight = releaseSteps().find((step) => step.id === 'preflight');
    assert.deepEqual(preflight.args.slice(-2), ['--purpose', 'release']);
  }
});

test('Only PR, release and benchmark commands are public', () => {
  assert.deepEqual(
    Object.keys(pressayPackage.scripts)
      .filter((name) => /^verify(:|$)/u.test(name))
      .sort(),
    ['verify', 'verify:benchmark', 'verify:release'],
  );
  assert.equal(pressayPackage.scripts.verify, 'node scripts/verify-pr.mjs');
  for (const pkg of workspacePackages()) {
    assert.deepEqual(
      Object.keys(pkg.scripts ?? {}).filter((key) => key.startsWith('verify:')),
      [],
      pkg.name,
    );
  }
  for (const definition of PRESSAY_GATE_DEFINITIONS)
    assert.ok(releaseSteps().some((step) => step.id === definition.id));
});

test('公开桌面打包入口也必须先执行统一 preflight', () => {
  for (const action of ['package:mac', 'package:win']) {
    assert.equal(
      pressayPackage.scripts[action],
      'node scripts/runtime/run-local.mjs --script ' + action,
    );
    assert.match(
      pressayPackage.dfLocalScripts[action],
      /^node scripts\/verification\/preflight\/run\.mjs --purpose release && /u,
    );
  }
});

test('registry 底层命令不递归调用公共 Pressay gate', () => {
  for (const definition of PRESSAY_GATE_DEFINITIONS) {
    assert.doesNotMatch(
      [definition.rawCommand.command, ...definition.rawCommand.args].join(' '),
      /verify:pressay(?::|\b)/u,
    );
    assert.equal(pressayGateById(definition.id), definition);
  }
});

test('每个附加门禁在 registry 声明唯一 App owner', () => {
  assert.deepEqual(
    PRESSAY_GATE_DEFINITIONS.map(({ id, app }) => [id, app]),
    [
      ['default', null],
      ['web-e2e', 'web'],
      ['ios-host', 'mobile'],
      ['ios-ticket-lifecycle', 'mobile'],
      ['macos-host', 'desktop'],
      ['windows-helper', 'desktop'],
      ['windows-package', 'desktop'],
      ['macos-update', 'desktop'],
      ['e2e', 'desktop'],
    ],
  );
});

test('票据生命周期只在完整发布验收选择，日常 iOS 验收不选择', () => {
  assert.ok(!pressayPlan().some((step) => step.gateId === 'ios-ticket-lifecycle'));
  assert.equal(releaseSteps().filter(({ id }) => id === 'ios-ticket-lifecycle').length, 1);
  const gate = pressayGateById('ios-ticket-lifecycle');
  assert.equal(gate.localCi, false);
  assert.deepEqual(gate.resources, ['ios-host', 'worktree']);
  assert.equal(gate.rawCommand.args.at(-1), 'test:ios:ticket-lifecycle');
});

test('发布平台选择只过滤专属门禁，默认和离线 App 验收保留', () => {
  assert.deepEqual(
    releaseSteps(['macos'])
      .filter((step) => step.id !== 'repository-tests')
      .map((g) => g.id),
    ['environment', 'preflight', 'default', 'web-e2e', 'macos-host', 'macos-update', 'e2e'],
  );
  assert.deepEqual(
    releaseSteps(['windows'])
      .filter((step) => step.id !== 'repository-tests')
      .map((g) => g.id),
    ['environment', 'preflight', 'default', 'web-e2e', 'windows-helper', 'windows-package'],
  );
  assert.deepEqual(
    releaseSteps([])
      .filter((step) => step.id !== 'repository-tests')
      .map((g) => g.id),
    ['environment', 'preflight', 'default', 'web-e2e'],
  );
  assert.deepEqual(pressayPreflightResources(['macos']), ['worktree']);
  assert.deepEqual(pressayPreflightResources(['windows']), ['windows-host', 'worktree']);
});

test('发布平台参数拒绝空、重复和未知平台，未选择时保留原有完整行为', () => {
  assert.equal(parsePressayReleasePlatforms(undefined), null);
  assert.deepEqual(parsePressayReleasePlatforms('none'), []);
  assert.deepEqual(parsePressayReleasePlatforms('windows,macos'), ['macos', 'windows']);
  for (const invalid of ['', 'macos,macos', 'web', 'macos,', 'none,macos', 'macos windows']) {
    assert.throws(() => parsePressayReleasePlatforms(invalid));
  }
});

test('Repository regressions run once in unscoped PR and release checks', async () => {
  const { pressayPullRequestPlan } = await import('../../scripts/verification/pr/run.mjs');
  for (const commands of [releasePlan(), pressayPullRequestPlan({ full: true, platforms: [] })])
    assert.equal(commands.filter((step) => step.gateId === 'repository-tests').length, 1);
  assert.ok(
    !pressayPlan({ apps: ['attestation'] }).some((step) => step.gateId === 'repository-tests'),
  );
});

test('PR 验证把逐道结果归档为候选证据，发布事务据此判定门禁实际通过', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pressay-pr-evidence-'));
  const head = 'b'.repeat(40);
  const file = path.join(root, 'artifacts/ci', head, 'summary.json');
  const commands = ['default', 'windows-helper', 'web-e2e'].map((gateId) => ({ gateId }));
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  try {
    const identity = () => ({ head, dirty: false });
    assert.throws(
      () =>
        runPullRequest(
          commands,
          (step) =>
            step.gateId === 'windows-helper'
              ? { status: 'not-executed', exitCode: null, reason: '本机没有执行环境' }
              : { status: 'passed', exitCode: 0 },
          { root, identity },
        ),
      /必跑门禁未执行.*windows-helper/u,
    );
    const incomplete = read();
    assert.equal(incomplete.status, 'failed');
    assert.deepEqual(
      incomplete.steps.map((step) => step.status),
      ['passed', 'not-executed', 'passed'],
    );
    assert.equal(incomplete.steps[1].reason, '本机没有执行环境');

    runPullRequest(commands, () => ({ status: 'passed', exitCode: 0 }), { root, identity });
    const passed = { ...read(), environment: { node: 'v26.14.0' } };
    assert.equal(passed.status, 'passed');
    assert.deepEqual(
      passed.steps.map((step) => step.name),
      ['验证 pressay/default', '验证 pressay/windows-helper', '验证 pressay/web-e2e'],
    );
    validateLocalCI(passed, head, null, ['default', 'web-e2e', 'windows-helper']);

    assert.throws(
      () =>
        runPullRequest(
          commands,
          (step) => {
            if (step.gateId === 'windows-helper') throw new Error('验收失败');
            return { status: 'passed', exitCode: 0 };
          },
          { root, identity },
        ),
      /验收失败/u,
    );
    const failed = read();
    assert.equal(failed.status, 'failed', '失败轮次覆盖同一候选的证据');
    assert.equal(failed.steps.length, 2);
    assert.throws(
      () =>
        validateLocalCI({ ...failed, environment: { node: 'v26.14.0' } }, head, null, ['default']),
      /不匹配或未通过/u,
    );

    let calls = 0;
    assert.throws(
      () =>
        runPullRequest(commands, () => ({ status: 'passed', exitCode: 0 }), {
          root,
          identity: () => ({ head: calls++ ? 'c'.repeat(40) : head, dirty: false }),
        }),
      /源码变化/u,
    );
    assert.equal(read().status, 'failed');
    assert.throws(
      () =>
        runPullRequest(commands, () => ({ status: 'passed', exitCode: 0 }), {
          root,
          identity: () => ({ head, dirty: true }),
        }),
      /干净 HEAD/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('发布验收接受数组形式的空平台列表，仅后端范围不在平台解析处抛错', () => {
  const saved = process.env.DF_PRESSAY_RELEASE_PLATFORMS;
  try {
    assert.throws(() => pressayRun([], { platforms: [] }), /干净 HEAD 与非空计划/u);
    assert.equal(process.env.DF_PRESSAY_RELEASE_PLATFORMS, 'none');
    assert.throws(() => pressayRun([], { platforms: ['macos', 'macos'] }), /不重复列表/u);
  } finally {
    if (saved === undefined) delete process.env.DF_PRESSAY_RELEASE_PLATFORMS;
    else process.env.DF_PRESSAY_RELEASE_PLATFORMS = saved;
  }
});

test('Native QA follows the release platform selection', () => {
  for (const platform of ['ios', 'android']) {
    const ids = releaseSteps([platform]).map((step) => step.id);
    assert.equal(ids.includes('ios-release-qa'), platform === 'ios');
    assert.equal(ids.includes('ios-host'), platform === 'ios');
    assert.ok(ids.includes('default'));
  }
});

test('A PR cannot be narrowed at the command line', () => {
  for (const flag of ['--profile', '--gate', '--apps', '--platforms']) {
    const result = spawnSync(process.execPath, ['scripts/verify-pr.mjs', flag, 'web'], {
      cwd: gitRoot,
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不接受范围参数/u);
  }
});
