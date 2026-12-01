import { productPaths } from './product-integration.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STATE_FILE = 'state.json';

/**
 * Whether the dev matrix child process is detached. POSIX requires the process to be detached to have an independent process group, so that the entire group can be terminated. `kill(-pid)`
 * Windows' detached is DETACHED_PROCESS: the child process is disconnected from the console, and the turbo interface and logs are no longer displayed in the original terminal.
 * Ctrl+C also cannot reach them; the child processes are managed through the `taskkill /T` based on parent-child relationships, and there is no need for a process group.
 */
export const DETACHED_CHILDREN = process.platform !== 'win32';

function lockDirectoryFor(repositoryRoot, product) {
  return path.join(
    repositoryRoot,
    productPaths(product, repositoryRoot).artifacts,
    'dev-matrix.lock',
  );
}

function stateFileFor(lockDirectory) {
  return path.join(lockDirectory, STATE_FILE);
}

export function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function processStartedAt(pid) {
  if (!isProcessAlive(pid)) return null;
  try {
    if (process.platform === 'win32') {
      const script =
        `(Get-Process -Id ${String(pid)}).StartTime` + ".ToUniversalTime().ToString('O')";
      const value = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      return value || null;
    }
    const value = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return value || null;
  } catch {
    return null;
  }
}

function isRecordedProcessAlive(pid, expectedStartedAt) {
  if (!expectedStartedAt) return isProcessAlive(pid);
  return processStartedAt(pid) === expectedStartedAt;
}

function isRecordedOwnerAlive(state) {
  return isRecordedProcessAlive(state?.ownerPid, state?.ownerProcessStartedAt);
}

export function readDevMatrixState(repositoryRoot, product) {
  const lockDirectory = lockDirectoryFor(repositoryRoot, product);
  try {
    return JSON.parse(fs.readFileSync(stateFileFor(lockDirectory), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`无法读取 ${product} dev matrix 状态：${error.message}`, {
      cause: error,
    });
  }
}

export function signalProcessGroup(pid, signal = 'SIGTERM') {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') {
    // Without /F, taskkill only sends WM_CLOSE to the window, while console processes are completely ignored. The entire tree should be removed in one go while the parent-child chain remains intact.
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
    }
  }
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}

function removeLock(lockDirectory) {
  try {
    fs.unlinkSync(stateFileFor(lockDirectory));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  try {
    for (const entry of fs.readdirSync(lockDirectory)) {
      if (/^state\.\d+\.tmp$/u.test(entry)) {
        fs.unlinkSync(path.join(lockDirectory, entry));
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  try {
    fs.rmdirSync(lockDirectory);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function stopRecordedChildren(state, signal = 'SIGTERM') {
  for (const pid of state?.childPids ?? []) {
    const expectedStartedAt = state?.childProcessStartedAt?.[String(pid)];
    if (isRecordedProcessAlive(pid, expectedStartedAt)) {
      signalProcessGroup(pid, signal);
    }
  }
}

export class DevMatrixAlreadyRunningError extends Error {
  constructor(product, state) {
    super(
      `${product} 开发环境已在运行（PID ${String(state.ownerPid)}）。` +
        `请回到原终端按 Ctrl+C，或执行 ` +
        `node ./scripts/toolchain/scripts/run-dev-matrix.mjs ${product} --stop。`,
    );
    this.name = 'DevMatrixAlreadyRunningError';
    this.code = 'DEV_MATRIX_ALREADY_RUNNING';
    this.state = state;
  }
}

export function claimDevMatrixLock(repositoryRoot, product, ownerPid = process.pid) {
  const lockDirectory = lockDirectoryFor(repositoryRoot, product);
  fs.mkdirSync(path.dirname(lockDirectory), { recursive: true });

  try {
    fs.mkdirSync(lockDirectory);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const previous = readDevMatrixState(repositoryRoot, product);
    if (!previous) {
      throw new Error(
        `${product} 开发环境正在启动，或锁状态不完整。请稍后重试；` +
          `若原终端已丢失，请执行 dev matrix 的 --stop 命令。`,
      );
    }
    if (isRecordedOwnerAlive(previous)) {
      throw new DevMatrixAlreadyRunningError(product, previous);
    }
    stopRecordedChildren(previous);
    removeLock(lockDirectory);
    fs.mkdirSync(lockDirectory);
  }

  let state = {
    version: 2,
    product,
    ownerPid,
    ownerProcessStartedAt: processStartedAt(ownerPid),
    childPids: [],
    childProcessStartedAt: {},
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(stateFileFor(lockDirectory), `${JSON.stringify(state)}\n`, {
    flag: 'wx',
  });

  return {
    updateChildren(childPids) {
      state = {
        ...state,
        childPids: [...childPids],
        childProcessStartedAt: Object.fromEntries(
          childPids.map((pid) => [String(pid), processStartedAt(pid)]),
        ),
      };
      const temporary = path.join(lockDirectory, `state.${String(ownerPid)}.tmp`);
      fs.writeFileSync(temporary, `${JSON.stringify(state)}\n`);
      fs.renameSync(temporary, stateFileFor(lockDirectory));
    },
    release() {
      const current = readDevMatrixState(repositoryRoot, product);
      if (current?.ownerPid === ownerPid) removeLock(lockDirectory);
    },
  };
}

export async function stopDevMatrix(repositoryRoot, product, options = {}) {
  const { signal = 'SIGTERM', timeoutMs = 5_000, pollIntervalMs = 50 } = options;
  const lockDirectory = lockDirectoryFor(repositoryRoot, product);
  const state = readDevMatrixState(repositoryRoot, product);

  if (!state) {
    if (fs.existsSync(lockDirectory)) removeLock(lockDirectory);
    return { status: 'not-running' };
  }

  if (isRecordedOwnerAlive(state)) {
    // Windows does not have a SIGTERM signal to be delivered: process.kill terminates the owner directly, without having time to handle child processes.
    // And the descendants under cmd and pnpm will not be closed along with the owner's job. So, first close the child process tree according to the record.
    // Owner will release the lock after all child processes have exited.
    if (process.platform === 'win32') stopRecordedChildren(state, signal);
    else process.kill(state.ownerPid, signal);
  } else {
    stopRecordedChildren(state, signal);
    removeLock(lockDirectory);
    return { status: 'stale-stopped', ownerPid: state.ownerPid };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isRecordedOwnerAlive(state)) {
      const current = readDevMatrixState(repositoryRoot, product);
      if (current?.ownerPid === state.ownerPid) removeLock(lockDirectory);
      return { status: 'stopped', ownerPid: state.ownerPid };
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  stopRecordedChildren(state, signal);
  throw new Error(
    `${product} dev matrix（PID ${String(state.ownerPid)}）未在 ${String(timeoutMs)}ms 内停止；` +
      '已再次通知其子进程退出。',
  );
}
