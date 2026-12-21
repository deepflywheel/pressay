import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { launchPlan, shellCommand } from '../../scripts/toolchain/scripts/sops-env-launch.mjs';

test('Web development and build filter inherited environment variables without an env file', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-web-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const serverEnv = path.join(root, 'env', 'server');
  mkdirSync(serverEnv, { recursive: true });
  writeFileSync(
    path.join(serverEnv, 'dev.private.env'),
    'SERVER_SETTING=fixture\nPRESSAY_LLM_MODEL=fixture\nDF_MAIL_PROVIDER=fixture\n',
  );
  const probe = path.join(root, 'probe.mjs');
  writeFileSync(
    probe,
    `const keys = ['PUBLIC_TEST_SETTING', 'TEST_API_KEY', 'SERVER_SETTING', 'DF_LLM_MODEL', 'PRESSAY_MAIL_PROVIDER', 'PRESSAY_AUTH_SESSION_SIGNING_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'PRESSAY_SITE_ORIGIN'];
console.log(JSON.stringify(keys.map((key) => process.env[key] ?? null)));`,
  );
  const launcher = fileURLToPath(
    new URL('../../scripts/toolchain/scripts/sops-env.mjs', import.meta.url),
  );
  const env = {
    ...process.env,
    DF_PRESSAY_PRIVATE_ROOT: root,
    DF_PRESSAY_PRIVATE_PATHS: '{}',
    AWS_ACCESS_KEY_ID: 'fixture',
    AWS_SECRET_ACCESS_KEY: 'fixture',
    AWS_SESSION_TOKEN: 'fixture',
    AWS_PROFILE: 'fixture',
    PUBLIC_TEST_SETTING: 'fixture',
    TEST_API_KEY: 'fixture',
    SERVER_SETTING: 'fixture',
    DF_LLM_MODEL: 'fixture',
    PRESSAY_MAIL_PROVIDER: 'fixture',
    PRESSAY_AUTH_SESSION_SIGNING_KEY: 'fixture',
    PRESSAY_SITE_ORIGIN: 'https://example.test',
  };
  for (const stage of ['dev', 'prod']) {
    const result = spawnSync(
      process.execPath,
      [launcher, 'run', 'pressay', 'web', stage, '--', process.execPath, probe],
      { env, encoding: 'utf8' },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [...Array(10).fill(null), env.PRESSAY_SITE_ORIGIN]);
  }
});

const extra = '/repo/env/jobs/dev.private.env';
const server = '/repo/env/server/dev.private.env';
const command = ['pnpm', 'run', 'dev'];

test('POSIX preserves the requested order of private files', () => {
  assert.deepEqual(launchPlan({ privateFiles: [extra, server], command, platform: 'darwin' }), {
    decrypt: [],
    program: 'sops',
    args: [
      'exec-env',
      extra,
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
  const plan = launchPlan({ privateFiles: [extra, server], command, platform: 'win32' });
  assert.deepEqual(plan, {
    decrypt: [extra, server],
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
