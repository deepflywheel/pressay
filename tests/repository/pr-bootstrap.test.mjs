import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

test('首次检出没有安装外部包时，PR 入口仍可生成先冻结安装再验证的计划', () => {
  const source = `
    import { isBuiltin, registerHooks } from 'node:module';
    registerHooks({
      resolve(name, context, next) {
        if (!isBuiltin(name) && !name.startsWith('file:') && !name.startsWith('.') && !name.startsWith('/')) {
          throw new Error('PR bootstrap requested a dependency before installation: ' + name);
        }
        const result = next(name, context);
        if (result.url.includes('/node_modules/')) throw new Error(result.url);
        return result;
      },
    });
    const { selectPullRequestScope } = await import('./scripts/verification/pr/scope.mjs');
    const { pressayPullRequestPlan } = await import('./scripts/verification/pr/run.mjs');
    const { workspacePackages } = await import('./scripts/toolchain/scripts/verification.mjs');
    const packages = workspacePackages();
    const scope = selectPullRequestScope(['pnpm-lock.yaml'], packages, packages);
    const [first] = pressayPullRequestPlan(scope, packages);
    console.log(JSON.stringify([first.gateId, first.rawCommand.args, first.resources]));
  `;
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: new URL('../../', import.meta.url),
    encoding: 'utf8',
  });
  const [step, args, resources] = JSON.parse(result);
  assert.equal(step, 'install');
  assert.deepEqual(args.slice(-2), ['install', '--skip-test-machine-prep']);
  assert.deepEqual(resources, ['worktree']);
});
