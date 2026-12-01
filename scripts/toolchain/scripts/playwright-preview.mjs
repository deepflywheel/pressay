import { execFile, execFileSync, spawn } from 'node:child_process';

const windows = process.platform === 'win32';
const owner = Number(process.env.DF_PLAYWRIGHT_SERVER_OWNER);
const command = process.env.DF_PLAYWRIGHT_SERVER_COMMAND;
if (!command || !Number.isSafeInteger(owner) || owner < 2) {
  throw new Error('Playwright 预览缺少启动命令或持有者');
}

const psArgs = ['-p', String(process.pid), '-o', 'ppid=', '-o', 'pgid='];
const expected = `${owner} ${process.pid}`;
const identity = (output) => output.trim().replace(/\s+/gu, ' ');
if (!windows && identity(execFileSync('/bin/ps', psArgs, { encoding: 'utf8' })) !== expected) {
  throw new Error('Playwright 预览须由本轮测试直接启动并独占进程组');
}

const child = spawn(command, { shell: true, stdio: 'inherit', env: process.env });
function stop() {
  if (windows) {
    const result = spawn('taskkill', ['/pid', String(process.pid), '/T', '/F'], {
      stdio: 'ignore',
    });
    result.once('error', (error) => console.error(error.message));
    return;
  }
  process.kill(-process.pid, 'SIGKILL');
}

const watch = setInterval(() => {
  if (windows) {
    try {
      process.kill(owner, 0);
    } catch (error) {
      if (error.code === 'ESRCH') stop();
    }
    return;
  }
  // Node's PPID when the cache is initiated must be reread from the system process information.
  execFile('/bin/ps', psArgs, { encoding: 'utf8', timeout: 1500 }, (error, output) => {
    if (error || identity(output) !== expected) stop();
  });
}, 2000).unref();

child.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once('close', (code, signal) => {
  clearInterval(watch);
  process.exitCode = code ?? (signal ? 1 : (process.exitCode ?? 0));
});
