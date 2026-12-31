import { assertResourceLockContext } from '../toolchain/scripts/agent-delivery/resource-locks.mjs';
import { batches, parallelBatch } from './pr/parallel.mjs';
import { contractDigest, withReceipt } from './pr/reuse.mjs';
import { IOS_SIMULATOR_REQUIREMENTS } from '../../apps/mobile/scripts/ios-test-requirements.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appVerificationCommands,
  verificationStep,
  executeVerificationStep,
  runVerificationPlan,
  workspaceDependencyBuildArguments,
  workspacePackages,
} from '../../scripts/toolchain/scripts/verification.mjs';
import {
  PRESSAY_PREFLIGHT_COMMAND,
  PRESSAY_LOCAL_CI_GATE_DEFINITIONS,
  releaseGates,
  selectedPressayReleasePlatforms,
  parsePressayReleasePlatforms,
  pressayReleaseVerificationApps,
  pressayPreflightResources,
} from './gates.mjs';
import archiveCiSummary from '../repository/ci-summary.mjs';

const gitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const code = '.';
const step = (id, args) => verificationStep('pressay', id, 'pnpm', ['--dir', code, ...args]);
const localStep = (id) =>
  step(id, ['exec', 'node', 'scripts/runtime/run-local.mjs', '--script', id]);
const formatStep = () => step('format:check', ['run', 'format:check', 'web']);

export function verificationCommands(platforms, packages, dependenciesPrepared = false) {
  const apps = pressayReleaseVerificationApps(platforms);
  if (apps === null && !dependenciesPrepared) {
    return [
      step('workspace-verify', [
        '--filter',
        '@pressay/*...',
        '--sort',
        '--if-present',
        'run',
        'verify',
      ]),
    ];
  }
  const allApps = packages
    .filter((pkg) => pkg.directory.startsWith('apps/'))
    .map((pkg) => pkg.directory.split('/').at(-1));
  const allPackages =
    apps === null
      ? packages.filter((pkg) => pkg.directory.startsWith('packages/')).map((pkg) => pkg.name)
      : [];
  return appVerificationCommands('pressay', apps ?? allApps, packages, allPackages, [], {
    dependenciesPrepared,
  });
}

export function productChecks(dependenciesPrepared) {
  return [
    formatStep(),
    dependenciesPrepared
      ? step('test:product', [
          'exec',
          'vitest',
          'run',
          '--config',
          'config/vitest.product.config.mjs',
          '--reporter=dot',
        ])
      : localStep('test:product'),
    localStep('test:release'),
    step('qa:devlog:replay', ['run', 'qa:devlog:replay']),
  ];
}

const productTests = 'tests';
const releaseTestsByApp = {
  desktop: [
    'scripts/distribution/packaging/mac-update-input.test.mjs',
    'scripts/distribution/transaction/acceptance-migration.test.mjs',
  ],
  mobile: [
    'scripts/verification/verify.test.mjs',
    'scripts/distribution/transaction/attestation.test.mjs',
    'scripts/distribution/publish-ios-app-store.test.ts',
  ],
  server: [
    'scripts/qa/full-race-metrics.test.mjs',
    'scripts/distribution/transaction/dev-smoke.test.mjs',
  ],
};

function scopedRegressionSteps(
  apps,
  productPackages,
  attestation,
  allProductTests,
  allReleaseTests,
) {
  const tests = new Set();
  const releaseTests = new Set(apps.flatMap((app) => releaseTestsByApp[app] ?? []));
  if (apps.includes('server')) {
    for (const file of readdirSync(path.join(gitRoot, productTests, 'server')).sort()) {
      if (file.endsWith('.test.ts')) tests.add(`server/${file}`);
    }
  }
  if (productPackages.includes('@pressay/contracts'))
    tests.add('server/projections/harness.test.ts');
  if (apps.includes('server') || apps.includes('web'))
    releaseTests.add('scripts/distribution/transaction/release-store.test.mjs');
  if (apps.includes('desktop') || apps.includes('mobile'))
    tests.add('server/projections/delivery-events.test.ts');
  if (apps.includes('desktop') || apps.includes('mobile') || apps.includes('web'))
    tests.add('mobile-web.test.ts');
  if (apps.includes('web') || productPackages.includes('@pressay/assets')) {
    tests.add('brand-geometry.test.ts');
  }
  if (apps.includes('desktop') || productPackages.includes('@pressay/assets')) {
    releaseTests.add('scripts/artwork/generate-dmg-artwork.test.ts');
  }
  if (apps.includes('web')) tests.add('server/privacy-disclosure.test.ts');
  if (apps.length || productPackages.includes('@pressay/assets'))
    tests.add('discord-theme.test.ts');
  if (apps.length) tests.add('server/session-decoupling.test.ts');
  const vitest = (id, config, files) =>
    verificationStep(
      'pressay',
      id,
      'pnpm',
      ['exec', 'vitest', 'run', '--config', config, '--reporter=dot', ...files],
      { resources: ['worktree'] },
    );
  return [
    ...(allProductTests || tests.size
      ? [
          vitest(
            'test:product',
            'config/vitest.product.config.mjs',
            allProductTests ? [] : [...tests].map((file) => `tests/${file}`),
          ),
        ]
      : []),
    ...(attestation || allReleaseTests || releaseTests.size
      ? [
          vitest(
            'test:release',
            'config/vitest.release.config.mjs',
            attestation || allReleaseTests ? [] : [...releaseTests],
          ),
        ]
      : []),
  ];
}

export function prChecks(options = {}) {
  return checks(options, false, null);
}

export function releasePlan(platforms = null) {
  const selected = parsePressayReleasePlatforms(
    Array.isArray(platforms) ? platforms.join(',') || 'none' : platforms,
  );
  return checks({}, true, selected);
}

function checks(
  {
    apps = null,
    packages = [],
    productPackages = [],
    prPlatforms = null,
    attestation = false,
    allProductTests = false,
    allReleaseTests = false,
  },
  release,
  platforms,
) {
  const preflightPurpose = release ? 'release' : 'pr';
  const desktopCollectionPrepared = { DF_PRESSAY_DESKTOP_COLLECTION_PREPARED: '1' };
  const preflight = (selected = null, selectedPackages = [], dependenciesPrepared = false) =>
    verificationStep(
      'pressay',
      'preflight',
      PRESSAY_PREFLIGHT_COMMAND.command,
      [
        ...PRESSAY_PREFLIGHT_COMMAND.args,
        ...(selected ? ['--apps', selected.join(',') || 'none'] : []),
        ...(selectedPackages.length ? ['--packages', selectedPackages.join(',')] : []),
        ...(prPlatforms === null ? [] : ['--pr-platforms', prPlatforms.join(',') || 'none']),
        ...(!release ? ['--resource-locked'] : []),
        ...(dependenciesPrepared ? ['--dependencies-prepared'] : []),
        '--purpose',
        preflightPurpose,
      ],
      {
        preflight: true,
        ...(!release
          ? {
              resources:
                selected && !selected.includes('desktop')
                  ? ['worktree']
                  : pressayPreflightResources(prPlatforms),
            }
          : {}),
      },
    );
  const prepareDependencies = (selected, selectedPackages = []) => {
    const args = workspaceDependencyBuildArguments(selected, selectedPackages);
    return args
      ? [verificationStep('pressay', 'app-deps-build', 'pnpm', args, { resources: ['worktree'] })]
      : [];
  };
  const fromGate = (definition, environment) =>
    verificationStep(
      'pressay',
      definition.id,
      definition.rawCommand.command,
      [...definition.rawCommand.args],
      {
        script: definition.script,
        resources: [...definition.resources],
        platform: definition.platform,
        platformRequirements: definition.platformRequirements,
        ...(environment ? { environment } : {}),
      },
    );
  const attestationStep = () =>
    verificationStep(
      'pressay',
      'attestation',
      'pnpm',
      ['exec', 'node', 'scripts/runtime/run-local.mjs', '--script', 'test:bundle-scope'],
      { resources: ['worktree'] },
    );
  // Release environment check runs first and fails within seconds: local dev-stack ports and,
  // when Windows is in scope, the Windows host (address, interfering processes, clipboard).
  const environmentStep = (selectedPlatforms, id = 'environment') =>
    verificationStep(
      'pressay',
      id,
      'node',
      [
        'scripts/verification/preflight/release-environment.mjs',
        '--platforms',
        selectedPlatforms === null ? 'all' : selectedPlatforms.join(',') || 'none',
      ],
      { preflight: true },
    );
  if (apps !== null) {
    const selected = apps.filter((app) => app !== 'attestation');
    const hasWorkspace = selected.length || productPackages.length;
    const runAttestation = attestation || apps.includes('attestation');
    const prepared = prepareDependencies(
      runAttestation ? [...new Set([...selected, 'desktop', 'mobile'])] : selected,
      productPackages,
    );
    const commands = [
      formatStep(),
      ...prepared,
      ...(hasWorkspace ? [preflight(selected, productPackages, true)] : []),
    ];
    if (hasWorkspace) {
      const workspace = appVerificationCommands(
        'pressay',
        selected,
        packages,
        productPackages,
        ['worktree'],
        { verifyDependencies: false, dependenciesPrepared: true },
      );
      for (const step of workspace) {
        if (
          selected.includes('desktop') &&
          ['desktop:verify', 'workspace-verify'].includes(step.gateId)
        ) {
          step.environment = { ...desktopCollectionPrepared };
        }
        if (
          prPlatforms !== null &&
          selected.includes('mobile') &&
          ['mobile:verify', 'workspace-verify'].includes(step.gateId)
        ) {
          step.environment = {
            ...step.environment,
            DF_PRESSAY_PR_MOBILE_PLATFORMS:
              prPlatforms.filter((platform) => ['android', 'ios'].includes(platform)).join(',') ||
              'none',
          };
        }
      }
      commands.push(...workspace);
    }
    commands.push(
      ...scopedRegressionSteps(
        selected,
        productPackages,
        runAttestation,
        allProductTests,
        allReleaseTests,
      ),
    );
    if (runAttestation) commands.push(attestationStep());
    for (const definition of PRESSAY_LOCAL_CI_GATE_DEFINITIONS) {
      if (
        selected.includes(definition.app) &&
        (prPlatforms === null ||
          !definition.releasePlatform ||
          prPlatforms.includes(definition.releasePlatform))
      ) {
        commands.push(fromGate(definition));
      }
    }
    return commands;
  }
  const gates = release ? releaseGates(platforms) : PRESSAY_LOCAL_CI_GATE_DEFINITIONS;
  const selected = pressayReleaseVerificationApps(platforms);
  // On a shared Windows host the Android build uses WSL. Check ports first,
  // then require the full clean desktop immediately before interactive gates.
  const sharedHost =
    release &&
    process.platform === 'win32' &&
    process.env.DF_PRESSAY_WSL_NODE &&
    platforms?.includes('windows') &&
    platforms.includes('android');
  const defaultEnvironment = {
    ...(selected === null || selected.includes('desktop') ? desktopCollectionPrepared : {}),
    ...(!release ? { DF_PRESSAY_DEPENDENCIES_PREPARED: '1' } : {}),
    ...(release ? { DF_PRESSAY_RELEASE_TESTS: '1' } : {}),
  };
  return [
    ...(release
      ? [environmentStep(sharedHost ? platforms.filter((p) => p !== 'windows') : platforms)]
      : []),
    ...(!release ? prepareDependencies(null) : []),
    preflight(selected, [], !release),
    ...gates.flatMap((definition) => [
      ...(sharedHost && definition.id === 'windows-helper'
        ? [environmentStep(platforms, 'windows-environment')]
        : []),
      fromGate(definition, definition.id === 'default' ? defaultEnvironment : null),
    ]),
    ...(release && (!platforms || platforms.includes('ios'))
      ? [
          verificationStep(
            'pressay',
            'ios-release-qa',
            'pnpm',
            ['--dir', 'apps/mobile', 'run', 'ios:qa', '--', '--build-only'],
            {
              resources: ['ios-host', 'worktree'],
              platform: 'ios-host',
              platformRequirements: IOS_SIMULATOR_REQUIREMENTS,
            },
          ),
        ]
      : []),
    ...(release && (!platforms || platforms.includes('android'))
      ? [
          verificationStep(
            'pressay',
            'android-release-qa',
            'pnpm',
            ['--dir', 'apps/mobile', 'run', 'android:qa'],
            { resources: ['worktree'] },
          ),
        ]
      : []),
    ...(release && platforms === null ? [harmonyStep(), repositoryStep()] : []),
    ...(attestation ? [attestationStep()] : []),
  ];
}

export const repositoryStep = () =>
  verificationStep(
    'pressay',
    'repository-tests',
    'node',
    ['scripts/runtime/run-local.mjs', '--script', 'test:repository'],
    { resources: ['worktree'] },
  );
export const harmonyStep = () =>
  verificationStep(
    'pressay',
    'harmony',
    'node',
    ['apps/mobile/scripts/verification/test-harmony.mjs'],
    { resources: ['worktree'] },
  );

// Site outputs may only be shared by steps from this invocation.
function siteRun(commands) {
  const id = randomUUID();
  return commands.map((step) =>
    ['default', 'docs:verify', 'web:verify', 'web-e2e'].includes(step.gateId)
      ? { ...step, environment: { ...step.environment, DF_PRESSAY_SITE_RUN: id } }
      : step,
  );
}

export const releaseGateEvidencePath = (head) =>
  path.join(gitRoot, 'artifacts/commands/verify/release', `${head}.json`);

const sourceIdentity = () => ({
  head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: gitRoot, encoding: 'utf8' }).trim(),
  dirty: !!execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], {
    cwd: gitRoot,
    encoding: 'utf8',
  }).trim(),
});

/**
 * PR: Verify execution step by step and archive the current candidate results as product CI evidence; failed rounds are also covered.
 * The access record for the missing execution environment is marked as "not executed". The remaining access records are still operational, so this round cannot pass.
 */
export function runPullRequest(
  planOrCommands,
  execute = executeVerificationStep,
  { root = gitRoot, identity = sourceIdentity, expectedHead, base } = {},
) {
  const source = identity(),
    startedAt = new Date().toISOString(),
    steps = [];
  const started = performance.now();
  if (source.dirty || (expectedHead && source.head !== expectedHead))
    throw new Error('PR 验证要求干净 HEAD 与候选一致');
  let commands = [],
    scope,
    planningMs;
  let failure = null,
    sourceUnchanged = false;
  try {
    try {
      const plan =
        typeof planOrCommands === 'function' ? planOrCommands() : { commands: planOrCommands };
      ({ commands, scope } = plan);
      if (!commands.length) throw new Error('PR 验证要求非空计划');
    } finally {
      planningMs = Math.round(performance.now() - started);
    }
    const real = execute === executeVerificationStep;
    if (real) commands = siteRun(commands);
    for (const batch of real ? batches(commands) : commands.map((command) => [command])) {
      if (batch.length > 1) {
        const records = parallelBatch(batch);
        steps.push(...records);
        assertBatch(batch, records);
        continue;
      }
      const [command] = batch;
      const start = new Date().toISOString(),
        stepStarted = performance.now();
      const record = (result) => ({
        name: `验证 pressay/${command.gateId}`,
        ...result,
        startedAt: start,
        finishedAt: new Date().toISOString(),
        durationMs: Math.round(performance.now() - stepStarted),
      });
      let result;
      try {
        const run = () => execute({ ...command, measureLock: true });
        result = real ? withReceipt(command, run) : run();
      } catch (error) {
        steps.push(record({ status: 'failed', exitCode: 1, ...error.timings }));
        throw error;
      }
      steps.push(record(result));
      if (
        result?.status !== 'not-executed' &&
        (result?.status !== 'passed' || result.exitCode !== 0)
      ) {
        throw new Error(`PR 门禁未通过：${command.gateId}`);
      }
    }
    const missing = steps.filter((step) => step.status === 'not-executed').map((step) => step.name);
    if (missing.length) throw new Error(`PR 必跑门禁未执行：${missing.join('、')}`);
  } catch (error) {
    failure = error;
  } finally {
    const after = identity();
    sourceUnchanged = !after.dirty && after.head === source.head;
    const passed = !failure && sourceUnchanged && steps.length === commands.length;
    archiveCiSummary({
      root,
      summary: {
        head: source.head,
        products: ['pressay'],
        status: passed ? 'passed' : 'failed',
        sourceUnchanged,
        ...(base ? { base } : {}),
        ...(scope ? { scope } : {}),
        plannedSteps: commands.map((step) => step.gateId),
        environment: { node: process.version },
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Math.round(performance.now() - started),
        planningMs,
        steps,
        ...(failure ? { error: failure.message } : {}),
      },
    });
  }
  if (failure) throw failure;
  if (!sourceUnchanged) throw new Error('PR 验证期间源码变化');
  return steps;
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Everything that decides what a release step runs; a changed definition never reuses an old pass. */
export function releaseStepDefinitionSha256(command) {
  return sha256(
    JSON.stringify({
      gateId: command.gateId,
      script: command.script ?? null,
      rawCommand: command.rawCommand,
      environment: command.environment ?? null,
      resources: command.resources ?? [],
      platform: command.platform ?? null,
      platformRequirements: command.platformRequirements ?? null,
    }),
  );
}

// Unreadable inputs must never turn two unrelated runs into a cache hit.
function releaseContracts() {
  try {
    return contractDigest();
  } catch {
    return null;
  }
}

/** A resumed run must also match the external inputs read by the product tests. */
export function releaseRunEnvironment({ frozenCandidate = null } = {}) {
  return {
    node: process.version,
    host: `${process.platform}-${process.arch}`,
    pressayReleasePlatforms: selectedPressayReleasePlatforms(),
    ...(process.platform === 'win32'
      ? { backendChecks: process.env.DF_PRESSAY_RELEASE_BACKEND !== '0' }
      : {}),
    nodeOptions: process.env.NODE_OPTIONS ?? '',
    contractDigest: releaseContracts(),
    frozenCandidateSha256: frozenCandidate ? sha256(readFileSync(frozenCandidate)) : null,
  };
}

/**
 * Passed steps of an earlier release round that this round may keep instead of rerunning: the
 * same clean HEAD, the same run environment and the same step definition. Preflight always reruns
 * because it checks the machine as it is now; steps without a definition digest (the actual
 * candidate steps appended afterwards) are never reused. `DF_PRESSAY_RELEASE_FRESH=1` disables reuse.
 */
export function reusableReleaseSteps(previous, { head, environment }, env = process.env) {
  const reusable = new Map();
  if (env.DF_PRESSAY_RELEASE_FRESH === '1' || !environment?.contractDigest) return reusable;
  if (!previous || previous.head !== head || previous.sourceUnchanged !== true) return reusable;
  if (JSON.stringify(previous.environment) !== JSON.stringify(environment)) return reusable;
  for (const step of previous.steps ?? []) {
    if (
      step.status === 'passed' &&
      step.exitCode === 0 &&
      typeof step.definitionSha256 === 'string' &&
      step.name !== 'pressay/preflight'
    )
      reusable.set(`${step.name}\0${step.definitionSha256}`, step);
  }
  return reusable;
}

function readPreviousEvidence(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function run(
  commands,
  options,
  execute = executeVerificationStep,
  { identity = sourceIdentity, evidencePath = releaseGateEvidencePath, log = process.stderr } = {},
) {
  if (options.platforms !== undefined && options.platforms !== null) {
    const platforms = parsePressayReleasePlatforms(
      Array.isArray(options.platforms) ? options.platforms.join(',') || 'none' : options.platforms,
    );
    process.env.DF_PRESSAY_RELEASE_PLATFORMS = platforms.join(',') || 'none';
  }
  const source = identity(),
    startedAt = new Date().toISOString(),
    steps = [];
  if (source.dirty || !commands.length) throw new Error('发布验收要求干净 HEAD 与非空计划');
  const file = evidencePath(source.head);
  const environment = releaseRunEnvironment(options);
  const reusable = reusableReleaseSteps(readPreviousEvidence(file), {
    head: source.head,
    environment,
  });
  let sourceUnchanged = false;
  try {
    for (const command of commands) {
      const name = `pressay/${command.gateId}`;
      const definitionSha256 = releaseStepDefinitionSha256(command);
      const kept = command.preflight ? null : reusable.get(`${name}\0${definitionSha256}`);
      if (kept) {
        log.write(`[verify] 复用同 HEAD 已通过的 ${name}（${kept.startedAt}）\n`);
        steps.push({ ...kept, name, definitionSha256, reused: true });
        continue;
      }
      const start = new Date().toISOString();
      let result;
      try {
        result = execute(command);
      } catch (error) {
        steps.push({
          name,
          status: 'failed',
          exitCode: 1,
          definitionSha256,
          startedAt: start,
          finishedAt: new Date().toISOString(),
        });
        throw error;
      }
      steps.push({
        name,
        ...result,
        definitionSha256,
        startedAt: start,
        finishedAt: new Date().toISOString(),
      });
      if (result?.status !== 'passed' || result.exitCode !== 0)
        throw new Error(`发布门禁未实际通过：${command.gateId}`);
    }
  } finally {
    const after = identity();
    if (!source.dirty) {
      sourceUnchanged =
        !after.dirty &&
        after.head === source.head &&
        releaseContracts() === environment.contractDigest;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(
        file,
        JSON.stringify(
          {
            head: source.head,
            status:
              sourceUnchanged &&
              steps.length === commands.length &&
              steps.every((s) => s.status === 'passed')
                ? 'passed'
                : 'failed',
            sourceUnchanged,
            environment,
            startedAt,
            finishedAt: new Date().toISOString(),
            steps,
          },
          null,
          2,
        ) + '\n',
      );
    }
  }
  if (!sourceUnchanged) throw new Error('发布验收期间源码变化');
}

function assertBatch(batch, records) {
  const bad = records.find(
    (record) =>
      record.status !== 'not-executed' && (record.status !== 'passed' || record.exitCode !== 0),
  );
  if (bad) throw new Error(bad.name + ' ' + (bad.error ?? 'failed'));
  if (
    records.length !== batch.length ||
    records.some((r, i) => r.name !== '验证 pressay/' + batch[i].gateId)
  )
    throw new Error('Incomplete PR batch');
}

// The workspace batch runs under the parent gate's lock. It cannot select a plan.
if (import.meta.main) {
  if (process.argv.length !== 2) throw Error('Unexpected workspace arguments');
  assertResourceLockContext(['worktree'], gitRoot);
  const prepared = process.env.DF_PRESSAY_DEPENDENCIES_PREPARED === '1';
  const steps = [
    ...productChecks(prepared),
    ...verificationCommands(selectedPressayReleasePlatforms(), workspacePackages(), prepared),
  ];
  if (!prepared) runVerificationPlan(steps);
  else
    for (const batch of batches(steps)) {
      if (batch.length === 1) withReceipt(batch[0], () => runVerificationPlan(batch)[0]);
      else {
        const records = parallelBatch(batch);
        assertBatch(batch, records);
        for (const record of records) {
          console.log('[pr-step]', JSON.stringify(record));
          if (record.status !== 'passed') throw new Error(record.name + ' missing');
        }
      }
    }
}
