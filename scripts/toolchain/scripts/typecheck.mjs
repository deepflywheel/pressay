import { assertOwnedInput } from './input-boundary.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cachedBuild } from './build-cache/index.mjs';
import { prepareTypecheckDependencies } from './typecheck-dependencies.mjs';
import { spawnLibraryCommand } from './spawn-command.mjs';

export async function runTypecheck({
  repositoryRoot = path.resolve(import.meta.dirname, '../../..'),
  packageRoot = process.cwd(),
  prepared = false,
  env = process.env,
} = {}) {
  repositoryRoot = fs.realpathSync.native(repositoryRoot);
  packageRoot = fs.realpathSync.native(packageRoot);
  assertOwnedInput(repositoryRoot, packageRoot);
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  const definition = manifest.dfTypecheck;
  if (!definition || !Array.isArray(definition.projects) || !manifest.scripts?.['typecheck:source'])
    throw new Error(`${manifest.name} 缺少类型检查声明`);
  if (!prepared)
    await prepareTypecheckDependencies({
      repositoryRoot,
      packageRoot,
      names: definition.dependencies,
      env,
    });
  if (!prepared && manifest.scripts['typecheck:deps'])
    await spawnLibraryCommand('pnpm', ['run', 'typecheck:deps'], { cwd: packageRoot, env });
  if (manifest.scripts['typecheck:prepare'])
    await spawnLibraryCommand('pnpm', ['run', 'typecheck:prepare'], { cwd: packageRoot, env });
  const toolchain = {};
  if (definition.projects.length) {
    const require = createRequire(path.join(packageRoot, 'package.json'));
    toolchain.typescript = JSON.parse(
      fs.readFileSync(require.resolve('typescript/package.json'), 'utf8'),
    ).version;
  }
  return cachedBuild({
    repositoryRoot,
    packageRoot,
    name: 'typecheck',
    command: ['pnpm', 'run', 'typecheck:source'],
    outputs: [],
    inputs: [
      path.relative(packageRoot, fs.realpathSync.native(import.meta.filename)),
      ...(definition.inputs ?? []),
    ],
    typeProjects: definition.projects,
    environment: definition.environment ?? [],
    toolchain,
    env,
  });
}
if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(import.meta.filename)
) {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  if (args.some((arg) => arg !== '--prepared')) throw new Error('类型检查仅接受 --prepared');
  try {
    const result = await runTypecheck({ prepared: args.includes('--prepared') });
    console.log(
      `[typecheck] ${result.materialized ? 'materialized' : result.cached ? 'restored' : 'checked'}`,
    );
  } catch (error) {
    process.stderr.write(`[typecheck] ${error.message}\n`);
    process.exitCode = 1;
  }
}
