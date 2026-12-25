import { windowsPnpm } from '../../../runtime/windows-pnpm.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';

import { homedir } from 'node:os';

const windowsLockScript = path.join(import.meta.dirname, 'windows-lock.ps1');
function windowsArgs(mode, data) {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    windowsLockScript,
    mode,
    Buffer.from(JSON.stringify(data)).toString('base64'),
  ];
}
const LOCKF = '/usr/bin/lockf';
// Both company scheduling and product independent execution use the same set of product-specific locks through the product's public capabilities.
const lockRoot =
  process.platform === 'win32'
    ? path.join(homedir(), '.config', 'deepflywheel', 'pressay-locks')
    : path.resolve(import.meta.dirname, '../../../../artifacts/commands/verify/locks');
mkdirSync(lockRoot, { recursive: true });

export function resourceLockPath(resource, gitRoot) {
  if (!/^[a-z0-9-]+$/u.test(resource)) {
    throw new Error(`验收 resource 无效：${String(resource)}`);
  }
  const token =
    resource === 'worktree'
      ? `worktree-${createHash('sha256')
          .update(
            process.platform === 'win32'
              ? path.resolve(gitRoot).toLowerCase()
              : path.resolve(gitRoot),
          )
          .digest('hex')
          .slice(0, 16)}`
      : `global-${resource}`;
  return path.join(lockRoot, `deepflywheel-pressay-${token}.lock`);
}

export function lockedCommand(command, args, resources, gitRoot) {
  const ordered = [...new Set(resources)].sort();
  let executable = command;
  let commandArgs = [...args];
  for (const resource of ordered.toReversed()) {
    commandArgs = ['-k', resourceLockPath(resource, gitRoot), executable, ...commandArgs];
    executable = LOCKF;
  }
  return Object.freeze({
    executable,
    args: Object.freeze(commandArgs),
    resources: Object.freeze(ordered),
  });
}

function windowsPlan(command, args, resources, cwd, timingFile) {
  const ordered = [...new Set(resources)].sort();
  const paths = ordered.map((item) => resourceLockPath(item, cwd));
  return {
    executable: 'pwsh.exe',
    args: windowsArgs('hold', { paths, command, args, timingFile }),
    resources: ordered,
  };
}

export function spawnWithResourceLocks(
  command,
  args,
  { cwd, resources = [], stdio = 'inherit', encoding, timeout, env, measureLock = false } = {},
) {
  if (resources.length > 0 && !['darwin', 'win32'].includes(process.platform)) {
    throw new Error('公司平台资源锁要求 macOS lockf 或 Windows PowerShell 7');
  }
  if (process.platform === 'win32' && ['pnpm', 'pnpm.cmd'].includes(command)) {
    [command, args] = windowsPnpm(args);
  }
  const timingDir =
    measureLock && resources.length && env?.TMPDIR
      ? mkdtempSync(path.join(env.TMPDIR, 'lock-'))
      : null;
  const timingFile = timingDir && path.join(timingDir, 'acquired');
  try {
    // Recorded time after being started by lockf, with the original workload still located in the same locked process tree.
    const plan =
      process.platform === 'win32' && resources.length
        ? windowsPlan(command, args, resources, cwd, timingFile)
        : timingFile
          ? lockedCommand(
              process.execPath,
              [
                '-e',
                `
        const [file, command, ...args] = process.argv.slice(1);
        require('node:fs').writeFileSync(file, String(Date.now()));
        const result = require('node:child_process').spawnSync(command, args, {stdio: 'inherit'});
        if (result.error) console.error(result.error.message);
        process.exitCode = result.status ?? 1;
      `,
                '--',
                timingFile,
                command,
                ...args,
              ],
              resources,
              cwd,
            )
          : lockedCommand(command, args, resources, cwd);
    if (plan.resources.length > 0) {
      process.stdout.write(`[resource-lock] 等待资源：${plan.resources.join(', ')}\n`);
    }
    const started = Date.now();
    const result = spawnSync(plan.executable, plan.args, {
      cwd,
      windowsHide: true,
      stdio,
      ...(encoding ? { encoding } : {}),
      ...(timeout ? { timeout } : {}),
      ...(env ? { env } : {}),
    });
    if (timingFile) {
      try {
        result.lockWaitMs = Math.max(0, Number(readFileSync(timingFile, 'utf8')) - started);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return result;
  } finally {
    if (timingDir) rmSync(timingDir, { recursive: true, force: true });
  }
}

/** Only a live parent runner holding the actual resource locks can authorize the workload. */
export function assertResourceLockContext(
  resources,
  gitRoot,
  { parentPid = process.ppid, run = spawnSync } = {},
) {
  return assertParentLockContext(
    resources.map((resource) => resourceLockPath(resource, gitRoot)),
    { parentPid, run },
  );
}

/** Fixed locks (such as iOS full machine lock) and resource locks share the same parent process ownership verification, without changing the lock identity. */
export function assertParentLockContext(
  lockPaths,
  { parentPid = process.ppid, run = spawnSync } = {},
) {
  if (process.platform === 'win32' && run === spawnSync) {
    const result = run('pwsh.exe', windowsArgs('verify', { paths: lockPaths, parentPid }), {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    if (result.error || result.status !== 0)
      throw new Error(
        '平台 workload 缺少资源锁或父进程无法核验：' + (result.error?.message ?? result.stderr),
      );
    return;
  }
  const result = run('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error('无法核验平台 runner 与资源归属');
  const processes = new Map(
    result.stdout.split('\n').flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match ? [[Number(match[1]), { parent: Number(match[2]), command: match[3] }]] : [];
    }),
  );
  const ancestors = [],
    seen = new Set();
  while (parentPid > 1 && !seen.has(parentPid)) {
    seen.add(parentPid);
    const ancestor = processes.get(parentPid);
    if (!ancestor) throw new Error('平台父 runner 已退出或无法核验');
    ancestors.push(ancestor.command);
    parentPid = ancestor.parent;
  }
  for (const lock of lockPaths) {
    if (!ancestors.some((command) => command.startsWith(`${LOCKF} -k ${lock} `))) {
      throw new Error(`平台 workload 缺少资源锁 ${lock}；请通过产品 verify --gate 执行`);
    }
  }
}
