import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

export function turboCacheDirectory(
  env = process.env,
  { cwd = process.cwd(), home = os.homedir() } = {},
) {
  return path.resolve(cwd, env.TURBO_CACHE_DIR || path.join(home, '.cache/deepflywheel/turbo'));
}

export function runTurbo(args, { cwd = process.cwd(), env = process.env } = {}) {
  const require = createRequire(new URL('../../../package.json', import.meta.url));
  return spawnSync(process.execPath, [require.resolve('turbo/bin/turbo'), ...args], {
    cwd,
    stdio: 'inherit',
    env: { ...env, TURBO_CACHE_DIR: turboCacheDirectory(env, { cwd }) },
  });
}

if (import.meta.main) {
  const result = runTurbo(process.argv.slice(2));
  if (result.error) throw result.error;
  if (result.signal) process.kill(process.pid, result.signal);
  else process.exitCode = result.status ?? 1;
}
