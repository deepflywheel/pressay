import { assertOwnedInput } from './input-boundary.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cachedBuild, withBuildLocks } from './build-cache/index.mjs';
import { spawnLibraryCommand } from './spawn-command.mjs';
import { typecheckComponents, typecheckDependencyPlan } from './typecheck-dependencies.mjs';
import { runLibraryBuild } from './library-build.mjs';

const requireTool = createRequire(new URL('../../../package.json', import.meta.url));

export async function runAppBuild(options = {}) {
  const packageRoot = fs.realpathSync.native(options.packageRoot ?? process.cwd());
  assertOwnedInput(
    options.repositoryRoot ?? path.resolve(import.meta.dirname, '../../..'),
    packageRoot,
  );
  const state = path.join(packageRoot, 'node_modules/.cache/df-build/app-entry');
  fs.mkdirSync(state, { recursive: true });
  const release = await requireTool('proper-lockfile').lock(state, {
    stale: 120000,
    update: 10000,
    retries: { retries: 120, factor: 1.1, minTimeout: 100, maxTimeout: 1000 },
  });
  try {
    return await runAppBuildUnlocked({ ...options, packageRoot });
  } finally {
    await release();
  }
}

async function runAppBuildUnlocked({
  repositoryRoot = path.resolve(import.meta.dirname, '../../..'),
  packageRoot = process.cwd(),
  env = process.env,
  variant,
} = {}) {
  repositoryRoot = fs.realpathSync.native(repositoryRoot);
  packageRoot = fs.realpathSync.native(packageRoot);
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  const base = manifest.dfAppBuild;
  if (
    variant &&
    (!/^[a-z][a-z0-9-]*$/u.test(variant) || !Object.hasOwn(base?.variants ?? {}, variant))
  )
    throw new Error('未知 App 构建目标');
  const definition = variant ? { ...base, ...base.variants[variant] } : base;
  const source = definition?.source ?? 'build:source';
  const verify = definition?.verify ?? 'build:verify';
  if (
    !definition ||
    !Array.isArray(definition.outputs) ||
    !definition.outputs.length ||
    !Array.isArray(definition.environment) ||
    !manifest.scripts?.[source]
  )
    throw new Error(`${manifest.name} 缺少 App 构建声明`);
  // Product configurations can only be injected through the company's ENV interface and cannot be implicitly read by the client builder for local configurations that are not included in the input.
  if (
    definition.environmentPrefixes?.length &&
    fs.readdirSync(packageRoot).some((name) => name === '.env' || name.startsWith('.env.'))
  )
    throw new Error('App 构建禁止 app-local 环境文件');
  const names = Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
  })
    .filter(([, spec]) => spec.startsWith('workspace:'))
    .map(([name]) => name);
  let targets = [];
  if (names.length) {
    let workspace = packageRoot;
    while (!fs.existsSync(path.join(workspace, 'pnpm-workspace.yaml'))) {
      const parent = path.dirname(workspace);
      if (parent === workspace) throw new Error('App 依赖缺少 workspace');
      workspace = parent;
    }
    const plan = typecheckDependencyPlan(typecheckComponents(workspace), names, {
      allowSourceOnly: true,
    });
    if (definition.workspaceDependencies === true)
      for (const component of plan) {
        if (
          !component.manifest.dfLibraryBuild.outputs?.length &&
          component.manifest.scripts['build:source'] === 'pnpm run typecheck'
        ) {
          const { runTypecheck } = await import('./typecheck.mjs');
          await runTypecheck({ repositoryRoot, packageRoot: component.packageRoot, env });
        } else await runLibraryBuild({ repositoryRoot, packageRoot: component.packageRoot, env });
      }
    targets = plan
      .filter((component) => component.manifest.dfLibraryBuild.outputs?.length)
      .map((component) => ({ packageRoot: component.packageRoot, name: 'library' }));
  }
  for (const script of [
    ...(definition.workspaceDependencies === true ? [] : ['build:deps']),
    'build:prepare',
  ]) {
    if (manifest.scripts[script])
      await spawnLibraryCommand('pnpm', ['run', script], { cwd: packageRoot, env });
  }
  return withBuildLocks({ repositoryRoot, targets }, async () => {
    const require = createRequire(path.join(packageRoot, 'package.json'));
    const toolchain = Object.fromEntries(
      (definition.tools ?? []).map((name) => [
        name,
        JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`), 'utf8')).version,
      ]),
    );
    if (definition.calendar)
      toolchain.calendar = {
        localYear: new Date().getFullYear(),
        utcYear: new Date().getUTCFullYear(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    const bypass = (definition.bypassEnvironment ?? []).some((name) => env[name]);
    const result = bypass
      ? (await spawnLibraryCommand('pnpm', ['run', source], { cwd: packageRoot, env }),
        { cached: false, bypassed: true })
      : await cachedBuild({
          repositoryRoot,
          packageRoot,
          name: variant ? `app-${variant}` : 'app',
          command: ['pnpm', 'run', source],
          inputs: [
            path.relative(packageRoot, fs.realpathSync.native(import.meta.filename)),
            ...(definition.inputs ?? []),
          ],
          appSources: definition.sources,
          outputs: definition.outputs,
          outputDirectory: definition.outputDirectory,
          environment: [
            ...definition.environment,
            ...Object.keys(env).filter((name) =>
              (definition.environmentPrefixes ?? []).some((prefix) => name.startsWith(prefix)),
            ),
          ],
          toolchain,
          env,
        });
    if (manifest.scripts[verify])
      await spawnLibraryCommand('pnpm', ['run', verify], { cwd: packageRoot, env });
    return result;
  });
}
if (
  process.argv[1] &&
  fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(import.meta.filename)
) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && !args[0].startsWith('--variant=')))
      throw new Error('App 构建参数由 build:source 声明');
    const variant = args[0]?.slice('--variant='.length);
    if (args.length && !variant) throw new Error('未知 App 构建目标');
    const result = await runAppBuild({ variant });
    console.log(
      `[app-build] ${result.materialized ? 'materialized' : result.cached ? 'restored' : 'built'}`,
    );
  } catch (error) {
    process.stderr.write(`[app-build] ${error.message}\n`);
    process.exitCode = 1;
  }
}
