import { prChecks } from '../../scripts/verification/verify.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { selectPullRequestScope } from '../../scripts/verification/pr/scope.mjs';
import { pressayPullRequestPlan } from '../../scripts/verification/pr/run.mjs';
import {
  pressayPreflightPathSelected,
  pressayPreflightStages,
} from '../../scripts/verification/preflight/run.mjs';
import { workspacePackages } from '../../scripts/toolchain/scripts/verification.mjs';

const code = '';
const packages = workspacePackages();
const scope = (...paths) => selectPullRequestScope(paths, packages, packages);
const plan = (...paths) => pressayPullRequestPlan(scope(...paths), packages);
const ids = (steps) => steps.map((step) => step.gateId);

test('Server 改动只准备 workspace 并执行 Server 及依赖', () => {
  const file = code + 'apps/server/src/example.ts';
  assert.deepEqual(scope(file).apps, ['server']);
  assert.deepEqual(scope(file).reasons.server, [file]);
  const steps = plan(file);
  assert.equal(steps[0].gateId, 'install');
  assert.deepEqual(steps[0].rawCommand.args.slice(-2), ['install', '--skip-test-machine-prep']);
  assert.deepEqual(ids(steps), [
    'install',
    'format:check',
    'app-deps-build',
    'preflight',
    'server:verify',
    'test:product',
    'test:release',
  ]);
  const preflight = steps.find(({ gateId }) => gateId === 'preflight');
  assert.deepEqual(preflight.resources, ['worktree']);
  assert.ok(preflight.rawCommand.args.includes('--dependencies-prepared'));
  assert.ok(
    !pressayPreflightStages({ apps: ['server'], prPlatforms: [] }).includes(
      'platform-dependencies',
    ),
  );
});

test('Web 私有变更只验证本应用和读取其输入的回归用例', () => {
  const steps = plan(code + 'apps/web/src/example.ts');
  assert.deepEqual(ids(steps), [
    'install',
    'format:check',
    'app-deps-build',
    'preflight',
    'web:verify',
    'test:product',
    'test:release',
    'web-e2e',
  ]);
  const productTests = steps.find((step) => step.gateId === 'test:product').rawCommand.args;
  assert.ok(!productTests.includes('tests/server/contract-fields.test.ts'));
  assert.ok(productTests.includes('tests/server/privacy-disclosure.test.ts'));
  assert.ok(productTests.includes('tests/server/session-decoupling.test.ts'));
});

test('Android 专属改动只准备 Android，公共 Mobile 路径保留 iOS', () => {
  const file = code + 'apps/mobile/android/app/src/main/example.kt';
  const testFile = code + 'apps/mobile/tests/distribution/release-safety.test.ts';
  const nativeProjectionTest = code + 'apps/mobile/tests/generated/run-phase-native.test.ts';
  const steps = plan(file, testFile, nativeProjectionTest);
  assert.deepEqual(scope(file, testFile, nativeProjectionTest).platforms, ['android']);
  assert.deepEqual(scope(nativeProjectionTest).apps, ['mobile']);
  assert.ok(
    steps
      .find((step) => step.gateId === 'test:release')
      .rawCommand.args.includes('scripts/distribution/publish-ios-app-store.test.ts'),
  );
  const productTests = steps.find((step) => step.gateId === 'test:product').rawCommand.args;
  assert.ok(!productTests.some((file) => file.endsWith('run-phase-native.test.ts')));
  assert.ok(ids(steps).includes('prepare-android'));
  assert.ok(!ids(steps).some((id) => ['prepare-macos', 'ios-host', 'windows-helper'].includes(id)));
  const mobile = steps.find((step) => step.gateId === 'mobile:verify');
  assert.deepEqual(mobile.environment, { DF_PRESSAY_PR_MOBILE_PLATFORMS: 'android' });
  assert.ok(ids(plan(code + 'apps/mobile/src/shared.ts')).includes('ios-host'));
  const selected = new Set([code + 'apps/mobile', code + 'packages/local-storage']);
  assert.ok(pressayPreflightPathSelected(file, selected, ['android']));
  assert.ok(
    !pressayPreflightPathSelected(code + 'apps/mobile/ios/FooTests.swift', selected, ['android']),
  );
  assert.ok(
    !pressayPreflightPathSelected(code + 'apps/web/tests/foo.test.ts', selected, ['android']),
  );
  assert.ok(
    pressayPreflightPathSelected(code + 'packages/local-storage/src/foo.test.ts', selected, [
      'android',
    ]),
  );
});

test('桌面原生、应用自有素材与产品共享输入按归属选择', () => {
  const windows = plan(code + 'apps/desktop/native/windows-helper/main.cs');
  assert.ok(ids(windows).includes('windows-helper'));
  assert.ok(
    windows
      .find((step) => step.gateId === 'test:release')
      .rawCommand.args.includes('scripts/artwork/generate-dmg-artwork.test.ts'),
  );
  assert.ok(!ids(windows).includes('macos-host'));
  const mac = plan(code + 'apps/desktop/native/mac-helper/main.swift');
  assert.ok(ids(mac).includes('macos-host'));
  assert.ok(!ids(mac).includes('windows-helper'));
  assert.ok(!mac.find((step) => step.gateId === 'preflight').resources.includes('windows-host'));
  assert.deepEqual(mac.find((step) => step.gateId === 'desktop:verify').environment, {
    DF_PRESSAY_DESKTOP_COLLECTION_PREPARED: '1',
  });
  assert.deepEqual(scope(code + 'apps/desktop/build-resources/dmg-background.png').apps, [
    'desktop',
  ]);
  assert.deepEqual(scope(code + 'apps/web/public/app-icons/Slack.webp').apps, ['web']);
  assert.deepEqual(
    scope(code + 'packages/contracts/fixtures/recorded-samples/android-ime/sample.json').platforms,
    ['android', 'ios', 'macos', 'windows'],
  );
});

test('共享资产选择包自身及登记的应用，依赖构建与包验证分别选择', () => {
  const file = code + 'packages/assets/backdrops/backdrop.webp';
  const selected = scope(file);
  assert.equal(selected.full, false);
  assert.deepEqual(selected.apps, ['desktop', 'mobile', 'web']);
  assert.deepEqual(selected.productPackages, ['@pressay/assets']);
  const command = plan(file).find((step) => step.gateId === 'app-deps');
  assert.deepEqual(command.rawCommand.args.slice(2), [
    '--filter',
    '@pressay/assets',
    '--sort',
    '--if-present',
    'run',
    'verify',
  ]);
});

test('语音凭据回归测试由 Server 和 Mobile 各自的验证入口收集', () => {
  const files = [
    code + 'apps/mobile/src/services/ticket-lifecycle-qa.test.ts',
    code + 'apps/server/tests/speech-runs/speech-flow-ws-route.test.ts',
  ];
  const selected = scope(...files);
  assert.equal(selected.full, false);
  assert.deepEqual(selected.apps, ['mobile', 'server']);
  assert.deepEqual(selected.productPackages, []);
  assert.deepEqual(selected.platforms, []);
  const steps = plan(...files);
  assert.equal(
    steps.find((step) => step.gateId === 'mobile:verify').environment
      .DF_PRESSAY_PR_MOBILE_PLATFORMS,
    'none',
  );
  assert.ok(ids(steps).includes('server:verify'));
});

test('客户端投影和原生样本变更由所属 App 验证入口收集', () => {
  const projections = [
    ['admin', 'contract-projection.test.ts'],
    ['desktop', 'guards/contract-projection.test.ts'],
    ['mobile', 'contracts/contract-projection.test.ts'],
    ['mobile', 'contracts/recorded-samples.test.ts'],
    ['web', 'contract-projection.test.ts'],
  ];
  for (const [app, file] of projections) {
    const input = code + `apps/${app}/tests/${file}`;
    const selected = scope(input);
    assert.equal(selected.full, false);
    assert.deepEqual(selected.apps, [app]);
    const steps = pressayPullRequestPlan(selected, packages);
    assert.deepEqual(
      ids(steps).filter((id) => id.endsWith(':verify')),
      [`${app}:verify`],
    );
    assert.ok(
      !steps
        .find((step) => step.gateId === 'test:product')
        .rawCommand.args.some((arg) => arg.endsWith(`/${file.split('/').at(-1)}`)),
    );
    if (app === 'mobile') assert.deepEqual(selected.platforms, []);
  }
});

test('共享契约扫描器变更验证包、全部客户端和扫描器自测', () => {
  const source = code + 'packages/contracts/testing/client-projection.ts';
  const selected = scope(source);
  assert.ok(selected.productPackages.includes('@pressay/contracts'));
  for (const app of ['admin', 'desktop', 'mobile', 'web']) assert.ok(selected.apps.includes(app));
  const steps = pressayPullRequestPlan(selected, packages);
  assert.ok(
    steps
      .find((step) => step.gateId === 'test:product')
      .rawCommand.args.includes('tests/server/projections/harness.test.ts'),
  );
});

test('局部回归只向产品 runner 传入仍由它负责的测试文件', () => {
  const samples = [
    'apps/admin/src/example.ts',
    'apps/desktop/src/example.ts',
    'apps/mobile/src/example.ts',
    'apps/server/src/example.ts',
    'apps/web/src/example.ts',
    'packages/assets/backdrops/backdrop.webp',
    'packages/contracts/src/common/run-phase.ts',
  ];
  for (const sample of samples) {
    for (const step of plan(code + sample)) {
      if (!['test:product', 'test:release'].includes(step.gateId)) continue;
      const files = step.rawCommand.args.filter((arg) => /\.test\.[cm]?[jt]s$/u.test(arg));
      assert.ok(files.length > 0, step.gateId);
      for (const file of files)
        assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), file);
    }
  }
});

test('预检阶段按用途、平台和依赖准备状态选取，保持执行顺序', () => {
  const full = pressayPreflightStages();
  assert.deepEqual(full.slice(-2), ['platform-dependencies', 'windows-host']);
  const mac = pressayPreflightStages({
    apps: ['desktop'],
    prPlatforms: ['macos'],
    dependenciesPrepared: true,
  });
  assert.deepEqual(
    mac,
    full.filter((stage) => !['windows-host', 'dist-prerequisites'].includes(stage)),
  );
  const windows = pressayPreflightStages({
    apps: ['desktop'],
    purpose: 'release',
    platforms: ['windows'],
  });
  assert.deepEqual(windows.slice(-3), [
    'platform-dependencies',
    'certificate-and-provenance',
    'windows-host',
  ]);
  assert.throws(() => pressayPreflightStages({ prPlatforms: ['ios'] }), /局部 PR 预检/u);
});

test('共享包覆盖自身、直接和传递消费者，也查看基线图', () => {
  assert.deepEqual(scope(code + 'packages/local-storage/src/foo.ts').apps, ['desktop', 'mobile']);
  const storage = packages.find((pkg) => pkg.name === '@pressay/local-storage');
  const orphan = { ...storage, directory: code + 'packages/orphan', name: '@pressay/orphan' };
  const after = [...packages, orphan];
  const before = after.map((pkg) => {
    if (pkg.name === '@pressay/server') return { ...pkg, dependencies: ['@pressay/local-storage'] };
    return pkg.name === '@pressay/local-storage'
      ? { ...pkg, dependencies: ['@pressay/orphan'] }
      : pkg;
  });
  assert.deepEqual(selectPullRequestScope([code + 'packages/orphan/foo.ts'], before, after).apps, [
    'desktop',
    'mobile',
    'server',
  ]);
  const local = selectPullRequestScope([code + 'packages/orphan/foo.ts'], after, after);
  assert.deepEqual(local.apps, []);
  const steps = pressayPullRequestPlan(local, after);
  assert.ok(ids(steps).includes('app-deps'));
  assert.ok(
    steps.find((step) => step.gateId === 'app-deps').rawCommand.args.includes('@pressay/orphan'),
  );
  assert.equal(
    steps.find((step) => step.gateId === 'app-deps').rawCommand.args.at(-1),
    'verify:checks',
  );
  assert.ok(
    steps.find((step) => step.gateId === 'preflight').rawCommand.args.includes('@pressay/orphan'),
  );
  const development = prChecks({
    apps: [],
    packages: after,
    productPackages: [orphan.name],
  });
  assert.ok(ids(development).includes('app-deps'));
  assert.ok(pressayPreflightStages({ apps: [] }).includes('test-collection'));
  assert.throws(
    () =>
      prChecks({
        apps: [],
        packages: [],
        productPackages: [orphan.name],
      }),
    /验收目标不存在/u,
  );
});

test('移动路径两侧都参与归属，公共配置和未知路径回退完整计划', () => {
  const moved = scope(code + 'apps/admin/a.ts', code + 'apps/server/a.ts');
  assert.deepEqual(moved.apps, ['admin', 'server']);
  for (const relative of [
    'pnpm-lock.yaml',
    'scripts/toolchain/scripts/vitest-coverage.mjs',
    'packages/deleted/src/a.ts',
  ]) {
    const result = scope(code + relative);
    assert.equal(result.full, true);
    assert.ok(ids(pressayPullRequestPlan(result, packages)).includes('default'));
  }
  assert.equal(scope(code + 'apps/server/foo.ts', 'acceptance/README.md').attestation, true);
  assert.deepEqual(scope(code + 'config/seo/gate.json').apps, ['web']);
  assert.deepEqual(
    scope(code + 'apps/server/foo.ts', code + 'apps/web/src/data/seo/entity.json').apps,
    ['server', 'web'],
  );
});

test('公共输入与人工确认同时变更时保留全部验证和专项包反查', () => {
  const manual = code + 'config/manual-cases.md';
  assert.equal(scope(code + 'config/bundle-scope.md').attestation, true);
  const global = code + 'pnpm-lock.yaml';
  const scoped = plan(
    code + 'apps/web/src/example.ts',
    code + 'packages/local-storage/src/example.ts',
    manual,
  );
  for (const id of ['web:verify', 'desktop:verify', 'mobile:verify', 'app-deps', 'attestation']) {
    assert.equal(ids(scoped).filter((step) => step === id).length, 1);
  }
  assert.equal(
    scoped.find((step) => step.gateId === 'attestation').rawCommand.args.at(-1),
    'test:bundle-scope',
  );
  assert.equal(ids(scoped).filter((id) => id === 'test:release').length, 1);
  assert.deepEqual(ids(plan(manual)), [
    'install',
    'format:check',
    'app-deps-build',
    'test:release',
    'attestation',
  ]);
  const full = plan(global, manual);
  assert.deepEqual(ids(full).slice(0, 5), [
    'install',
    'prepare-android',
    'prepare-macos',
    'app-deps-build',
    'preflight',
  ]);
  assert.deepEqual(full.find((step) => step.gateId === 'default').environment, {
    DF_PRESSAY_DESKTOP_COLLECTION_PREPARED: '1',
    DF_PRESSAY_DEPENDENCIES_PREPARED: '1',
  });
  assert.deepEqual(
    full.filter((step) => step.gateId === 'attestation').map((step) => step.rawCommand.args.at(-1)),
    ['test:bundle-scope'],
  );
});

test('仅改公开文档也执行仓库检查，契约与混合变更保留原有门禁', () => {
  const files = ['docs/architecture.md', 'docs/assets/badges/ios.svg'];
  assert.deepEqual(scope(...files).reasons.repository, files);
  assert.deepEqual(ids(plan(...files)), ['install', 'format:check', 'repository-tests']);
  const server = 'apps/server/src/example.ts';
  assert.deepEqual(ids(plan(...files, server)), [...ids(plan(server)), 'repository-tests']);
  assert.equal(scope('contracts/example.md', ...files).full, true);
  assert.throws(() => scope(), /未命中/u);
  assert.throws(() => scope('artifacts/ci/example.json'), /未命中/u);
});

test('文档站改动验证站点及官网链接，不触发原生平台构建', () => {
  const file = 'apps/docs/src/content/docs/en/overview.md';
  assert.deepEqual(scope(file).apps, ['docs', 'web']);
  assert.deepEqual(scope(file).platforms, []);
  const gates = ids(plan(file));
  assert.ok(gates.includes('docs:verify') && gates.includes('web:verify'));
  assert.ok(!gates.includes('default'));
});

test('鸿蒙专属改动只构建鸿蒙，共享改动保留跨端验证', () => {
  const file = 'apps/mobile/harmony/entry/src/main/ets/ime/ImeController.ts';
  for (const path of [file, 'apps/mobile/metro.harmony.config.js']) {
    assert.deepEqual(scope(path).apps, ['mobile']);
    assert.deepEqual(scope(path).platforms, []);
    const gates = ids(plan(path));
    assert.ok(gates.includes('harmony') && gates.includes('mobile:verify'));
    assert.ok(!gates.includes('prepare-android') && !gates.includes('ios-host'));
  }
  assert.deepEqual(scope(file, 'apps/mobile/android/Foo.kt').platforms, ['android']);
  assert.ok(ids(plan('apps/mobile/src/shared.ts')).includes('harmony'));
  assert.ok(ids(plan('pnpm-lock.yaml')).includes('harmony'));
  assert.ok(!ids(plan('apps/mobile/ios/Foo.swift')).includes('harmony'));
});

test('客户端版本状态、词典同步及领票调度变化只验证桌面和移动应用', () => {
  for (const file of [
    'packages/local-storage/src/client-policy-session.ts',
    'packages/local-storage/src/dictionary-sync.ts',
    'packages/speech-client/src/ticket-hedge.ts',
  ])
    assert.deepEqual(scope(file).apps, ['desktop', 'mobile']);
});

test('根说明与仓库用例只触发仓库检查，混合修改保留所有应用和平台门禁', () => {
  for (const file of [
    'README.md',
    'CONTRIBUTING.md',
    'tests/repository/host-swift-probes.test.mjs',
  ]) {
    assert.deepEqual(ids(plan(file)), ['install', 'format:check', 'repository-tests']);
    assert.deepEqual(ids(plan(file, 'apps/server/src/a.ts')), [
      ...ids(plan('apps/server/src/a.ts')),
      'repository-tests',
    ]);
  }
  assert.equal(scope('tests/repository/unrecognized.mjs').full, true);
  assert.equal(scope('scripts/verification/pr/run.mjs').full, true);
  assert.equal(scope('README.md', 'pnpm-lock.yaml').full, true);
});

test('HarmonyOS 命令别名仅选择本端，依赖、其他脚本及无法识别的根配置回退全量', async () => {
  const { harmonyAliasesOnly } = await import('../../scripts/verification/pr/scope.mjs');
  const a = { scripts: { test: 'test' } },
    b = { scripts: { ...a.scripts, 'harmony:dev': 'node apps/mobile/scripts/harmony.mjs dev' } };
  assert.ok(harmonyAliasesOnly(a, b) && harmonyAliasesOnly(b, a));
  assert.ok(!harmonyAliasesOnly(a, { ...b, dependencies: { x: '1' } }));
  assert.ok(!harmonyAliasesOnly(a, { scripts: { ...b.scripts, test: 'other' } }));
  assert.ok(!harmonyAliasesOnly(a, { scripts: { ...b.scripts, 'harmony:dev': 'something else' } }));
  assert.ok(scope('package.json').full);
  const selected = selectPullRequestScope(
    [
      'package.json',
      'apps/mobile/scripts/harmony.mjs',
      'apps/mobile/README.md',
      'apps/desktop/tests/guards/macos-text-injector.test.ts',
    ],
    packages,
    packages,
    true,
  );
  assert.deepEqual(selected.apps, ['desktop', 'mobile']);
  assert.deepEqual(selected.platforms, ['macos']);
  const gates = ids(pressayPullRequestPlan(selected, packages));
  for (const id of [
    'harmony',
    'macos-host',
    'e2e',
    'repository-tests',
    'desktop:verify',
    'mobile:verify',
  ])
    assert.ok(gates.includes(id));
});

test('产品测试与发布编排运行完整所属套件，真实客户端变更仍追加平台检查', () => {
  for (const [file, gate] of [
    ['tests/server/contract-fields.test.ts', 'test:product'],
    ['scripts/distribution/transaction/run.mjs', 'test:release'],
  ]) {
    const steps = plan(file);
    assert.equal(steps.find((s) => s.gateId === gate).rawCommand.args.at(-1), '--reporter=dot');
    assert.ok(!ids(steps).includes('ios-host'));
    assert.ok(ids(plan(file, 'apps/mobile/ios/Foo.swift')).includes('ios-host'));
  }
  assert.ok(scope('scripts/distribution/transaction/unknown.mjs').full);
});

test('Global and unknown inputs cover every host and prepare dependencies once', () => {
  const full = plan('unknown-file');
  const pr = plan('pnpm-lock.yaml');
  for (const steps of [full, pr]) {
    const gates = ids(steps);
    for (const id of [
      'app-deps-build',
      'preflight',
      'default',
      'web-e2e',
      'macos-host',
      'ios-host',
      'windows-helper',
      'e2e',
      'harmony',
      'repository-tests',
    ])
      assert.equal(gates.filter((g) => g === id).length, 1, id);
    assert.ok(gates.indexOf('app-deps-build') < gates.indexOf('preflight'));
    assert.ok(
      steps
        .find((s) => s.gateId === 'preflight')
        .rawCommand.args.includes('--dependencies-prepared'),
    );
    assert.equal(
      steps.find((s) => s.gateId === 'default').environment.DF_PRESSAY_DEPENDENCIES_PREPARED,
      '1',
    );
  }
});

test('Windows 通道、部署编排和证明规则分别执行宿主、完整发布回归和跨端包反查', () => {
  const windows = ids(plan('scripts/toolchain/scripts/windows-host/channel.mjs'));
  assert.ok(windows.includes('windows-helper') && windows.includes('repository-tests'));
  assert.ok(!windows.includes('macos-host'));
  const release = plan('scripts/toolchain/scripts/deployment/release.mjs');
  assert.ok(ids(release).includes('desktop:verify') && ids(release).includes('repository-tests'));
  assert.equal(
    release.find((step) => step.gateId === 'test:release').rawCommand.args.at(-1),
    '--reporter=dot',
  );
  const attestation = plan(
    'scripts/distribution/transaction/attestation.mjs',
    'apps/mobile/ios/Keyboard.swift',
  );
  assert.ok(ids(attestation).includes('ios-host'));
  assert.equal(
    attestation.find((step) => step.gateId === 'attestation').rawCommand.args.at(-1),
    'test:bundle-scope',
  );
});

test('局部格式检查使用整段 PR 基线，锁文件和全局格式配置变更仍检查全部文件', () => {
  const base = 'a'.repeat(40);
  const local = pressayPullRequestPlan(scope('apps/server/src/main.ts'), packages, base);
  assert.deepEqual(local.find((step) => step.gateId === 'format:check').rawCommand.args.slice(-2), [
    '--base',
    base,
  ]);
  for (const path of ['pnpm-lock.yaml', '.prettierrc.json', '.prettierignore']) {
    const full = pressayPullRequestPlan(scope(path), packages, base);
    assert.ok(ids(full).includes('default'));
    assert.ok(!full.some((step) => step.rawCommand.args.includes('--base')));
  }
});

test('Copy changes keep their checks and cannot narrow mixed native or unknown changes', () => {
  const listing = 'apps/mobile/store/play-store/zh-CN.json';
  const copy = 'apps/mobile/src/ui/generated-localizations.json';
  for (const file of [listing, copy]) {
    const gates = ids(plan(file));
    assert.ok(gates.includes('mobile:verify') && gates.includes('test:release'));
    assert.deepEqual(scope(file).platforms, []);
    assert.equal(gates.includes('harmony'), file === copy);
    assert.ok(!gates.includes('ios-host'));
    const mobile = plan(file).find((step) => step.gateId === 'mobile:verify');
    assert.equal(mobile.rawCommand.args.at(-1), file === copy ? 'verify:copy' : 'verify:listing');
    if (file === copy) assert.equal(mobile.environment.DF_PRESSAY_PR_MOBILE_PLATFORMS, undefined);
    assert.ok(ids(plan(file, 'apps/mobile/ios/Keyboard.swift')).includes('ios-host'));
    assert.ok(ids(plan(file, 'apps/mobile/src/native/module.ts')).includes('harmony'));
    assert.ok(scope(file, 'pnpm-lock.yaml').full);
  }
  assert.deepEqual(scope('apps/mobile/store/app-store/config.json').platforms, ['android', 'ios']);
  assert.deepEqual(ids(plan('.github/workflows/notify-slack-on-pr-merge.yml')), [
    'install',
    'format:check',
    'repository-tests',
  ]);
  assert.ok(scope('.github/workflows/pr-checks.yml').full);
});

test('Presentation-only E2E plans keep core flows and mixed changes select the entire suite', () => {
  const help = 'apps/desktop/src/renderer/hub/settings/help-pane.tsx';
  const homepage = 'apps/web/src/styles/home.css';
  const args = (steps, id) => steps.find((step) => step.gateId === id).rawCommand.args;
  assert.ok(args(plan(help), 'e2e').includes('--hub'));
  assert.ok(!ids(plan(help)).includes('windows-helper'));
  const mixed = plan(help, 'apps/desktop/src/main/ipc/register.ts');
  assert.ok(ids(mixed).includes('windows-helper') && ids(mixed).includes('macos-host'));
  assert.ok(!args(mixed, 'e2e').includes('--hub'));
  const web = args(plan(homepage), 'web-e2e').at(-1);
  for (const group of ['auth', 'billing', 'download', 'home', 'locale'])
    assert.ok(new RegExp(web, 'u').test('browser/' + group + '/a.spec.ts'));
  assert.equal(args(plan(homepage, 'apps/web/src/shared.ts'), 'web-e2e').at(-1), 'test:e2e');
  const billing = args(plan('apps/web/src/react/billing.tsx'), 'web-e2e').at(-1);
  assert.match('browser/billing/pricing.spec.ts', new RegExp(billing, 'u'));
  assert.doesNotMatch('browser/home/home-spacing.spec.ts', new RegExp(billing, 'u'));
  const full = plan(homepage, help, 'pnpm-lock.yaml');
  assert.equal(args(full, 'web-e2e').at(-1), 'test:e2e');
  assert.ok(!args(full, 'e2e').includes('--hub'));
});

test('Desktop version-only scope requires a content comparison', async () => {
  const { desktopVersionOnly } = await import('../../scripts/verification/pr/scope.mjs');
  const before = { version: '1.0.0', scripts: { verify: 'verify' } },
    after = { ...before, version: '1.0.1' };
  assert.ok(desktopVersionOnly(before, after));
  assert.ok(!desktopVersionOnly(before, { ...after, scripts: {} }));
  assert.ok(!desktopVersionOnly(before, before));
  assert.deepEqual(scope('apps/desktop/package.json').platforms, ['macos', 'windows']);
});

test('Unscoped PRs never adopt scoped shortcuts', () => {
  const steps = plan('unknown-file');
  assert.deepEqual(ids(steps), [
    'install',
    'prepare-android',
    'prepare-macos',
    'app-deps-build',
    'preflight',
    'default',
    'web-e2e',
    'ios-host',
    'macos-host',
    'windows-helper',
    'e2e',
    'repository-tests',
    'harmony',
  ]);
  assert.ok(
    !steps.find((step) => step.gateId === 'default').environment.DF_PRESSAY_PR_MOBILE_PLATFORMS,
  );
  const args = steps.flatMap((step) => step.rawCommand.args);
  assert.ok(!args.includes('--hub') && !args.includes('--copy-only'));
  assert.deepEqual(steps.find((step) => step.gateId === 'web-e2e').rawCommand.args, [
    '--dir',
    'apps/web',
    'run',
    'test:e2e',
  ]);
});
