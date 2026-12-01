import fs from 'node:fs';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
const code = import.meta.dirname;
const temporary = path.resolve(code, '../artifacts/tmp');
fs.mkdirSync(temporary, {recursive: true});
const environment = {...process.env, TMPDIR: temporary, TMP: temporary, TEMP: temporary};
if (process.argv.length !== 2) throw new Error('verify-pr 不接受范围参数');
const {DF_PR_BASE: base, DF_PR_HEAD: head} = process.env;
if ((base || head) && (!/^[a-f0-9]{40}$/.test(base ?? '') || !/^[a-f0-9]{40}$/.test(head ?? ''))) throw new Error('PR 提交范围无效');
let child, cancelled = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  cancelled = true; process.exitCode = 1;
  if (child) {
    const stopping = child;
    const kill = next => {try {if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(stopping.pid), '/T', '/F'], {stdio: 'ignore'}); else process.kill(-stopping.pid, next);} catch {}};
    kill(signal);
    setTimeout(() => {if (stopping.exitCode === null && stopping.signalCode === null) kill('SIGKILL');}, 5000).unref();
  }
});
async function run(command, args) {
  if (cancelled) throw new Error('PR 验证已取消');
  const result = await new Promise((resolve, reject) => {
    child = spawn(command, args, {cwd: code, detached: process.platform !== 'win32', env: environment, stdio: 'inherit', shell: process.platform === 'win32' && command === 'pnpm.cmd'});
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({status, signal}));
  });
  child = null;
  if (cancelled || result.status !== 0 || result.signal) throw new Error(`组件验证失败：${command}（${result.status ?? result.signal}）`);
}
try {
  await run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install', '--frozen-lockfile']);
  await run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', 'verify']);
} catch (error) { console.error(`[verify-pr] ${error.message}`); process.exitCode = 1; }
