import { spawn } from 'node:child_process';
import { timeBuildPhaseAsync } from '../build-timing.mjs';

/** Both versions only share a read-only input; if a failure or cancellation occurs, the remaining packaging process groups must be stopped and wait for the finalization. */
export async function runMacUpdateBuilds(commands, { concurrency = 2 } = {}) {
  if (![1, 2].includes(concurrency) || commands.length !== 2)
    throw new Error('升级准备只接受两个候选及 1/2 路并行');
  const children = new Set();
  let failure = null;
  let killTimer;
  const kill = (signal) => {
    for (const child of children) {
      if (!child.pid) continue;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH') failure ??= error;
      }
    }
  };
  const cancel = (error) => {
    failure ??= error;
    kill('SIGTERM');
    killTimer ??= setTimeout(() => kill('SIGKILL'), 5000);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = signals.map((signal) => () => cancel(new Error(`升级准备已取消：${signal}`)));
  signals.forEach((signal, index) => process.on(signal, handlers[index]));
  async function run({ phase, command, args, options }) {
    if (failure) throw failure;
    try {
      await timeBuildPhaseAsync(
        phase,
        () =>
          new Promise((resolve, reject) => {
            const child = spawn(command, args, { ...options, stdio: 'inherit', detached: true });
            children.add(child);
            child.once('error', reject);
            child.once('close', (code, signal) => {
              if (code === 0) resolve();
              else reject(new Error(`${phase} 打包失败：exit=${code} signal=${signal}`));
            });
          }),
      );
    } catch (error) {
      cancel(error);
      throw error;
    }
  }
  try {
    if (concurrency === 1) for (const command of commands) await run(command);
    else {
      const results = await Promise.allSettled(commands.map(run));
      for (const result of results) if (result.status === 'rejected') failure ??= result.reason;
    }
    if (failure) throw failure;
  } finally {
    // The parent process may have exited in response to TERM, but there are still tool-level child processes that do not respond to TERM.
    if (failure) kill('SIGKILL');
    clearTimeout(killTimer);
    signals.forEach((signal, index) => process.removeListener(signal, handlers[index]));
  }
}
