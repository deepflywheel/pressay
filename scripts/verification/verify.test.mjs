import { test, expect } from 'vitest';
import { plan as verificationPlan, productChecks, verificationCommands } from './verify.mjs';
import { mobileNativeChecks } from '../../apps/mobile/scripts/verification/test-native.mjs';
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
  ]);
});
