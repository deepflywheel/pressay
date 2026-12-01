import { productPaths, productProcessEnvironment, codeRoot } from './product-integration.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { preparedVerificationArguments } from './verification-preparation.mjs';
import { sourceDependencyNames, publishedReferences } from './dependency-references.mjs';

const gitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

export function dependencyClosure(root, packages) {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const visited = new Set();
  function visit(name) {
    if (visited.has(name)) return;
    visited.add(name);
    for (const dependency of byName.get(name)?.dependencies ?? []) visit(dependency);
  }
  visit(root.name);
  return visited;
}

export function verificationStep(product, id, command, args, properties = {}) {
  return {
    product,
    script: `verify:${id}`,
    gateId: id,
    preflight: false,
    implementationRoot: false,
    rawCommand: { command, args },
    resources: [],
    platform: null,
    ...properties,
  };
}

export function workspaceDependencyBuildArguments(apps, productPackages = []) {
  const filters =
    apps === null
      ? ['./packages/*']
      : [
          ...new Set([
            ...apps.map((app) => `@pressay/${app}^...`),
            ...productPackages.map((name) => `${name}...`),
          ]),
        ];
  return filters.length
    ? [
        ...filters.flatMap((filter) => ['--filter', filter]),
        '--sort',
        '--if-present',
        'run',
        'build',
      ]
    : null;
}

/** General workspace assembly; product-specific items are added by product definition. */
export function appVerificationCommands(
  product,
  apps,
  packages,
  productPackages = [],
  resources = [],
  { verifyDependencies = true, dependenciesPrepared = false } = {},
) {
  const commands = [];
  const step = (id, command, args) => verificationStep(product, id, command, args, { resources });
  const appPackages = apps.map((app) => packages.find((p) => p.directory === `apps/${app}`));
  if (appPackages.some((p) => !p)) throw new Error(`${product} 的 App 验收入口缺失`);
  const dependencies = new Set(
    productPackages.filter((name) => packages.some((p) => p.name === name)),
  );
  if (dependencies.size !== new Set(productPackages).size)
    throw new Error(`${product} 的共享包验收目标不存在`);
  const changedPackages = packages.filter((p) => dependencies.has(p.name));
  for (const app of appPackages) {
    if (!(app.scripts?.verify ?? app.hasVerify))
      throw new Error(`${app.name} 缺少所属 verify 验收入口`);
  }
  for (const pkg of changedPackages) {
    if (!(pkg.scripts?.verify ?? pkg.hasVerify))
      throw new Error(`${pkg.name} 缺少所属 verify 验收入口`);
  }
  const prepared =
    !dependenciesPrepared &&
    verifyDependencies &&
    preparedVerificationArguments(
      [...appPackages, ...changedPackages].map((pkg) => pkg.name),
      packages,
    );
  if (prepared)
    return [
      step('workspace-verify', 'pnpm', ['--dir', productPaths(product, gitRoot).code, ...prepared]),
    ];
  for (const app of [...appPackages, ...changedPackages]) {
    for (const name of dependencyClosure(app, packages)) {
      if (name !== app.name && packages.some((p) => p.name === name)) dependencies.add(name);
    }
  }
  if (!dependenciesPrepared && dependencies.size) {
    const filters = [...dependencies].sort().flatMap((name) => ['--filter', name]);
    commands.push(
      step('app-deps-build', 'pnpm', [
        '--dir',
        productPaths(product, gitRoot).code,
        ...filters,
        '--sort',
        '--if-present',
        'run',
        'build',
      ]),
    );
  }
  const verifiedPackages = verifyDependencies ? [...dependencies] : productPackages;
  const checksOnly = new Set(
    dependenciesPrepared
      ? packages.filter((pkg) => pkg.scripts?.['verify:checks']).map((pkg) => pkg.name)
      : [],
  );
  const publicVerify = verifiedPackages.filter((name) => !checksOnly.has(name));
  for (const [script, names] of [
    ['verify:checks', verifiedPackages.filter((name) => checksOnly.has(name))],
    ['verify', publicVerify],
  ]) {
    if (!names.length) continue;
    const filters = names.sort().flatMap((name) => ['--filter', name]);
    commands.push(
      step(
        script === 'verify:checks' && publicVerify.length ? 'app-deps-checks' : 'app-deps',
        'pnpm',
        [
          '--dir',
          productPaths(product, gitRoot).code,
          ...filters,
          '--sort',
          '--if-present',
          'run',
          script,
        ],
      ),
    );
  }
  for (const app of appPackages) {
    const scripts = app.scripts ?? (app.hasVerify ? { verify: true } : {});
    if (!scripts.verify) throw new Error(`${app.name} 缺少所属 verify 验收入口`);
    const id = app.directory.split('/').at(-1);
    commands.push(step(`${id}:verify`, 'pnpm', ['--dir', app.directory, 'run', 'verify']));
  }
  return commands;
}

function standardVerificationPlan(
  product,
  {
    apps = null,
    packages = [],
    productPackages = [],
    profile = 'default',
    gate = null,
    platforms = null,
  } = {},
) {
  if (gate || profile !== 'default' || platforms !== null)
    throw new Error(`${product} 不支持该验收选择`);
  return apps !== null
    ? appVerificationCommands(product, apps, packages, productPackages)
    : [
        verificationStep(
          product,
          null,
          'pnpm',
          ['--dir', productPaths(product, gitRoot).code, 'run', 'verify:checks'],
          { script: 'verify' },
        ),
      ];
}

export function productVerificationDefinition(product) {
  if (!/^[a-z][a-z0-9-]*$/u.test(product)) throw new Error('产品身份无效');
  const manifestPath = path.join(gitRoot, productPaths(product, gitRoot).code, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    manifest.scripts?.verify !== `node ${manifest.dfVerificationEntry} ${product}` ||
    (!manifest.dfVerification && !manifest.scripts?.['verify:checks'])
  ) {
    throw new Error(`${product} 缺少统一 verify 或内部验收实现`);
  }
  if (!manifest.dfVerification)
    return { plan: (options) => standardVerificationPlan(product, options) };
  if (manifest.dfVerificationEntry) {
    const workspace = fs.realpathSync.native(path.dirname(manifestPath));
    const entry = manifest.dfVerificationEntry;
    if (
      typeof entry !== 'string' ||
      !/^[a-zA-Z0-9_./-]+\.mjs$/u.test(entry) ||
      path.isAbsolute(entry) ||
      entry.split('/').includes('..') ||
      !fs.existsSync(path.join(workspace, entry)) ||
      !fs.realpathSync.native(path.join(workspace, entry)).startsWith(workspace + path.sep)
    ) {
      throw new Error('产品验收入口必须在产品 workspace 内');
    }
  }
  const entry = manifest.dfVerification;
  if (entry !== './scripts/verification/verify.mjs')
    throw new Error(`${product} 验收定义必须位于产品 scripts/verification/verify.mjs`);
  const definition = require(path.resolve(path.dirname(manifestPath), entry));
  if (typeof definition.plan !== 'function') throw new Error(`${product} 未导出验收计划`);
  return definition;
}

export function productVerificationPlan(product, options = {}) {
  const result = productVerificationDefinition(product).plan(options);
  if (
    !Array.isArray(result) ||
    (!result.length && (!Array.isArray(options.apps) || options.apps.length))
  ) {
    throw new Error(`${product} 验收计划为空或无效`);
  }
  for (const step of result) {
    if (
      step.product !== product ||
      !step.rawCommand?.command ||
      !Array.isArray(step.rawCommand.args)
    ) {
      throw new Error(`${product} 验收步骤归属或命令无效`);
    }
  }
  const manifest = JSON.parse(
    fs.readFileSync(
      path.join(gitRoot, productPaths(product, gitRoot).code, 'package.json'),
      'utf8',
    ),
  );
  const selectedApps = options.apps;
  const includeRepositoryTests =
    (!options.gate || options.gate === 'default') &&
    !['native', 'release'].includes(options.profile) &&
    !(options.purpose === 'pr' && Array.isArray(selectedApps)) &&
    (!Array.isArray(selectedApps) ||
      selectedApps.some((app) => app !== 'attestation') ||
      options.productPackages?.length);
  if (includeRepositoryTests && manifest.scripts?.['verify:repository']) {
    return [
      ...result,
      verificationStep(product, 'repository-tests', 'pnpm', [
        '--dir',
        productPaths(product, gitRoot).code,
        'run',
        'verify:repository',
      ]),
    ];
  }
  return result;
}

export function parseVerificationArguments(argv) {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  const options = { apps: null, profile: 'default', gate: null };
  const seen = new Set();
  const names = new Map([
    ['--apps', 'apps'],
    ['--profile', 'profile'],
    ['--gate', 'gate'],
    ['--platforms', 'platforms'],
  ]);
  for (let i = 0; i < args.length; i += 2) {
    const key = names.get(args[i]);
    const value = args[i + 1];
    if (!key || seen.has(key) || !value || value.startsWith('-'))
      throw new Error('verify 仅接受 --apps、--profile、--gate 或 --platforms 的明确取值');
    seen.add(key);
    options[key] = key === 'apps' ? [...new Set(value.split(','))] : value;
    if (
      (key === 'apps' ? options.apps : key === 'platforms' ? value.split(',') : [value]).some(
        (v) => !/^[a-z][a-z0-9-]*$/u.test(v),
      )
    )
      throw new Error('验收范围无效');
  }
  if (options.gate && (options.apps || options.profile !== 'default'))
    throw new Error('--gate 不与 --apps 或 --profile 组合');
  if (options.platforms !== undefined && options.profile !== 'release')
    throw new Error('--platforms 仅用于 --profile release');
  return options;
}

export function executeVerificationStep(step) {
  const { command, args } = step.rawCommand;
  if (step.platform) {
    const { resolveGatePlatformRoute } = require('./agent-delivery/platform-routing.mjs');
    const route = resolveGatePlatformRoute(step);
    if (route.route === 'not-executed') {
      process.stdout.write(`[verify] ${step.product}/${step.gateId} 未执行：${route.reason}\n`);
      return { status: 'not-executed', exitCode: null, reason: route.reason };
    }
  }
  const executable =
    command === 'node'
      ? process.execPath
      : command === 'pnpm' && process.platform === 'win32'
        ? 'pnpm.cmd'
        : command;
  const source = { ...process.env };
  delete source.DF_PRESSAY_PR_MOBILE_PLATFORMS;
  const env = productProcessEnvironment(step.product, { ...source, ...step.environment }, gitRoot);
  const result = step.resources?.length
    ? require('./agent-delivery/resource-locks.mjs').spawnWithResourceLocks(executable, args, {
        cwd: gitRoot,
        stdio: 'inherit',
        resources: step.resources,
        env,
        measureLock: step.measureLock,
      })
    : spawnSync(executable, args, {
        cwd: gitRoot,
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env,
      });
  if (result.error) throw result.error;
  const timings = result.lockWaitMs === undefined ? {} : { lockWaitMs: result.lockWaitMs };
  if (result.status !== 0) {
    const error = new Error(
      `验收 ${step.product}/${step.gateId ?? 'default'} 失败（exit=${String(result.status ?? 'signal')}）`,
    );
    error.timings = timings;
    throw error;
  }
  return { status: 'passed', exitCode: 0, ...timings };
}

export function runVerificationPlan(plan, execute = executeVerificationStep) {
  const results = [];
  for (const step of plan) {
    process.stdout.write(`[verify] ${step.product}/${step.gateId ?? 'default'}\n`);
    results.push(execute(step));
  }
  return results;
}

export function workspacePackages(candidates = null) {
  const directories = ['apps', 'packages'].flatMap((group) =>
    fs
      .readdirSync(path.join(codeRoot, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${group}/${entry.name}/package.json`),
  );
  return [...new Set(candidates ?? directories)]
    .filter(
      (file) =>
        /^(?:apps|packages)\/[^/]+\/package.json$/u.test(file) &&
        fs.existsSync(path.join(gitRoot, file)),
    )
    .map((file) => {
      const p = JSON.parse(fs.readFileSync(path.join(gitRoot, file), 'utf8'));
      return {
        name: p.name,
        directory: path.posix.dirname(file),
        scripts: p.scripts ?? {},
        hasVerify: !!p.scripts?.verify,
        dependencies: sourceDependencyNames(p),
        releases: publishedReferences(path.posix.dirname(file), p, gitRoot).map((p) => p.file),
      };
    });
}

export function assertToolchain() {
  const node = fs.readFileSync(path.join(gitRoot, '.nvmrc'), 'utf8').trim().replace(/^v/u, '');
  const manager = JSON.parse(
    fs.readFileSync(path.join(gitRoot, 'package.json'), 'utf8'),
  ).packageManager;
  const pnpm = /^pnpm@([^+]+)/u.exec(manager ?? '')?.[1];
  const actual = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['--version'], {
    cwd: gitRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (
    process.versions.node !== node ||
    !pnpm ||
    actual.status !== 0 ||
    actual.stdout.trim() !== pnpm
  ) {
    throw new Error('Node / pnpm 必须与仓库声明一致；先准备统一工具链与 workspace 依赖');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The product definition will be imported from this module. First, complete the evaluation of the entry module, then synchronize the loading of the product definition to avoid a require/import loop in the CLI.
  setImmediate(() => {
    try {
      const [product, ...argv] = process.argv.slice(2);
      const options = parseVerificationArguments(argv);
      assertToolchain();
      options.packages = workspacePackages();
      const definition = productVerificationDefinition(product);
      const plan = productVerificationPlan(product, options);
      if (definition.run) definition.run(plan, options);
      else runVerificationPlan(plan);
    } catch (error) {
      process.stderr.write(`[verify] ${error.message}\n`);
      process.exitCode = 1;
    }
  });
}
