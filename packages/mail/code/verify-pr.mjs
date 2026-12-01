import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const code = import.meta.dirname;
const temporary = path.resolve(code, '../artifacts/tmp');
fs.mkdirSync(temporary, { recursive: true });
const environment = { ...process.env, TMPDIR: temporary, TMP: temporary, TEMP: temporary };
if (process.argv.length !== 2) throw new Error('verify-pr 不接受范围参数');
const { DF_PR_BASE: base, DF_PR_HEAD: head } = process.env;
if ((base || head) && (!/^[a-f0-9]{40}$/.test(base ?? '') || !/^[a-f0-9]{40}$/.test(head ?? '')))
  throw new Error('PR 提交范围无效');
// The root distributor is responsible for recycling the entire process group; in a standalone runtime, the package entry holds its own process group.
const detached = process.platform !== 'win32' && process.env.DF_PR_MANAGED_GROUP !== '1';
let child,
  cancelled = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    if (cancelled) return;
    cancelled = true;
    process.exitCode = 1;
    if (child?.pid) {
      const stopping = child;
      const kill = (next) => {
        try {
          if (process.platform === 'win32') {
            execFileSync('taskkill', ['/pid', String(stopping.pid), '/T', '/F'], {
              stdio: 'ignore',
            });
          } else {
            process.kill(detached ? -stopping.pid : stopping.pid, next);
          }
        } catch (error) {
          if (error.code !== 'ESRCH')
            console.error(`[verify-pr] 无法终止验证进程：${error.message}`);
        }
      };
      kill(signal);
      if (detached) {
        setTimeout(() => {
          if (stopping.exitCode === null && stopping.signalCode === null) kill('SIGKILL');
        }, 5000).unref();
      }
    }
  });
async function run(command, args) {
  if (cancelled) throw new Error('PR 验证已取消');
  const result = await new Promise((resolve, reject) => {
    child = spawn(command, args, {
      cwd: code,
      detached,
      env: environment,
      stdio: 'inherit',
      shell: process.platform === 'win32' && command === 'pnpm.cmd',
    });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
  child = null;
  if (cancelled || result.status !== 0 || result.signal)
    throw new Error(`组件验证失败：${command}（${result.status ?? result.signal}）`);
}
try {
  await run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install', '--frozen-lockfile']);
  await run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', 'verify']);
} catch (error) {
  console.error(`[verify-pr] ${error.message}`);
  process.exitCode = 1;
}
