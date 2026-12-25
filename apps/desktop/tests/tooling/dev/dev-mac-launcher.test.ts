import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { prepareDevMacLauncher } from '../../../scripts/dev/prepare-dev-mac-launcher.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it('reuses the launcher for the matching source and CPU architecture only', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-dev-cache-'));
  directories.push(directory);
  const source = new URL('../../../scripts/dev/dev-mac-launcher.c', import.meta.url);
  const digest = createHash('sha256')
    .update(readFileSync(source))
    .update(process.arch)
    .digest('hex')
    .slice(0, 16);
  const expected = path.join(directory, 'dev-launcher-' + digest);
  writeFileSync(path.join(directory, 'dev-launcher-previous'), 'old');
  writeFileSync(expected, 'cached');
  expect(prepareDevMacLauncher(directory)).toBe(expected);
  expect(readFileSync(expected, 'utf8')).toBe('cached');
});

describe.runIf(process.platform === 'darwin')('macOS Dev 权限归属启动器', () => {
  it('新进程自己承担权限归属，且保持 supervisor 的 PID、环境、参数与 IPC', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-dev-launcher-'));
    directories.push(directory);
    const launcher = prepareDevMacLauncher(directory);
    const probe = path.join(directory, 'probe.c');
    writeFileSync(
      probe,
      `#include <unistd.h>
#include <stdio.h>
extern pid_t responsibility_get_pid_responsible_for_pid(pid_t);
int main(void) { printf("%d %d", getpid(), responsibility_get_pid_responsible_for_pid(getpid())); }
`,
    );
    execFileSync('/usr/bin/clang', [probe, '-o', path.join(directory, 'probe')]);
    const [pid, responsible] = execFileSync(launcher, [path.join(directory, 'probe')], {
      encoding: 'utf8',
    }).split(' ');

    expect(responsible).toBe(pid);

    const child = spawn(
      launcher,
      [
        process.execPath,
        '-e',
        'process.on("message", value => { process.send({value, pid:process.pid, env:process.env.DF_LAUNCH_TEST, args:process.argv.slice(1)}, () => process.exit(0)); });',
        '含 空格',
      ],
      {
        env: { ...process.env, DF_LAUNCH_TEST: 'preserved' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    const result = new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code !== 0) reject(new Error(`exit ${code}`));
      });
    });
    child.send('reload');

    await expect(result).resolves.toEqual({
      value: 'reload',
      pid: child.pid,
      env: 'preserved',
      args: ['含 空格'],
    });
    expect(() =>
      execFileSync(launcher, ['/no/such/pressay-executable'], { stdio: 'pipe' }),
    ).toThrow();
  });
});
