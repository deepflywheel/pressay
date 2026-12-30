import { spawnSync } from 'node:child_process';
import path from 'node:path';
const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const ACTIONS = new Set(['reset', 'start', 'status', 'stop']);

export function fail(message) {
  throw new Error(message);
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repositoryRoot,
    env: options.env ?? process.env,
    stdio: options.stdio ?? 'inherit',
    encoding: options.encoding,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    const error = new Error(`命令执行失败（exit ${result.status ?? 1}）：${command}`);
    error.exitCode = result.status ?? 1;
    throw error;
  }
  return result;
}

export function assertResetConfirmed(action, flags) {
  if (action === 'reset' && !flags.includes('--yes')) {
    fail('pnpm db:reset 会永久删除本地开发数据库。确认后运行 pnpm db:reset --yes');
  }
}

export function composeArgs(config) {
  return [
    'compose',
    ...(config.composeProject ? ['--project-name', config.composeProject] : []),
    '--file',
    path.join(config.productRoot, config.composeFile),
  ];
}

export function buildComposeActionArgs(config, action) {
  if (!ACTIONS.has(action)) fail(`未知数据库动作：${action}`);
  const base = composeArgs(config);
  if (action === 'start') {
    return [
      ...base,
      'up',
      '--detach',
      '--remove-orphans',
      ...(config.waitOnStart ? ['--wait'] : []),
      'postgres',
    ];
  }
  if (action === 'stop') return [...base, 'stop', 'postgres'];
  if (action === 'status') return [...base, 'ps', '--all', 'postgres'];
  return [...base, 'down', '--volumes', '--remove-orphans'];
}

export function startComposeProduct(config, environment) {
  run('docker', buildComposeActionArgs(config, 'start'), {
    cwd: config.productRoot,
    env: environment,
  });
}
