import { spawn } from 'node:child_process';

/**
 * Bound execution of a host command: Captures both the output and (optional) echo output. If a timeout occurs, SIGKILL is sent to the process group.
 *
 * The detached + process group kill is used to terminate the child processes that were brought back to life by the driver command.
 * When killing a direct child process, the host command becomes an orphan process and continues to hold the pipe.
 */
export function runCommand(command, args, { echo = false, timeoutMs = 0, cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (echo) process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (echo) process.stderr.write(chunk);
    });
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              if (process.platform === 'win32') child.kill('SIGKILL');
              else process.kill(-child.pid, 'SIGKILL');
            } catch {
              child.kill('SIGKILL');
            }
          }, timeoutMs)
        : null;
    child.once('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, timedOut });
    });
  });
}

export function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function describeResult(result) {
  const detail = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim();
  const status = result.timedOut
    ? 'timeout'
    : `exit=${String(result.status ?? `signal ${result.signal ?? '?'}`)}`;
  return detail ? `${status}\n${detail}` : status;
}
