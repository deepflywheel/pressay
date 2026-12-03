import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// cmd.exe ignores whatever lies beyond its 8191-character limit in Path, and every nested
// pnpm/turbo layer prepends the same node_modules/.bin directories again, so a deep build chain
// pushes the directory that holds node out of reach ("'node' is not recognized"). Dropping
// repeated entries keeps the search order and leaves room for the layers still to come.
export function compactPath(env, platform = process.platform) {
  if (platform !== 'win32') return env;
  const keys = Object.keys(env).filter((key) => key.toUpperCase() === 'PATH');
  if (!keys.length) return env;
  const seen = new Set();
  const entries = [];
  for (const key of keys) {
    for (const entry of String(env[key]).split(';')) {
      const identity = entry.replace(/[\\/]+$/u, '').toLowerCase();
      if (!identity || seen.has(identity)) continue;
      seen.add(identity);
      entries.push(entry);
    }
  }
  const compacted = Object.fromEntries(Object.entries(env).filter(([key]) => !keys.includes(key)));
  compacted[keys[0]] = entries.join(';');
  return compacted;
}

export async function spawnLibraryCommand(command, args, options = {}) {
  return await new Promise((resolve, reject) => {
    // The Windows cmd shim requires retaining actual arguments such as ^; the loading of this module before installation cannot rely on the workspace package.
    const spawnProcess =
      process.platform === 'win32'
        ? createRequire(new URL('../../../package.json', import.meta.url))('cross-spawn')
        : spawn;
    const child = spawnProcess(command, args, {
      ...options,
      env: compactPath(options.env ?? process.env),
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
