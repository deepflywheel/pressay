import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test, expect, vi } from 'vitest';
import { releaseTestFiles } from '../../config/vitest.release.config.mjs';
import { verificationStep } from '../toolchain/scripts/verification.mjs';
import {
  plan as verificationPlan,
  productChecks,
  releaseStepDefinitionSha256,
  reusableReleaseSteps,
  run as runRelease,
  verificationCommands,
} from './verify.mjs';
import { releaseCiPlan } from './release-ci.mjs';
import { releaseCiPath, assertReleaseCiScope } from '../repository/ci-summary.mjs';
import { mobileNativeChecks } from '../../apps/mobile/scripts/verification/test-native.mjs';
// Release acceptance exports DF_PRESSAY_RELEASE_PLATFORMS to every gate it runs, including this suite.
// The plans below state their platforms explicitly, so the inherited value must not leak into them.
beforeEach(() => {
  vi.stubEnv('DF_PRESSAY_RELEASE_PLATFORMS', undefined);
  vi.stubEnv('DF_PRESSAY_RELEASE_CHECKS', undefined);
  vi.stubEnv('DF_PRESSAY_RELEASE_BACKEND', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const packages = ['admin', 'server', 'web', 'desktop', 'mobile'].map((app) => ({
  name: `@pressay/${app}`,
  directory: `apps/${app}`,
  scripts: { verify: 'verify' },
  dependencies: [],
}));
test('macOS 发布默认验收只执行四个上线 App，平台独占门禁由外层统一执行', () => {
  const plan = verificationCommands(['macos'], packages);

  expect(plan.map((s) => s.gateId)).toEqual([
    'admin:verify',
    'desktop:verify',
    'server:verify',
    'web:verify',
  ]);
  expect(plan.some((s) => s.preflight || /windows|ios|mobile/u.test(s.gateId))).toBe(false);
});
test('客户端发布保留官网和所选客户端，含后端时同时验收管理端', () => {
  vi.stubEnv('DF_PRESSAY_RELEASE_BACKEND', '0');
  const checks = () =>
    verificationCommands(['windows', 'android'], packages)
      .map((s) => s.gateId)
      .sort();
  expect(checks()).toEqual(
    process.platform === 'win32'
      ? ['desktop:verify', 'mobile:verify', 'web:verify']
      : packages.map((p) => p.directory.slice(5) + ':verify').sort(),
  );
  vi.stubEnv('DF_PRESSAY_RELEASE_BACKEND', '1');
  expect(checks()).toEqual(packages.map((p) => p.directory.slice(5) + ':verify').sort());
});
test('移动端原生检查按平台拆分，离线编码与输入法检查保留', () => {
  expect(mobileNativeChecks(['macos'])).toEqual(['test:recording-codec', 'test:ime']);
  expect(mobileNativeChecks(['ios'])).toEqual(['test:recording-codec', 'test:ime', 'test:ios']);
  expect(mobileNativeChecks(['android'])).toEqual([
    'test:recording-codec',
    'test:ime',
    'test:android',
    'test:android:instrumentation',
  ]);
  expect(mobileNativeChecks(null)).toEqual([
    'test:recording-codec',
    'test:ime',
    'test:ios',
    'test:android',
    'test:android:instrumentation',
  ]);
});
test('完整 PR 复用已构建依赖并执行全部共享包与应用的检查', () => {
  const libraries = [
    {
      name: '@pressay/speech-client',
      directory: 'packages/speech-client',
      scripts: { verify: 'verify', 'verify:checks': 'checks' },
      dependencies: [],
    },
    {
      name: '@pressay/assets',
      directory: 'packages/assets',
      scripts: { verify: 'verify' },
      dependencies: [],
    },
  ];
  const plan = verificationCommands(null, [...packages, ...libraries], true);

  expect(plan.map((step) => step.gateId)).toEqual([
    'app-deps-checks',
    'app-deps',
    'admin:verify',
    'server:verify',
    'web:verify',
    'desktop:verify',
    'mobile:verify',
  ]);
  expect(plan.slice(0, 2).map((step) => step.rawCommand.args.at(-1))).toEqual([
    'verify:checks',
    'verify',
  ]);
  expect(productChecks(true)[0].rawCommand.args.slice(2)).toEqual(['run', 'format:check', 'web']);
  expect(productChecks(true)[1].rawCommand.args.slice(2, 5)).toEqual(['exec', 'vitest', 'run']);
  expect(
    productChecks(false)
      .slice(1, 3)
      .map((step) => step.rawCommand.args.slice(2)),
  ).toEqual(
    ['test:product', 'test:release'].map((id) => [
      'exec',
      'node',
      'scripts/runtime/run-local.mjs',
      '--script',
      id,
    ]),
  );
});

test('scoped verification also checks workspace formatting', () => {
  const plan = verificationPlan({ apps: ['server'], packages, platforms: null });
  expect(plan[0].rawCommand.args.slice(2)).toEqual(['run', 'format:check', 'web']);
});

test('默认门禁通过内部入口执行产品检查', () => {
  const [gate] = verificationPlan({ platforms: null });

  expect(gate.gateId).toBe('default');
  expect(gate.rawCommand.args).toEqual([
    'exec',
    'node',
    'scripts/runtime/run-local.mjs',
    '--script',
    'verify:checks',
    '--daily-checks',
  ]);
});

test('普通验证只复用纯检查，依赖构建仍在产品测试之前，发布与单门禁不消费日常回执', () => {
  const pr = productChecks(true);
  const daily = productChecks(false, true);
  expect(daily.map((item) => item.gateId)).toEqual([
    'format:check',
    'product-test-deps',
    'test:product',
    'test:release',
    'qa:devlog:replay',
  ]);
  expect(daily[0]).toEqual(pr[0]);
  expect(daily[2]).toEqual(pr[1]);
  expect(daily[1].rawCommand.args.slice(2)).toEqual([
    '--filter',
    './packages/*',
    '--sort',
    '--if-present',
    'run',
    'build',
  ]);
  expect(daily[2].rawCommand.args.slice(2)).toEqual([
    'exec',
    'vitest',
    'run',
    '--config',
    'config/vitest.product.config.mjs',
    '--reporter=dot',
  ]);
  for (const options of [
    { profile: 'release', platforms: null },
    { gate: 'default' },
    { profile: 'full' },
  ]) {
    const steps = verificationPlan(options);
    expect(steps.some((item) => item.rawCommand.args.includes('--daily-checks'))).toBe(false);
  }
});

test('发布验收按门禁续跑：同 HEAD、同环境且定义未变时复用已通过门禁，只重跑失败与改动的门禁', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-release-resume-'));
  const evidence = path.join(directory, 'release.json');
  const head = 'c'.repeat(40);
  const options = {
    identity: () => ({ head, dirty: false }),
    evidencePath: () => evidence,
    log: { write() {} },
  };
  const commands = [
    verificationStep('pressay', 'preflight', 'node', ['preflight.mjs'], { preflight: true }),
    verificationStep('pressay', 'default', 'pnpm', ['verify']),
    verificationStep('pressay', 'windows-helper', 'pnpm', ['helper']),
    verificationStep('pressay', 'e2e', 'pnpm', ['e2e']),
  ];
  const executed = [];
  const execute = (failing) => (command) => {
    executed.push(command.gateId);
    return command.gateId === failing
      ? { status: 'failed', exitCode: 1 }
      : { status: 'passed', exitCode: 0 };
  };
  try {
    expect(() =>
      runRelease(commands, { profile: 'release' }, execute('windows-helper'), options),
    ).toThrow(/windows-helper/u);
    expect(executed).toEqual(['preflight', 'default', 'windows-helper']);

    executed.length = 0;
    runRelease(commands, { profile: 'release' }, execute(null), options);
    expect(executed).toEqual(['preflight', 'windows-helper', 'e2e']);
    const receipt = JSON.parse(readFileSync(evidence, 'utf8'));
    expect(receipt.status).toBe('passed');
    expect(receipt.steps.map((step) => [step.name, step.status, step.reused ?? false])).toEqual([
      ['pressay/preflight', 'passed', false],
      ['pressay/default', 'passed', true],
      ['pressay/windows-helper', 'passed', false],
      ['pressay/e2e', 'passed', false],
    ]);

    // A changed gate definition reruns that gate only.
    executed.length = 0;
    const changed = commands.map((command) =>
      command.gateId === 'e2e'
        ? { ...command, rawCommand: { command: 'pnpm', args: ['e2e', '--all'] } }
        : command,
    );
    runRelease(changed, { profile: 'release' }, execute(null), options);
    expect(executed).toEqual(['preflight', 'e2e']);

    // Another HEAD, another environment or the explicit fresh switch reruns everything.
    const previous = JSON.parse(readFileSync(evidence, 'utf8'));
    const current = { head, environment: previous.environment };
    expect(reusableReleaseSteps(previous, current).size).toBe(3);
    expect(reusableReleaseSteps(previous, { ...current, head: 'd'.repeat(40) }).size).toBe(0);
    expect(
      reusableReleaseSteps(previous, {
        head,
        environment: { ...previous.environment, node: 'v0.0.0' },
      }).size,
    ).toBe(0);
    expect(reusableReleaseSteps(previous, current, { DF_PRESSAY_RELEASE_FRESH: '1' }).size).toBe(0);
    expect(
      reusableReleaseSteps(
        { ...previous, steps: [{ name: 'pressay/macos-update', status: 'passed', exitCode: 0 }] },
        current,
      ).size,
    ).toBe(0);
    expect(releaseStepDefinitionSha256(commands[1])).not.toBe(
      releaseStepDefinitionSha256({ ...commands[1], environment: { X: '1' } }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('发布验收第一步是环境前置检查，按发布平台决定是否检查 Windows 执行机', () => {
  const environment = (steps) => steps.find((step) => step.gateId === 'environment');
  const release = verificationPlan({ profile: 'release', platforms: ['macos', 'windows'] });
  expect(release[0].gateId).toBe('environment');
  expect(release[0].preflight).toBe(true);
  expect(release[0].rawCommand.args).toEqual([
    'scripts/verification/preflight/release-environment.mjs',
    '--platforms',
    'macos,windows',
  ]);
  expect(
    environment(verificationPlan({ profile: 'release', platforms: [] })).rawCommand.args.at(-1),
  ).toBe('none');
  const windowsGate = verificationPlan({ gate: 'windows-package' });
  expect(windowsGate.map((step) => step.gateId).slice(0, 2)).toEqual(['environment', 'preflight']);
  expect(environment(windowsGate).rawCommand.args.at(-1)).toBe('windows');
  // Daily gates do not touch the release environment.
  expect(environment(verificationPlan({ gate: 'default' }))).toBeUndefined();
  expect(environment(verificationPlan({ gate: 'windows-helper' }))).toBeUndefined();
});

test('发布验收仅在外部契约可核验且未变时续跑，执行中变化使本轮证据失效', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-release-contracts-'));
  const directory = path.join(root, 'contracts');
  const file = path.join(directory, 'example.md');
  const evidence = path.join(root, 'release.json');
  vi.stubEnv('DF_PRESSAY_PRIVATE_ROOT', root);
  vi.stubEnv('DF_PRESSAY_PRIVATE_PATHS', '{}');
  const options = {
    identity: () => ({ head: 'c'.repeat(40), dirty: false }),
    evidencePath: () => evidence,
    log: { write() {} },
  };
  const commands = [verificationStep('pressay', 'default', 'pnpm', ['verify'])];
  const execute = vi.fn(() => ({ status: 'passed', exitCode: 0 }));
  const verify = () => runRelease(commands, { profile: 'release' }, execute, options);
  try {
    mkdirSync(directory);
    writeFileSync(file, 'alpha');
    verify();
    verify();
    expect(execute).toHaveBeenCalledTimes(1);
    writeFileSync(file, 'beta');
    verify();
    expect(execute).toHaveBeenCalledTimes(2);
    rmSync(directory, { recursive: true });
    verify();
    verify();
    expect(execute).toHaveBeenCalledTimes(4);
    mkdirSync(directory);
    execute.mockImplementationOnce(() => {
      writeFileSync(file, 'gamma');
      return { status: 'passed', exitCode: 0 };
    });
    expect(verify).toThrow(/验收期间/u);
    expect(JSON.parse(readFileSync(evidence, 'utf8')).sourceUnchanged).toBe(false);
    verify();
    expect(execute).toHaveBeenCalledTimes(6);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('完整回归和含 macOS 的发布校验背景图，Windows 与安卓联合发布只移除该图像测试', async () => {
  const dmg = 'scripts/artwork/generate-dmg-artwork.test.ts';
  const { pressayPreflightPathSelected } = await import('./preflight/run.mjs');
  for (const platforms of [null, ['windows', 'macos'], ['windows', 'android'], ['android']]) {
    expect(pressayPreflightPathSelected(dmg, null, platforms)).toBe(
      releaseTestFiles(platforms).includes(dmg),
    );
    expect(
      pressayPreflightPathSelected('scripts/verification/verify.test.mjs', null, platforms),
    ).toBe(true);
  }
  const full = releaseTestFiles(null);
  expect(full).toContain(dmg);
  expect(releaseTestFiles(['windows', 'macos'])).toEqual(full);
  expect(releaseTestFiles(['windows', 'android'])).toEqual(full.filter((file) => file !== dmg));
});

test('Windows 和 macOS 均可调度安装验收，拒绝未知宿主及未证明安全的安装目标', async () => {
  const { assertWindowsCoordinator, assertCleanInstallTarget } =
    await import('../../apps/desktop/scripts/windows-package/run-windows-package-probe.mjs');
  for (const host of ['win32', 'darwin'])
    expect(() => assertWindowsCoordinator(host)).not.toThrow();
  expect(() => assertWindowsCoordinator('linux')).toThrow(/调度节点/u);
  await expect(assertCleanInstallTarget({ run: async () => ({ stdout: '' }) })).rejects.toThrow(
    /未确认/u,
  );
  const run = vi.fn(async () => ({ stdout: 'DF_PRESSAY_TARGET_CLEAN\r\n' }));
  await assertCleanInstallTarget({ run });
  expect(run).toHaveBeenCalledWith(
    expect.stringContaining('guest_precondition_contains_pressay_installation'),
    expect.objectContaining({ interactive: true }),
  );
});

test('发布计划的平台限制仅传给产品检查，普通验证与 PR 不继承该限制', () => {
  expect(
    verificationPlan({ platforms: null })[0].environment?.DF_PRESSAY_RELEASE_PLATFORMS,
  ).toBeUndefined();
  vi.stubEnv('DF_PRESSAY_RELEASE_BACKEND', '1');
  vi.stubEnv('DF_PRESSAY_RELEASE_CHECKS', 'none');
  expect(verificationPlan({ platforms: null })[0].environment?.DF_PRESSAY_RELEASE_PLATFORMS).toBe(
    'none',
  );
  vi.stubEnv('DF_PRESSAY_RELEASE_CHECKS', 'windows,android');
  expect(verificationPlan({ platforms: null })[0].environment?.DF_PRESSAY_RELEASE_PLATFORMS).toBe(
    process.platform === 'win32' ? 'android,windows' : undefined,
  );
  expect(
    verificationPlan({ purpose: 'pr', platforms: null, packages }).some(
      (s) => s.environment?.DF_PRESSAY_RELEASE_PLATFORMS,
    ),
  ).toBe(false);
});

test('release CI binds the exact platforms and never replaces a PR result', () => {
  const platforms = ['android', 'windows'];
  const { scope, commands } = releaseCiPlan(platforms);
  const plannedSteps = commands.map((x) => x.gateId);
  expect(plannedSteps).toEqual(['install', 'prepare-android', 'repository-tests']);
  const steps = plannedSteps.map((id) => ({
    name: '验证 pressay/' + id,
    status: 'passed',
    exitCode: 0,
  }));
  const report = { scope, plannedSteps, steps };
  expect(() => assertReleaseCiScope(report, platforms)).not.toThrow();
  expect(() => assertReleaseCiScope(report, ['windows'])).toThrow();
  expect(() => assertReleaseCiScope({ ...report, steps: steps.slice(1) }, platforms)).toThrow();
  expect(() =>
    assertReleaseCiScope({ ...report, scope: { kind: 'pr', platforms } }, platforms),
  ).toThrow();
  expect(releaseCiPath('root', 'a'.repeat(40), platforms)).toBe(
    path.join('root', 'artifacts/ci', 'a'.repeat(40), 'release-android-windows.json'),
  );
  const ids = verificationPlan({ profile: 'release', platforms }).map((x) => x.gateId);
  for (const id of ['default', 'web-e2e', 'windows-helper', 'windows-package'])
    expect(ids).toContain(id);
  for (const id of ['ios-host', 'macos-host', 'macos-update', 'e2e', 'harmony'])
    expect(ids).not.toContain(id);
  expect(
    verificationPlan({ profile: 'release', platforms: ['ios'] }).map((x) => x.gateId),
  ).toContain('ios-host');
  expect(verificationPlan({ purpose: 'pr', platforms: null }).map((x) => x.gateId)).toContain(
    'ios-host',
  );
});
