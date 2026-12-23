import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  BASE_VM,
  RUNNER_VM,
  buildTartRunArgs,
  isolateGuestClipboard,
  runHostSsh,
} from '../../scripts/toolchain/scripts/host-vm/vm.mjs';

test('AX runner 只启动无宿主 viewer 的客机', () => {
  assert.equal(BASE_VM, 'df-macos-host-base');
  assert.match(RUNNER_VM, /^df-macos-host-run-\d+-\d+$/u);
  const args = buildTartRunArgs(RUNNER_VM, '/tmp/repo');

  assert.deepEqual(args, [
    'run',
    RUNNER_VM,
    '--no-graphics',
    '--no-clipboard',
    '--dir=repo:/tmp/repo',
  ]);
  assert.equal(
    args.some((argument) => argument.startsWith('--vnc')),
    false,
  );
});

test('只读共享不改变无 viewer 启动模式', () => {
  assert.deepEqual(buildTartRunArgs('df-macos-host-base', '/tmp/repo', { writable: false }), [
    'run',
    'df-macos-host-base',
    '--no-graphics',
    '--no-clipboard',
    '--dir=repo:/tmp/repo:ro',
  ]);
});

function clipboardFixture(t, initial) {
  const directory = mkdtempSync(path.join(tmpdir(), 'df-macos-host-clipboard-'));
  writeFileSync(path.join(directory, 'package.json'), '{"type":"commonjs"}');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const stateFile = path.join(directory, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ loaded: true, running: true, ...initial }));
  const mock = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const state = JSON.parse(fs.readFileSync(process.env.DF_CLIPBOARD_TEST_STATE, 'utf8'));
const command = path.basename(process.argv[1]);
let status = 0;
if (command === 'launchctl') {
  if (process.argv[2] === 'print') {
    if (state.exitChecks > 0) state.loaded = --state.exitChecks > 0;
    status = state.loaded ? 0 : 113;
  }
  else if (process.argv[2] === 'disable') {
    if (state.disableFails) status = 1;
    else state.disabled = true;
  }
  else if (process.argv[2] === 'bootout') {
    if (state.bootoutFails) status = 1;
    else {
      state.exitChecks = state.delayedExitChecks || 0;
      state.loaded = !!state.lingeringService || state.exitChecks > 0;
      if (!state.lingeringProcess) state.running = false;
    }
  } else status = 2;
} else if (command === 'pgrep') status = state.pgrepError ? 2 : state.running ? 0 : 1;
else if (command === 'sleep' && process.argv[2] === '0.1') state.waits = (state.waits ?? 0) + 1;
else status = 2;
fs.writeFileSync(process.env.DF_CLIPBOARD_TEST_STATE, JSON.stringify(state));
process.exit(status);
`;
  for (const command of ['launchctl', 'pgrep', 'sleep']) {
    writeFileSync(path.join(directory, command), mock, { mode: 0o755 });
  }
  return {
    execute(ip, command, options) {
      assert.equal(ip, 'guest-ip');
      assert.equal(options.gui, true);
      assert.equal(options.retryHandshake, true);
      return spawnSync('/bin/sh', ['-c', command], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          DF_CLIPBOARD_TEST_STATE: stateFile,
        },
      });
    },
    state: () => JSON.parse(readFileSync(stateFile, 'utf8')),
  };
}

test('客机剪贴板隔离停用同步服务并确认代理退出', (t) => {
  const fixture = clipboardFixture(t);
  isolateGuestClipboard('guest-ip', fixture);
  assert.equal(fixture.state().disabled, true);
  assert.equal(fixture.state().loaded, false);
  assert.equal(fixture.state().running, false);
});

test('没有同步代理的客机可以继续测试', (t) => {
  isolateGuestClipboard('guest-ip', clipboardFixture(t, { loaded: false, running: false }));
});

test('服务异步退出后才允许测试继续', (t) => {
  const fixture = clipboardFixture(t, { delayedExitChecks: 2 });
  isolateGuestClipboard('guest-ip', fixture);
  assert.equal(fixture.state().exitChecks, 0);
  assert.equal(fixture.state().waits, 1);
  assert.equal(fixture.state().loaded, false);
});

for (const [label, state, expectedWaits = 0] of [
  ['禁用自动启动失败', { disableFails: true }],
  ['停用服务失败', { bootoutFails: true }],
  ['停用后服务仍已加载', { lingeringService: true }, 20],
  ['服务退出后代理仍存活', { lingeringProcess: true }, 20],
  ['无服务但有游离代理', { loaded: false, running: true }, 20],
  ['无法检查进程', { pgrepError: true }],
]) {
  test(`客机剪贴板隔离在${label}时阻断`, (t) => {
    const fixture = clipboardFixture(t, state);
    assert.throws(() => isolateGuestClipboard('guest-ip', fixture), /客机剪贴板隔离失败/u);
    assert.equal(fixture.state().waits ?? 0, expectedWaits);
  });
}

test('客机命令连接失败不能视为隔离成功', () => {
  assert.throws(
    () =>
      isolateGuestClipboard('guest-ip', {
        execute: () => ({ status: 255, stderr: 'SSH unavailable' }),
      }),
    /客机剪贴板隔离失败：SSH unavailable/u,
  );
});

const bannerTimeout =
  'Connection timed out during banner exchange\r\nConnection to 192.0.2.1 port 22 timed out\r\n';

function simulateSsh(responses) {
  let count = 0;
  let waits = 0;
  let temporary;
  try {
    const result = runHostSsh(
      ['-o', 'ConnectTimeout=5', 'guest', 'command'],
      { stdio: 'pipe' },
      {
        run(executable, [option, log, ...args]) {
          assert.equal(executable, 'ssh');
          assert.equal(option, '-E');
          assert.deepEqual(args, ['-o', 'ConnectTimeout=5', 'guest', 'command']);
          temporary = path.dirname(log);
          const { diagnostic, ...response } = responses[count++];
          if (diagnostic) writeFileSync(log, diagnostic);
          return response;
        },
        wait: () => waits++,
      },
    );
    assert.equal(count, responses.length);
    assert.equal(waits, count - 1);
    return result;
  } finally {
    assert.equal(existsSync(temporary), false);
  }
}

for (const [label, diagnostic] of [
  ['建立连接', 'ssh: connect to host 192.0.2.1 port 22: Operation timed out\r\n'],
  ['交换连接标识', bannerTimeout],
  ['交换密钥', 'Connection timed out during key exchange\n'],
]) {
  test(`宿主 SSH 客户端仅在${label}阶段超时且未派发命令时重试，成功后返回第二次结果并回收诊断`, () => {
    assert.equal(
      simulateSsh([
        { status: 255, diagnostic },
        { status: 0, stdout: 'ok' },
      ]).stdout,
      'ok',
    );
  });
}

test('宿主 SSH 连续两次握手超时时保留错误并阻断，不再重试', () => {
  const failure = { status: 255, diagnostic: bannerTimeout };
  assert.deepEqual(simulateSsh([failure, failure]), { status: 255, stderr: bannerTimeout });
});

for (const [label, failure] of [
  ['远端命令以 255 退出并输出握手超时字样', { status: 255, stderr: bannerTimeout }],
  ['命令已经有输出', { status: 255, stdout: 'dispatched', diagnostic: bannerTimeout }],
  ['握手后连接中断', { status: 255, diagnostic: 'Connection reset by peer' }],
  ['超时阶段不明确', { status: 255, diagnostic: 'Connection to 192.0.2.1 port 22 timed out' }],
  ['测试断言失败', { status: 1, stderr: 'assertion failed' }],
  ['进程超时', { status: null, error: new Error('ETIMEDOUT'), diagnostic: bannerTimeout }],
]) {
  test(`宿主 SSH 在${label}时原样阻断且不重放命令`, () => {
    assert.equal(simulateSsh([failure]).status, failure.status);
  });
}

test('声明两个 macOS 通道的机器缺少镜像时均禁止回退个人桌面', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-routing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    path.join(root, 'machines.json'),
    JSON.stringify({
      'test-mac': ['df-macos-host', 'df-macos-e2e'],
    }),
  );
  const routing = new URL(
    '../../scripts/toolchain/scripts/agent-delivery/macos-routing.mjs',
    import.meta.url,
  );
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { selectMacosRoute } from ${JSON.stringify(routing.href)};
    for (const channel of ['df-macos-host', 'df-macos-e2e']) {
      const options = { channel, localHostName: 'test-mac' };
      assert.throws(() => selectMacosRoute({ ...options, guestAvailable: false }), /禁止回退宿主/u);
      assert.equal(selectMacosRoute({ ...options, guestAvailable: true }), 'guest');
    }
  `,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        DF_PRESSAY_PRIVATE_ROOT: root,
        DF_PRESSAY_PRIVATE_PATHS: JSON.stringify({
          'config/verification-machines.json': 'machines.json',
        }),
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
});
