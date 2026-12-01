import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

export async function spawnLibraryCommand(command, args, options = {}) {
  return await new Promise((resolve, reject) => {
    // The Windows cmd shim requires retaining actual arguments such as ^; the loading of this module before installation cannot rely on the workspace package.
    const spawnProcess =
      process.platform === 'win32'
        ? createRequire(new URL('../../../package.json', import.meta.url))('cross-spawn')
        : spawn;
    const child = spawnProcess(command, args, {
      ...options,
      stdio: 'inherit',
      detached: process.platform !== 'win32',
    });
    let escalation;
    const listeners = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => {
      const stop = (signal) => {
        try {
          process.platform === 'win32' ? child.kill(signal) : process.kill(-child.pid, signal);
        } catch {}
      };
      const listener = () => {
        stop(signal === 'SIGHUP' ? 'SIGTERM' : signal);
        escalation ??= setTimeout(() => stop('SIGKILL'), 5000);
      };
      process.on(signal, listener);
      return [signal, listener];
    });
    const cleanup = () => {
      clearTimeout(escalation);
      for (const [signal, listener] of listeners) process.off(signal, listener);
    };
    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('close', (code, signal) => {
      cleanup();
      code === 0 ? resolve() : reject(new Error(`构建命令失败：exit=${code ?? signal}`));
    });
  });
}
