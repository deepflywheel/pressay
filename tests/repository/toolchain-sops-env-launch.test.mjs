import assert from 'node:assert/strict';
import { test } from 'node:test';

import { launchPlan, shellCommand } from '../../scripts/toolchain/scripts/sops-env-launch.mjs';

const aws = '/home/dev/.config/deepflywheel/aws-access/kang.he.env';
const server = '/repo/env/server/dev.private.env';
const command = ['pnpm', 'run', 'dev'];

test('POSIX 逐层嵌套 sops exec-env，个人 AWS 密文在最外层，参数与此前逐字一致', () => {
  assert.deepEqual(launchPlan({ privateFiles: [aws, server], command, platform: 'darwin' }), {
    decrypt: [],
    program: 'sops',
    args: [
      'exec-env',
      aws,
      `'sops' 'exec-env' '${server}' ''"'"'pnpm'"'"' '"'"'run'"'"' '"'"'dev'"'"''`,
    ],
    shell: false,
  });
  assert.deepEqual(launchPlan({ privateFiles: [server], command, platform: 'linux' }), {
    decrypt: [],
    program: 'sops',
    args: ['exec-env', server, `'pnpm' 'run' 'dev'`],
    shell: false,
  });
});

test('POSIX 没有 Private ENV 时直接起命令，不经 shell', () => {
  assert.deepEqual(launchPlan({ privateFiles: [], command, platform: 'darwin' }), {
    decrypt: [],
    program: 'pnpm',
    args: ['run', 'dev'],
    shell: false,
  });
});

test('Windows 不把命令交给 sops：逐份解密到内存，再经 cmd 起一次命令，不出现嵌套的 exec-env', () => {
  const plan = launchPlan({ privateFiles: [aws, server], command, platform: 'win32' });
  assert.deepEqual(plan, {
    decrypt: [aws, server],
    program: 'pnpm run dev',
    args: [],
    shell: true,
  });
  assert.ok(!plan.program.includes('exec-env'));
  // Even without a Private ENV, commands like astro and pnpm can be executed via .cmd scripts, which cannot be found without a shell.
  assert.deepEqual(launchPlan({ privateFiles: [], command: ['astro', 'dev'], platform: 'win32' }), {
    decrypt: [],
    program: 'astro dev',
    args: [],
    shell: true,
  });
});

test('Windows 引号按 cmd 与 MSVCRT 规则：含空白或元字符的参数加双引号，内部双引号转义', () => {
  assert.equal(shellCommand(['node', '-e', 'console.log(1)'], 'win32'), 'node -e "console.log(1)"');
  assert.equal(shellCommand(['echo', 'a "b" c'], 'win32'), 'echo "a \\"b\\" c"');
  assert.equal(shellCommand(['pnpm', 'run', 'dev'], 'win32'), 'pnpm run dev');
});
