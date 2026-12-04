import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { turboCacheDirectory } from '../turbo.mjs';
import { spawnLibraryCommand } from '../spawn-command.mjs';
import { assertCacheContext } from './context.mjs';
import { buildInputs } from './inputs.mjs';
import { copyOutput, clearOutput, snapshot } from './execute.mjs';
import { inputData, inputDigest, readMaterialized, writeMaterialized } from './materialized.mjs';

async function lockTask(repositoryRoot, packageRoot, name) {
  const state = path.join(packageRoot, 'node_modules/.cache/df-build', name);
  fs.mkdirSync(state, { recursive: true });
  const require = createRequire(path.join(repositoryRoot, 'package.json'));
  return require('proper-lockfile').lock(state, {
    stale: 120000,
    update: 10000,
    retries: { retries: 120, factor: 1.1, minTimeout: 100, maxTimeout: 1000 },
  });
}
export async function withBuildLocks({ repositoryRoot, targets }, action) {
  const releases = [];
  try {
    for (const target of [...targets].sort((a, b) => (a.packageRoot < b.packageRoot ? -1 : 1)))
      releases.push(await lockTask(repositoryRoot, target.packageRoot, target.name));
    return await action();
  } finally {
    for (const release of releases.reverse()) await release();
  }
}

export async function cachedBuild({
  repositoryRoot,
  packageRoot,
  name,
  command,
  prepare,
  prepareOutput,
  outputs,
  outputDirectory,
  environment = [],
  toolchain = {},
  inputs = [],
  sourcePaths,
  typeProjects,
  appSources,
  cacheContext,
  env = process.env,
}) {
  repositoryRoot = fs.realpathSync.native(repositoryRoot);
  packageRoot = fs.realpathSync.native(packageRoot);
  if (!/^[a-z0-9-]+$/u.test(name)) throw new Error('非法缓存任务名');
  const outputRoot =
    outputDirectory === undefined ? packageRoot : path.resolve(packageRoot, outputDirectory);
  const artifactRoot = path.join(repositoryRoot, 'artifacts');
  if (outputDirectory !== undefined && !outputRoot.startsWith(artifactRoot + path.sep)) {
    throw new Error('外置缓存输出必须位于 Pressay artifacts');
  }
  for (const output of outputs) {
    if (
      !output ||
      path.resolve(outputRoot, output) === outputRoot ||
      path.isAbsolute(output) ||
      output.split(/[\\/]/u).includes('..')
    )
      throw new Error('缓存输出必须是输出根内的相对路径');
    let ancestor = path.resolve(outputRoot, output);
    if (
      fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink() &&
      !fs.existsSync(ancestor)
    )
      throw new Error('缓存输出链接悬空');
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    const resolved = fs.realpathSync.native(ancestor);
    if (resolved !== repositoryRoot && !resolved.startsWith(repositoryRoot + path.sep))
      throw new Error('缓存输出越过仓库边界');
    // The external path may not have been created yet, but ancestors already exist and cannot be linked to other places.
    if (outputDirectory !== undefined && resolved !== ancestor)
      throw new Error('外置缓存输出路径不能经过符号链接');
  }
  const tooling = path.join(repositoryRoot, 'package.json');
  const state = path.join(packageRoot, 'node_modules/.cache/df-build', name);
  const release = await lockTask(repositoryRoot, packageRoot, name);
  let task;
  try {
    if (prepareOutput) await prepareOutput();
    if (prepare) await spawnLibraryCommand(prepare[0], prepare.slice(1), { cwd: packageRoot, env });
    const receipt = path.join(state, 'materialized.json');
    if (env.DF_BUILD_CACHE === 'off') {
      fs.rmSync(receipt, { force: true });
      for (const output of outputs) clearOutput(path.resolve(outputRoot, output));
      await spawnLibraryCommand(command[0], command.slice(1), { cwd: packageRoot, env });
      for (const output of outputs)
        if (!fs.existsSync(path.resolve(outputRoot, output)))
          throw new Error(`冷构建缺少产物：${output}`);
      return { cached: false };
    }
    const { files: inputFiles, typeState } = buildInputs(
      repositoryRoot,
      packageRoot,
      inputs,
      sourcePaths,
      typeProjects,
      appSources,
    );
    if (inputFiles.some((file) => path.isAbsolute(file) || file.split(/[\\/]/u).includes('..')))
      throw new Error('缓存输入必须是仓内相对路径');
    const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    const recipe = {
      name: manifest.name,
      command,
      prepare,
      outputs,
      outputDirectory,
      typeState,
      sourceModes: inputFiles.map((file) => [
        file,
        fs.statSync(path.join(repositoryRoot, file)).mode & 0o777,
      ]),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      toolchain,
      environment: Object.fromEntries(
        [...new Set(['NODE_OPTIONS', 'NODE_ENV', ...environment])]
          .sort()
          .map((key) => [key, env[key] ?? null]),
      ),
    };
    const digest = inputDigest(repositoryRoot, inputFiles, recipe);
    if (readMaterialized(receipt, digest, outputRoot, outputs))
      return { cached: true, materialized: true };
    fs.rmSync(receipt, { force: true });
    task = fs.mkdtempSync(path.join(state, 'task-'));
    for (const file of inputFiles) {
      const destination = path.join(task, 'inputs', file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, inputData(repositoryRoot, file));
    }
    fs.writeFileSync(
      path.join(task, 'package.json'),
      JSON.stringify({
        name: `df-cache-${name}`,
        private: true,
        packageManager: JSON.parse(fs.readFileSync(tooling, 'utf8')).packageManager,
        scripts: { build: 'node execute.mjs' },
      }),
    );
    fs.writeFileSync(path.join(task, 'recipe.json'), JSON.stringify(recipe));
    fs.copyFileSync(new URL('./execute.mjs', import.meta.url), path.join(task, 'execute.mjs'));
    fs.writeFileSync(
      path.join(task, 'context.json'),
      JSON.stringify({
        cwd: packageRoot,
        command,
        tooling,
        repositoryRoot,
        inputFiles,
        inputs,
        sourcePaths,
        typeProjects,
        appSources,
        cacheContext,
        contextModule: new URL('./context.mjs', import.meta.url).href,
        inputsModule: new URL('./inputs.mjs', import.meta.url).href,
        dataModule: new URL('./materialized.mjs', import.meta.url).href,
        spawnModule: new URL('../spawn-command.mjs', import.meta.url).href,
        outputs: outputs.map((output) => path.resolve(outputRoot, output)),
      }),
    );
    fs.writeFileSync(
      path.join(task, 'pnpm-workspace.yaml'),
      'packages: []\nverifyDepsBeforeRun: false\n',
    );
    fs.writeFileSync(
      path.join(task, 'turbo.json'),
      JSON.stringify({
        remoteCache: { enabled: false },
        cacheMaxAge: '14d',
        cacheMaxSize: '5GB',
        tasks: {
          build: {
            cache: true,
            inputs: [
              'inputs/**',
              'recipe.json',
              'execute.mjs',
              'package.json',
              'pnpm-workspace.yaml',
            ],
            outputs: ['artifacts/**'],
            passThroughEnv: ['*'],
          },
        },
      }),
    );
    await spawnLibraryCommand(
      process.execPath,
      [
        fileURLToPath(new URL('../turbo.mjs', import.meta.url)),
        'run',
        'build',
        '--single-package',
        '--output-logs=errors-only',
        '--summarize',
      ],
      {
        cwd: task,
        env: {
          ...Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('TURBO_'))),
          TURBO_CACHE_DIR: turboCacheDirectory(env, { cwd: packageRoot }),
          TURBO_TELEMETRY_DISABLED: '1',
        },
      },
    );
    await assertCacheContext(cacheContext, { repositoryRoot, packageRoot, toolchain, env });
    const { files: current, typeState: currentTypeState } = buildInputs(
      repositoryRoot,
      packageRoot,
      inputs,
      sourcePaths,
      typeProjects,
      appSources,
    );
    if (
      currentTypeState !== typeState ||
      JSON.stringify(current) !== JSON.stringify(inputFiles) ||
      inputDigest(repositoryRoot, current, recipe) !== digest
    ) {
      throw new Error('缓存恢复期间输入发生变化');
    }
    const artifacts = path.join(task, 'artifacts');
    if (
      JSON.stringify(snapshot(artifacts)) !==
      fs.readFileSync(path.join(artifacts, 'manifest.json'), 'utf8')
    )
      throw new Error('构建缓存产物摘要错误');
    outputs.forEach((output, i) => {
      const target = path.resolve(outputRoot, output);
      clearOutput(target);
      copyOutput(path.join(artifacts, String(i)), target);
    });
    writeMaterialized(receipt, digest, outputRoot, outputs);
    const summaries = fs.readdirSync(path.join(task, '.turbo/runs'));
    const summary = JSON.parse(fs.readFileSync(path.join(task, '.turbo/runs', summaries.at(-1))));
    return { cached: summary.tasks.every((task) => task.cache.status === 'HIT') };
  } finally {
    if (task) fs.rmSync(task, { recursive: true, force: true });
    await release();
  }
}
