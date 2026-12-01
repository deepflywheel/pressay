import fs from 'node:fs';
import path from 'node:path';
import { runTypecheck } from './typecheck.mjs';
import { typecheckComponents, typecheckDependencyPlan } from './typecheck-dependencies.mjs';
import { runLibraryBuild } from './library-build.mjs';
import { spawnLibraryCommand } from './spawn-command.mjs';

export async function runWorkspaceTypechecks({
  repositoryRoot = path.resolve(import.meta.dirname, '../../..'),
  workspaceRoot = process.cwd(),
  env = process.env,
} = {}) {
  repositoryRoot = fs.realpathSync.native(repositoryRoot);
  workspaceRoot = fs.realpathSync.native(workspaceRoot);
  const relative = path.relative(repositoryRoot, workspaceRoot).split(path.sep).join('/');
  if (relative !== '' || !fs.existsSync(path.join(workspaceRoot, 'pnpm-workspace.yaml')))
    throw new Error('类型检查只接受 Pressay workspace');
  const rootManifest = JSON.parse(
    fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8'),
  );
  const components = [...typecheckComponents(workspaceRoot).values()].filter(
    (component) => component.manifest.scripts?.typecheck,
  );
  if (!components.length || components.some((component) => !component.manifest.dfTypecheck))
    throw new Error('类型检查组件登记缺失');
  const names = components.flatMap(
    (component) => component.manifest.dfTypecheck.dependencies ?? [],
  );
  const dependencies = typecheckDependencyPlan(typecheckComponents(workspaceRoot), names);
  if (rootManifest.scripts?.['typecheck:prepare'])
    await spawnLibraryCommand('pnpm', ['run', 'typecheck:prepare'], { cwd: workspaceRoot, env });
  // The compilation of declaration files and the reading of declaration files are performed in two stages. It is not possible to check one side, clear and rebuild dependencies while the other is ongoing.
  for (const component of components)
    if (component.manifest.scripts['typecheck:deps'])
      await spawnLibraryCommand('pnpm', ['run', 'typecheck:deps'], {
        cwd: component.packageRoot,
        env,
      });
  for (const dependency of dependencies)
    await runLibraryBuild({ repositoryRoot, packageRoot: dependency.packageRoot, env });
  let next = 0,
    failure;
  const worker = async () => {
    while (!failure && next < components.length) {
      const component = components[next++];
      try {
        const result = await runTypecheck({
          repositoryRoot,
          packageRoot: component.packageRoot,
          prepared: true,
          env,
        });
        console.log(
          `[typecheck-workspace] ${component.manifest.name} ${result.materialized ? 'materialized' : result.cached ? 'restored' : 'checked'}`,
        );
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all([worker(), worker()]);
  if (failure) throw failure;
}
if (
  process.argv[1] &&
  fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(import.meta.filename)
) {
  try {
    if (process.argv.length > 2) throw new Error('类型检查批处理不接受额外参数');
    await runWorkspaceTypechecks();
  } catch (error) {
    process.stderr.write(`[typecheck-workspace] ${error.message}\n`);
    process.exitCode = 1;
  }
}
