import { isPrivatePath } from '../../../distribution/private-path.mjs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import {
  interactiveArtifactNames,
  interactiveCleanupScript,
  interactiveLauncherScript,
  interactiveRegisterScript,
  interactiveStatusScript,
  interactiveTerminateScript,
  INTERACTIVE_STARTED_MARKER,
  interactiveTaskName,
  parseInteractiveStatus,
} from './interactive.mjs';
import {
  assertShellNeutralTokens,
  encodePowerShell,
  POWERSHELL_BASE_ARGS,
  powerShellFileSource,
  powerShellQuote,
  scpPath,
  windowsJoin,
  withUtf8Console,
} from './powershell.mjs';
import { describeResult, runCommand, sleep as realSleep } from './run.mjs';

/**
 * OpenSSH Driver: The remote Windows machine is executed via `ssh`, and transferred via `scp` to the temporary storage area for this round.
 *
 * The remote default shell can be either cmd or PowerShell, so the command line sent to the remote end consists of segments that are independent of the shell.
 * Executable file name, fixed switches, base64-encoded path or path without spaces. This is the only allowed `ssh`/`scp` call in the repository.
 * Location of Windows machines (the verification rules).
 */
export function sshTarget(declaration) {
  return `${declaration.user}@${declaration.host}`;
}

export function sshBaseArgs(declaration, { connectTimeoutSeconds = 10 } = {}) {
  return [
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${String(connectTimeoutSeconds)}`,
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile=${declaration.knownHostsFile}`,
    '-o',
    'IdentitiesOnly=yes',
    '-i',
    declaration.identityFile,
    '-o',
    'LogLevel=ERROR',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=4',
  ];
}

export function sshArgs(declaration, remoteCommand, options) {
  return [
    ...sshBaseArgs(declaration, options),
    '-p',
    String(declaration.port),
    sshTarget(declaration),
    remoteCommand,
  ];
}

/**
 * scp uses the legacy protocol (-O): OpenSSH 9+ defaults to sftp, while the sftp subsystem in Windows is an optional configuration.
 * When the time is wrong, scp only reports "Connection closed"; scp.exe always uses the OpenSSH client that comes with the system, legacy protocol
 * Only rely on it. The remote path uses the colon notation for drive paths, and is recognized by both protocols and the two default shells.
 */
export function scpArgs(declaration, sources, destination, { recursive = false } = {}) {
  return [
    '-q',
    '-O',
    ...(recursive ? ['-r'] : []),
    ...sshBaseArgs(declaration),
    '-P',
    String(declaration.port),
    ...sources,
    destination,
  ];
}

/** Remote command line: Each segment must be escaped in cmd and PowerShell without backticks. */
export function sshRemoteCommand(executable, args) {
  return assertShellNeutralTokens([executable, ...args]).join(' ');
}

export function sshRemotePath(declaration, guestPath) {
  return `${sshTarget(declaration)}:${scpPath(guestPath)}`;
}

export const SCP_ATTEMPTS = 3;
export const SCP_BACKOFF_MS = 5_000;
// SSH commands and scp transfers share the same connection-level failure detection and bounded retry mechanism.
export const SSH_CONNECT_ATTEMPTS = SCP_ATTEMPTS;
export const SSH_CONNECT_BACKOFF_MS = SCP_BACKOFF_MS;

/**
 * Only connection class failures are considered transient: TCP connection establishment timeout/rejection/reset, handshake interruption, disconnection due to large file transfer.
 * Remote command connected, but exit code is not 0 (PowerShell script itself reported an error). This is not included in the list—that type of failure must be handled immediately.
 * Retries will execute the remote side side effects repeatedly. SSH connection failures are uniformly indicated by exit=255 or these phrases.
 */
export function isTransientScpFailure(result) {
  if (result.timedOut) return true;
  const detail = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
  return /lost connection|Connection closed|Connection reset|Broken pipe|Connection timed out|Operation timed out|kex_exchange_identification/iu.test(
    detail,
  );
}

/**
 * SSH connection momentary failure: exit code 255 (SSH's own connection error code) and connection error phrase detected.
 * Never retry if the exit code is not 255 (remote command completed but failed).
 */
export function isTransientSshConnectFailure(result) {
  if (result.status !== 255 && !result.timedOut) return false;
  return isTransientScpFailure(result);
}

export function createSshDriver(
  declaration,
  {
    run = spawnSync,
    exec = runCommand,
    temporaryRoot = tmpdir(),
    which = process.platform === 'win32' ? 'where.exe' : '/usr/bin/which',
    sleep = realSleep,
  } = {},
) {
  const label = `SSH ${sshTarget(declaration)}`;

  async function runPowerShell({ executable, args, echo = false, timeoutMs = 120_000 }) {
    // Each command results in a new SSH connection; connection failures are handled in a bounded manner (disconnection, sleep wake-up, Wi-Fi fluctuations).
    // Ensure that the unattended access does not become invalid due to a single glitch. If the remote command connection fails (exit ≠ 255), immediately return without retrying.
    let result = null;
    for (let attempt = 1; attempt <= SSH_CONNECT_ATTEMPTS; attempt += 1) {
      result = await exec('ssh', sshArgs(declaration, sshRemoteCommand(executable, args)), {
        echo,
        timeoutMs,
      });
      if (attempt === SSH_CONNECT_ATTEMPTS || !isTransientSshConnectFailure(result)) return result;
      process.stderr.write(
        `[windows-host] ssh 第 ${String(attempt)} 次连接瞬时失败（${describeResult(result).split('\n')[0]}），` +
          `${String((SSH_CONNECT_BACKOFF_MS * attempt) / 1000)} 秒后重试\n`,
      );
      await sleep(SSH_CONNECT_BACKOFF_MS * attempt);
    }
    return result;
  }

  async function runInline(script, { timeoutMs = 60_000, echo = false } = {}) {
    return runPowerShell({
      executable: 'powershell.exe',
      args: [...POWERSHELL_BASE_ARGS, '-EncodedCommand', encodePowerShell(withUtf8Console(script))],
      timeoutMs,
      echo,
    });
  }

  async function runInlineChecked(script, label_, options) {
    const result = await runInline(script, options);
    if (result.status !== 0 || result.timedOut) {
      throw new Error(`${label_} 失败（${describeResult(result)}）`);
    }
    return result;
  }

  async function waitReady(timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await runInline("Write-Output 'DF_WINDOWS_HOST_READY'", { timeoutMs: 30_000 });
      if (last.status === 0 && last.stdout.includes('DF_WINDOWS_HOST_READY')) return;
      await sleep(2_000);
    }
    throw new Error(
      `远程 Windows 机器没有在 ${String(Math.round(timeoutMs / 1000))} 秒内响应 SSH：${sshTarget(declaration)}` +
        `${last ? `\n${(last.stderr || last.stdout || '').trim()}` : ''}`.trimEnd(),
    );
  }

  /**
   * The large file transfer may encounter a sudden disconnection, reset, or broken pipe. The unattended access system should not be completely invalidated as a result.
   * Only bounded retries are allowed for connection class failures. Deterministic failures such as invalid permissions or paths will result in immediate failure.
   */
  async function scp(sources, destination, { recursive = false, timeoutMs = 600_000 } = {}) {
    let result = null;
    for (let attempt = 1; attempt <= SCP_ATTEMPTS; attempt += 1) {
      result = await exec('scp', scpArgs(declaration, sources, destination, { recursive }), {
        timeoutMs,
      });
      if (result.status === 0 && !result.timedOut) return;
      if (attempt === SCP_ATTEMPTS || !isTransientScpFailure(result)) break;
      process.stderr.write(
        `[windows-host] scp 第 ${String(attempt)} 次瞬时失败（${describeResult(result).split('\n')[0]}），` +
          `${String((SCP_BACKOFF_MS * attempt) / 1000)} 秒后重试\n`,
      );
      await sleep(SCP_BACKOFF_MS * attempt);
    }
    throw new Error(
      `scp 失败（${describeResult(result)}）：${[...sources, destination].join(' ')}`,
    );
  }

  async function ensureRemoteDirectory(guestDirectory) {
    await runInlineChecked(
      `New-Item -ItemType Directory -Force -Path ${powerShellQuote(guestDirectory)} | Out-Null`,
      `创建远程目录 ${guestDirectory}`,
    );
  }

  function createStaging(prefix) {
    const hostRoot = mkdtempSync(path.join(temporaryRoot, `${prefix}-`));
    const guestRoot = windowsJoin(declaration.stagingRoot, path.basename(hostRoot));
    const guestPath = (relative) => windowsJoin(guestRoot, relative);
    const hostPath = (relative) =>
      path.join(
        hostRoot,
        ...String(relative)
          .split(/[\\/]+/u)
          .filter(Boolean),
      );
    let remoteRootReady = false;
    async function ensureRoot() {
      if (remoteRootReady) return;
      await ensureRemoteDirectory(guestRoot);
      remoteRootReady = true;
    }
    return Object.freeze({
      hostRoot,
      guestRoot,
      guestPath,
      hostPath,
      /** When the executor writes to the temporary storage and the host pulls back, first create the remote root directory. */
      async prepare() {
        await ensureRoot();
      },
      /** Push all top-level entries in the host cache; recursive directory traversal. */
      async push() {
        await ensureRoot();
        const entries = readdirSync(hostRoot).map((name) => path.join(hostRoot, name));
        if (entries.length === 0) return;
        await scp(entries, sshRemotePath(declaration, guestRoot), { recursive: true });
      },
      async pushFile(relative) {
        await ensureRoot();
        const segments = String(relative)
          .split(/[\\/]+/u)
          .filter(Boolean);
        if (segments.length > 1) {
          await ensureRemoteDirectory(windowsJoin(guestRoot, ...segments.slice(0, -1)));
        }
        await scp([hostPath(relative)], sshRemotePath(declaration, guestPath(relative)));
      },
      async pull(relative, destination) {
        mkdirSync(path.dirname(destination), { recursive: true });
        await scp([sshRemotePath(declaration, guestPath(relative))], destination, {
          recursive: true,
        });
      },
      async remove() {
        try {
          if (remoteRootReady) {
            await runInline(
              `Remove-Item -LiteralPath ${powerShellQuote(guestRoot)} -Recurse -Force -ErrorAction SilentlyContinue`,
              { timeoutMs: 60_000 },
            );
          }
        } finally {
          rmSync(hostRoot, { recursive: true, force: true });
        }
      },
    });
  }

  /**
   * Interactive session execution: The script is already saved in the scratch temporary directory. Only a launcher needs to be added and registered as a one-time scheduled task.
   * Poll the task status and send the newly added byte stream of the output file back to the host, and finally cancel the task.
   */
  async function runInteractive({
    executable,
    scriptGuestPath,
    scratch,
    workingDirectory,
    timeoutMs = 600_000,
    echo = false,
    pollIntervalMs = 3_000,
  }) {
    const id = randomUUID().replaceAll('-', '');
    const taskName = interactiveTaskName(id);
    const names = interactiveArtifactNames(id);
    const guest = Object.fromEntries(
      Object.entries(names).map(([key, name]) => [key, scratch.guestPath(name)]),
    );
    writeFileSync(
      scratch.hostPath(names.launcher),
      powerShellFileSource(
        interactiveLauncherScript({
          executable,
          scriptPath: scriptGuestPath,
          workingDirectory: workingDirectory ?? scratch.guestRoot,
          outputPath: guest.output,
          errorPath: guest.error,
          pidPath: guest.pid,
          exitCodePath: guest.exitCode,
        }),
      ),
      'utf8',
    );
    await scratch.pushFile(names.launcher);
    const started = await runInlineChecked(
      interactiveRegisterScript({ taskName, launcherPath: guest.launcher }),
      `登记交互会话任务 ${taskName}`,
    );
    if (!started.stdout.includes(INTERACTIVE_STARTED_MARKER)) {
      throw new Error(`交互会话任务没有启动标记：${started.stdout.trim()}`);
    }

    const startedAt = Date.now();
    const decoder = new StringDecoder('utf8');
    let stdout = '';
    let offset = 0;
    let timedOut = false;
    let exitCode = null;
    let sawPid = false;
    try {
      for (;;) {
        const polled = await runInline(
          interactiveStatusScript({
            taskName,
            pidPath: guest.pid,
            exitCodePath: guest.exitCode,
            outputPath: guest.output,
            outputOffset: offset,
          }),
          { timeoutMs: 60_000 },
        );
        if (polled.status !== 0 || polled.timedOut) {
          throw new Error(`交互会话轮询失败（${describeResult(polled)}）`);
        }
        const status = parseInteractiveStatus(polled.stdout);
        if (status.chunk.length > 0) {
          const text = decoder.write(status.chunk);
          stdout += text;
          if (echo) process.stdout.write(text);
          offset = status.outputLength;
        }
        if (status.pid !== null) sawPid = true;
        if (status.exitCode !== null) {
          exitCode = status.exitCode;
          break;
        }
        if (status.exitRecorded && status.state !== 'Running') {
          throw new Error('交互会话启动器写了空退出码：workload 进程的 ExitCode 没有被回收');
        }
        const elapsed = Date.now() - startedAt;
        if (elapsed > timeoutMs) {
          timedOut = true;
          break;
        }
        if (!sawPid && status.state !== 'Running' && elapsed > 30_000) {
          const code = status.lastResult === null ? '?' : `0x${status.lastResult.toString(16)}`;
          throw new Error(
            `交互会话任务没有在 30 秒内进入用户会话（state=${status.state}，LastTaskResult=${code}）；` +
              '确认执行机上该用户已登录且未锁屏',
          );
        }
        await sleep(pollIntervalMs);
      }
      if (timedOut) {
        const terminated = await runInline(
          interactiveTerminateScript({ taskName, pidPath: guest.pid }),
          {
            timeoutMs: 60_000,
          },
        );
        if (terminated.status !== 0) {
          process.stderr.write(
            `[windows-host] 交互会话超时收尸未确认：${describeResult(terminated)}\n`,
          );
        }
      }
      const tail = await runInline(
        interactiveStatusScript({
          taskName,
          pidPath: guest.pid,
          exitCodePath: guest.exitCode,
          outputPath: guest.output,
          outputOffset: offset,
        }),
        { timeoutMs: 60_000 },
      );
      if (tail.status === 0 && !tail.timedOut) {
        const status = parseInteractiveStatus(tail.stdout);
        if (status.chunk.length > 0) {
          const text = decoder.write(status.chunk) + decoder.end();
          stdout += text;
          if (echo) process.stdout.write(text);
        }
      }
    } finally {
      await runInline(interactiveCleanupScript({ taskName }), { timeoutMs: 60_000 });
    }
    const stderr = await readGuestText(scratch, names.error);
    if (echo && stderr) process.stderr.write(stderr);
    return { status: timedOut ? null : exitCode, signal: null, stdout, stderr, timedOut };
  }

  async function readGuestText(scratch, name) {
    const local = path.join(scratch.hostRoot, name);
    try {
      await scratch.pull(name, local);
    } catch {
      return '';
    }
    try {
      return existsSync(local) && statSync(local).isFile() ? readFileSync(local, 'utf8') : '';
    } catch {
      return '';
    }
  }

  return Object.freeze({
    kind: 'ssh',
    label,
    declaration,
    interactive: Object.freeze({ run: runInteractive }),

    /** Local Tools and Keys: No network connection. */
    probe() {
      for (const tool of ['ssh', 'scp']) {
        const found = run(which, [tool], { encoding: 'utf8' });
        if (found.error) throw found.error;
        if (found.status !== 0) throw new Error(`PATH 上没有 ${tool}，无法使用远程 Windows 机器`);
      }
      if (!existsSync(declaration.identityFile)) {
        throw new Error(`远程 Windows 机器的 SSH 密钥不存在：${declaration.identityFile}`);
      }
      if (
        process.platform === 'win32'
          ? !isPrivatePath(declaration.identityFile)
          : (statSync(declaration.identityFile).mode & 0o077) !== 0
      ) {
        throw new Error('远程 Windows 机器的 SSH 密钥权限过宽或文件不安全，须由当前用户独占');
      }
      return { identityFile: declaration.identityFile, target: sshTarget(declaration) };
    },

    async enter({ readyTimeoutMs = 120_000 } = {}) {
      await waitReady(readyTimeoutMs);
      return { state: 'remote', enter: null, restore: null };
    },

    async restore() {},

    waitReady,
    runPowerShell,
    createStaging,
  });
}
