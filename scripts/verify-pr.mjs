import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const code = path.resolve(import.meta.dirname, '..');
const environment = process.env;
if (process.argv.length !== 2) throw new Error('verify-pr 不接受范围参数');
if (environment.DF_PR_BASE === undefined && environment.DF_PR_HEAD === undefined) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: code, encoding: 'utf8', stdio: 'pipe' }).trim();
  environment.DF_PR_HEAD = git('rev-parse', 'HEAD');
  try {
    environment.DF_PR_BASE = git('merge-base', 'HEAD', 'refs/remotes/origin/main');
  } catch {
    environment.DF_PR_BASE = environment.DF_PR_HEAD;
  }
}
const { DF_PR_BASE: base, DF_PR_HEAD: head } = environment;
if (![base, head].every((ref) => /^[a-f0-9]{40}$/u.test(ref ?? '')))
  throw new Error('PR 提交范围无效');
// The warehouse distributor has an independent process group, with components executing within the group to avoid further separation.
const detached = process.platform !== 'win32' && process.env.DF_PR_MANAGED_GROUP !== '1';
let child,
  cancelled = false;
let cancellationCleanup = Promise.resolve();

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function stopGroup(pid, signal) {
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  if (!detached) {
    try {
      process.kill(pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    return;
  }
  if (!signalGroup(pid, signal)) return;
  // The first process in the process group may exit first. Continuously monitor the process group to give the remaining members in the group time to exit.
  const deadline = performance.now() + 2500;
  while (signalGroup(pid, 0)) {
    if (performance.now() >= deadline) {
      signalGroup(pid, 'SIGKILL');
      const killedDeadline = performance.now() + 1000;
      while (signalGroup(pid, 0)) {
        if (performance.now() >= killedDeadline)
          throw new Error(`进程组 ${pid} 在强制终止后仍存在`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    if (cancelled) return;
    cancelled = true;
    process.exitCode = 1;
    if (child?.pid)
      cancellationCleanup = stopGroup(child.pid, signal).catch((error) => {
        console.error(`[verify-pr] 无法清理验证进程组：${error.message}`);
      });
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
  await cancellationCleanup;
  child = null;
  if (cancelled || result.status !== 0 || result.signal)
    throw new Error(`组件验证失败：${command}（${result.status ?? result.signal}）`);
}
try {
  await run(process.execPath, [path.join(import.meta.dirname, 'verification/pr/run.mjs')]);
} catch (error) {
  console.error(`[verify-pr] ${error.message}`);
  process.exitCode = 1;
}
