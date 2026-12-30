import fs from 'node:fs';
import { prepareTestMachines } from '../development/prepare-test-machines.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { turboCacheDirectory } from '../../scripts/toolchain/scripts/turbo.mjs';
import { codeRoot, localEnvironment } from './local-environment.mjs';
const [action, ...args] = process.argv.slice(2);
const skipTestMachinePrep = args.includes('--skip-test-machine-prep');
if (skipTestMachinePrep) args.splice(args.indexOf('--skip-test-machine-prep'), 1);
const environment = () =>
  localEnvironment(
    {
      ...process.env,
      TURBO_CACHE_DIR: turboCacheDirectory(process.env, {
        cwd: process.env.INIT_CWD || process.cwd(),
      }),
    },
    codeRoot,
  );
function spawnCommand(command, args, options) {
  if (process.platform !== 'win32') return spawn(command, args, options);
  try {
    return createRequire(path.join(codeRoot, 'package.json'))('cross-spawn')(
      command,
      args,
      options,
    );
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return spawn(command === 'pnpm' ? 'pnpm.cmd' : command, args, {
      ...options,
      shell: command === 'pnpm',
    });
  }
}
const manifest = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8'));
let command;
if (action === 'install')
  command = ['pnpm', 'install', '--frozen-lockfile', '--optimistic-repeat-install=false', ...args];
else if (action === 'exec') {
  if (args[0] === '--') args.shift();
  if (!args.length) throw Error('exec 缺少命令');
  command = args.map((value) =>
    /^(?:apps|packages|config|deploy|scripts|tests|contracts|env|artifacts)\//u.test(value)
      ? path.resolve(codeRoot, value)
      : value,
  );
  if (command[0] === 'node') command[0] = process.execPath;
} else if (['matrix:dev', 'matrix:build'].includes(action))
  command = [
    process.execPath,
    path.join(codeRoot, `scripts/toolchain/scripts/run-${action.slice(7)}-matrix.mjs`),
    'pressay',
    ...args,
  ];
else {
  // Keep the deployment action separate from pnpm's built-in deploy command.
  const script = action === 'deploy' ? 'deploy:run' : action;
  if (!Object.hasOwn(manifest.scripts, script)) throw new Error('未知 Pressay 命令');
  command = ['pnpm', 'run', script, ...args];
}
const child = spawnCommand(command[0], command.slice(1), {
  cwd: codeRoot,
  env: environment(),
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  if (
    code !== 0 ||
    action !== 'install' ||
    args.includes('--lockfile-only') ||
    skipTestMachinePrep
  ) {
    process.exitCode = code ?? (signal ? 1 : 0);
    return;
  }
  try {
    prepareTestMachines();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
});
