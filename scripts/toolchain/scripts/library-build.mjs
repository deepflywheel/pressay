import { assertOwnedInput } from './input-boundary.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { cachedBuild } from './build-cache/index.mjs';
import { spawnLibraryCommand } from './spawn-command.mjs';
import { libraryOutput, prepareLibraryOutput } from './library-output.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const require = createRequire(new URL('../../../package.json', import.meta.url));

export async function runLibraryBuild(options = {}) {
  const repositoryRoot = fs.realpathSync.native(options.repositoryRoot ?? root);
  const packageRoot = fs.realpathSync.native(options.packageRoot ?? process.cwd());
  assertOwnedInput(repositoryRoot, packageRoot);
  if (!packageRoot.startsWith(repositoryRoot + path.sep))
    throw new Error('共享库必须位于当前仓库内');
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  if (!manifest.dfLibraryBuild?.cacheContext)
    return runLibraryBuildUnlocked({ ...options, repositoryRoot, packageRoot });
  // The SDK context may require a first-time download; it is mutually exclusive with the actual compilation shared entry, and the SDK cannot be initialized concurrently before the task lock.
  const state = path.join(packageRoot, 'node_modules/.cache/df-build/library-entry');
  fs.mkdirSync(state, { recursive: true });
  const release = await require('proper-lockfile').lock(state, {
    stale: 120000,
    update: 10000,
    retries: { retries: 120, factor: 1.1, minTimeout: 100, maxTimeout: 1000 },
  });
  try {
    return await runLibraryBuildUnlocked({ ...options, repositoryRoot, packageRoot });
  } finally {
    await release();
  }
}

async function runLibraryBuildUnlocked({
  repositoryRoot = root,
  packageRoot = process.cwd(),
  env = process.env,
} = {}) {
  repositoryRoot = fs.realpathSync.native(repositoryRoot);
  packageRoot = fs.realpathSync.native(packageRoot);
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  const definition = manifest.dfLibraryBuild;
  if (
    !Array.isArray(definition?.outputs) ||
    !Array.isArray(definition.environment) ||
    !manifest.scripts?.['build:source']
  ) {
    throw new Error(`${manifest.name} 缺少共享库构建声明或 build:source`);
  }
  const output = libraryOutput(repositoryRoot, packageRoot, definition);
  let context = {},
    contextFile;
  if (definition.cache === true && definition.cacheContext && env.DF_BUILD_CACHE !== 'off') {
    contextFile = fs.realpathSync.native(path.resolve(packageRoot, definition.cacheContext));
    if (!contextFile.startsWith(repositoryRoot + path.sep))
      throw new Error('共享库缓存上下文越过仓库边界');
    const { buildCacheContext } = await import(pathToFileURL(contextFile));
    context = await buildCacheContext({ repositoryRoot, packageRoot, env });
    if (!context || typeof context !== 'object') throw new Error('共享库缓存上下文无效');
  }
  const execute = async () => {
    if (definition.cache !== true) {
      if (manifest.scripts['build:prepare'])
        await spawnLibraryCommand('pnpm', ['run', 'build:prepare'], { cwd: packageRoot, env });
      await spawnLibraryCommand('pnpm', ['run', 'build:source'], { cwd: packageRoot, env });
      return { cached: false };
    }

    return cachedBuild({
      repositoryRoot,
      packageRoot,
      name: 'library',
      command: ['pnpm', 'run', 'build:source'],
      prepare: manifest.scripts['build:prepare'] ? ['pnpm', 'run', 'build:prepare'] : undefined,
      inputs: [
        path.relative(packageRoot, fs.realpathSync.native(import.meta.filename)),
        ...(definition.inputs ?? []),
        ...(contextFile ? [path.relative(packageRoot, contextFile)] : []),
        ...(context.inputs ?? []),
      ],
      outputs: definition.outputs,
      outputDirectory: definition.outputDirectory,
      prepareOutput: output && (() => prepareLibraryOutput(output, packageRoot)),
      environment: definition.environment,
      toolchain: context.toolchain ?? {},
      cacheContext: contextFile ? { file: contextFile, inputs: context.inputs ?? [] } : undefined,
      env: context.enabled === false ? { ...env, DF_BUILD_CACHE: 'off' } : env,
    });
  };
  return await execute();
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    await runLibraryBuild();
  } catch (error) {
    process.stderr.write(`[library-build] ${error.message}\n`);
    process.exitCode = 1;
  }
}
