import { spawnSync } from 'node:child_process';
import { getRegistration } from '../../../scripts/toolchain/scripts/deployment/registrations.mjs';
import { gitRoot } from './state.mjs';

export const registration = getRegistration('pressay');
export const quote = (value) => `'${String(value).replaceAll("'", "'\"'\"'")}'`;
export function run(
  command,
  args,
  { capture = false, input, env, cwd = gitRoot, timeout = 3_600_000 } = {},
) {
  const result = spawnSync(command, args, {
    cwd,
    input,
    env: { ...process.env, ...env },
    timeout,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'inherit', 'inherit'],
  });
  if (result.error || result.status !== 0)
    throw new Error(`${command} 执行失败（${result.status ?? result.error?.code}）`);
  return result.stdout?.trim() ?? '';
}
