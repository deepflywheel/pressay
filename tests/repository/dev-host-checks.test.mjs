import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAgeKeyFile } from '../../scripts/development/dev-host/checks.mjs';
import {
  appsByScript,
  formatResults,
  hostChecks,
  preflightDevScript,
  runHostChecks,
} from '../../scripts/development/dev-host/index.mjs';
import {
  parseDynamicPortRange,
  parseExcludedPortRanges,
} from '../../scripts/development/dev-host/windows.mjs';

const excluded = `
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      5357        5357
      9984       10083
     50000       50059     *
`;
const dynamic = 'Start Port      : 9000\nNumber of Ports : 10000\n';

/** A fake probe runner: maps "command arg..." prefixes to results; anything else is missing. */
const runner = (table) => (command, args) => {
  const line = [command, ...args].join(' ');
  const key = Object.keys(table).find((prefix) => line.startsWith(prefix));
  return key ? { status: 0, stdout: table[key] } : { status: null, stdout: '' };
};
const healthy = {
  'docker info': '29.0.0',
  'netsh int ipv4 show excludedportrange': 'Start Port    End Port\n  50000  50059  *\n',
  'dotnet --list-sdks': '8.0.100 [C:\\sdk]\n',
  'xcode-select -p': '/Applications/Xcode.app',
  'xcrun --find swiftc': '/usr/bin/swiftc',
  'cmake --version': 'cmake version 3.30',
};
/** vswhere finds Visual Studio 17, and its bundled CMake offers the matching generator. */
const vsFound = (command) =>
  command.endsWith('vswhere.exe')
    ? JSON.stringify([{ installationVersion: '17.0.1', installationPath: 'C:\\VS' }])
    : JSON.stringify({ generators: [{ name: 'Visual Studio 17 2022', platformSupport: true }] });
const ids = (results) => results.map((result) => result.id);

test('每个宿主系统加载自己的检查模块，并共享通用检查', async () => {
  assert.deepEqual(ids(await hostChecks('win32')), [
    'docker',
    'sops-age-key',
    'reserved-ports',
    'visual-studio',
    'dotnet',
  ]);
  assert.deepEqual(ids(await hostChecks('darwin')), ['docker', 'sops-age-key', 'xcode', 'cmake']);
  assert.deepEqual(ids(await hostChecks('linux')), ['docker', 'sops-age-key', 'cmake']);
  assert.deepEqual(ids(await hostChecks('freebsd')), ['docker', 'sops-age-key']);
});

test('只运行当前脚本涉及的 App 的检查', async () => {
  const results = await runHostChecks({
    apps: appsByScript['dev:desktop'],
    platform: 'darwin',
    environment: {},
    run: runner(healthy),
  });
  assert.deepEqual(ids(results), ['xcode', 'cmake']);
  assert.ok(results.every((result) => result.status === 'ok'));
});

test('Windows：保留端口直接拦截并给出修复命令', async () => {
  assert.deepEqual(parseExcludedPortRanges(excluded)[1], { start: 9984, end: 10083 });
  assert.deepEqual(parseDynamicPortRange('起始端口　　：9000\n端口数　　：10000'), {
    start: 9000,
    count: 10000,
  });
  const results = await runHostChecks({
    apps: appsByScript['dev:server'],
    platform: 'win32',
    environment: {},
    run: runner({
      ...healthy,
      'netsh int ipv4 show excludedportrange': excluded,
      'netsh int ipv4 show dynamicport': dynamic,
    }),
  });
  const ports = results.find((result) => result.id === 'reserved-ports');
  assert.equal(ports.status, 'fail');
  assert.match(ports.detail, /10040/u);
  assert.match(ports.detail, /9984-10083/u);
  assert.match(ports.detail, /从 9000 开始/u);
  assert.match(ports.fix, /netsh int ipv4 set dynamic tcp start=49152 num=16384/u);
});

test('Windows：桌面工具链缺失只警告，不阻断', async () => {
  const missing = await runHostChecks({
    apps: ['desktop'],
    platform: 'win32',
    environment: {},
    run: runner({}),
    execute: () => '[]',
  });
  assert.deepEqual(
    missing.map((result) => [result.id, result.status]),
    [
      ['visual-studio', 'warn'],
      ['dotnet', 'warn'],
    ],
  );
  const present = await runHostChecks({
    apps: ['desktop'],
    platform: 'win32',
    environment: {},
    run: runner(healthy),
    execute: vsFound,
  });
  assert.ok(present.every((result) => result.status === 'ok'));
});

test('通用检查：Docker 不可用时拦截后端；私有 ENV 缺 age 密钥时警告', async () => {
  const results = await runHostChecks({
    apps: ['server'],
    platform: 'linux',
    environment: { DF_PRESSAY_PRIVATE_ROOT: '/private', SOPS_AGE_KEY_FILE: '/missing/keys.txt' },
    run: runner({}),
    exists: () => false,
  });
  assert.deepEqual(
    results.map((result) => [result.id, result.status]),
    [
      ['docker', 'fail'],
      ['sops-age-key', 'warn'],
    ],
  );
  assert.equal(
    defaultAgeKeyFile({ APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', () => false),
    'C:\\Users\\me\\AppData\\Roaming\\sops\\age\\keys.txt',
  );
});

test('preflight：失败返回 false 并输出报告；全部通过时静默；非 dev 脚本不检查', async () => {
  let output = '';
  const write = (text) => {
    output += text;
  };
  const blocked = await preflightDevScript('dev:server', {
    platform: 'linux',
    environment: {},
    run: runner({}),
    write,
  });
  assert.equal(blocked, false);
  assert.match(output, /✗ Docker/u);

  output = '';
  assert.equal(
    await preflightDevScript('dev', {
      platform: 'linux',
      environment: {},
      run: runner(healthy),
      write,
    }),
    true,
  );
  assert.equal(output, '');
  assert.equal(await preflightDevScript('build', { write }), true);
  assert.match(formatResults([{ id: 'x', label: 'X', status: 'ok' }], { verbose: true }), /✓ X/u);
});
