import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createWindowsHostSession,
  resolveWindowsHost,
  ROUNDTRIP_MARKER,
  windowsHostDoctor,
} from '../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { INTERACTIVE_FACTS_MARKER } from '../../scripts/toolchain/scripts/windows-host/interactive.mjs';
import { POWERSHELL_INLINE_LIMIT } from '../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import { createParallelsDriver } from '../../scripts/toolchain/scripts/windows-host/parallels.mjs';

function decodeInline(args) {
  return Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
}

/** Fake Driver: Records calls. The temporary storage area is the local directory. The execution machine path is represented as D:\\fake\\<name>. */
function createFakeDriver({ interactive = false, respond } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'df-fake-driver-'));
  const calls = [];
  const stagings = [];
  const driver = {
    kind: 'fake',
    label: 'fake',
    interactive: interactive
      ? {
          async run(request) {
            calls.push({ interactive: true, ...request });
            return { status: 0, stdout: 'interactive-ok', stderr: '', timedOut: false };
          },
        }
      : null,
    probe: () => ({ probed: true }),
    entered: 0,
    restored: [],
    async enter() {
      driver.entered += 1;
      return { state: 'running', enter: null, restore: null };
    },
    async restore(plan) {
      driver.restored.push(plan);
    },
    async runPowerShell(request) {
      calls.push(request);
      return respond
        ? respond(request, driver)
        : { status: 0, stdout: 'ok', stderr: '', timedOut: false };
    },
    createStaging(prefix) {
      const hostRoot = mkdtempSync(path.join(root, `${prefix}-`));
      const guestRoot = `D:\\fake\\${path.basename(hostRoot)}`;
      const staging = {
        hostRoot,
        guestRoot,
        pushed: [],
        removed: false,
        guestPath: (relative) => `${guestRoot}\\${String(relative).replaceAll('/', '\\')}`,
        hostPath: (relative) =>
          path.join(
            hostRoot,
            ...String(relative)
              .split(/[\\/]+/u)
              .filter(Boolean),
          ),
        async prepare() {},
        async push() {
          staging.pushed.push('*');
        },
        async pushFile(relative) {
          staging.pushed.push(relative);
        },
        async pull(relative, destination) {
          mkdirSync(path.dirname(destination), { recursive: true });
          writeFileSync(destination, readFileSync(staging.hostPath(relative)));
        },
        async remove() {
          staging.removed = true;
          rmSync(hostRoot, { recursive: true, force: true });
        },
      };
      stagings.push(staging);
      return staging;
    },
    calls,
    stagings,
    root,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
  return driver;
}

test('短脚本内联执行，长脚本与 file 选项经暂存区以 -File 执行', async () => {
  const driver = createFakeDriver();
  try {
    const session = createWindowsHostSession({
      kind: 'fake',
      label: 'fake',
      declaration: {},
      driver,
    });
    await session.powershell("Write-Output 'hi'");
    assert.ok(driver.calls[0].args.includes('-EncodedCommand'));
    assert.match(
      decodeInline(driver.calls[0].args),
      /ProgressPreference.*OutputEncoding.*\n.*Write-Output 'hi'/su,
    );

    const long = `# ${'x'.repeat(POWERSHELL_INLINE_LIMIT)}\nWrite-Output 'long'`;
    await session.powershell(long);
    const fileCall = driver.calls[1];
    assert.equal(fileCall.args.at(-2), '-File');
    assert.match(fileCall.args.at(-1), /^D:\\fake\\df-windows-host-session-.*\\exec-001\.ps1$/u);
    const scratch = driver.stagings[0];
    assert.deepEqual(scratch.pushed, ['exec-001.ps1']);
    const staged = readFileSync(scratch.hostPath('exec-001.ps1'), 'utf8');
    assert.equal(staged.charCodeAt(0), 0xfeff);
    assert.ok(staged.endsWith("Write-Output 'long'"));

    await session.powershell('Get-Location', { file: true, workingDirectory: 'D:\\work' });
    const staged2 = readFileSync(scratch.hostPath('exec-002.ps1'), 'utf8');
    assert.match(staged2, /Set-Location -LiteralPath 'D:\\work'\nGet-Location$/u);
    await session.close();
    assert.equal(scratch.removed, true);
    assert.equal(driver.restored.length, 1);
    await assert.rejects(() => session.powershell('x'), /已关闭/u);
  } finally {
    driver.dispose();
  }
});

test('交互会话：有交互驱动时走计划任务，没有时直接执行', async () => {
  const withInteractive = createFakeDriver({ interactive: true });
  const withoutInteractive = createFakeDriver();
  try {
    const session = createWindowsHostSession({
      kind: 'fake',
      label: 'fake',
      declaration: {},
      driver: withInteractive,
    });
    const result = await session.powershell("Write-Output 'ui'", {
      interactive: true,
      timeoutMs: 5,
    });
    assert.equal(result.stdout, 'interactive-ok');
    assert.equal(withInteractive.calls[0].interactive, true);
    assert.match(withInteractive.calls[0].scriptGuestPath, /exec-001\.ps1$/u);
    assert.equal(withInteractive.calls[0].timeoutMs, 5);
    await session.close();

    const plain = createWindowsHostSession({
      kind: 'fake',
      label: 'fake',
      declaration: {},
      driver: withoutInteractive,
    });
    await plain.powershell("Write-Output 'ui'", { interactive: true });
    assert.equal(withoutInteractive.calls[0].args.at(-2), '-File');
    await plain.close();
  } finally {
    withInteractive.dispose();
    withoutInteractive.dispose();
  }
});

test('run 对非零退出、超时与缺失标记都抛错', async () => {
  let response = { status: 1, stdout: '', stderr: 'boom', timedOut: false };
  const driver = createFakeDriver({ respond: () => response });
  try {
    const session = createWindowsHostSession({
      kind: 'fake',
      label: 'fake',
      declaration: {},
      driver,
    });
    await assert.rejects(() => session.run('x', { label: '探针' }), /探针 失败（exit=1\nboom）/u);
    response = { status: null, stdout: '', stderr: '', timedOut: true };
    await assert.rejects(() => session.run('x'), /timeout/u);
    response = { status: 0, stdout: 'nothing', stderr: '', timedOut: false };
    await assert.rejects(() => session.run('x', { marker: 'OK' }), /没有返回成功标记 OK/u);
    const fine = await session.run('x', { marker: 'nothing' });
    assert.equal(fine.output, 'nothing');
    await session.close();
  } finally {
    driver.dispose();
  }
});

test('事实探针、交互会话判据与暂存区往返共用同一会话原语', async () => {
  const facts = {
    computerName: 'PC',
    architecture: '64-bit',
    osVersion: '10.0',
    powerShellVersion: '5.1',
    currentUser: 'PC\\dev',
    interactiveUser: 'PC\\dev',
    logonUiProcesses: 0,
    sessionId: 0,
  };
  const driver = createFakeDriver({
    respond: (request, self) => {
      const script = decodeInline(request.args);
      if (script.includes('Win32_ComputerSystem')) {
        return {
          status: 0,
          stdout: `${INTERACTIVE_FACTS_MARKER}${JSON.stringify(facts)}\n`,
          stderr: '',
          timedOut: false,
        };
      }
      if (script.includes(ROUNDTRIP_MARKER)) {
        const staging = self.stagings.at(-1);
        const ping = readFileSync(staging.hostPath('ping.txt'), 'utf8').trim();
        writeFileSync(staging.hostPath('pong.txt'), `${ping}:pong`);
        return { status: 0, stdout: `${ROUNDTRIP_MARKER}\n`, stderr: '', timedOut: false };
      }
      return { status: 0, stdout: '', stderr: '', timedOut: false };
    },
  });
  try {
    const session = createWindowsHostSession({
      kind: 'fake',
      label: 'fake',
      declaration: {},
      driver,
    });
    assert.equal((await session.facts()).computerName, 'PC');
    assert.equal((await session.assertInteractiveSession()).available, true);
    facts.logonUiProcesses = 1;
    await assert.rejects(() => session.assertInteractiveSession(), /锁屏/u);
    facts.logonUiProcesses = 0;
    const roundTrip = await session.assertStagingRoundTrip();
    assert.match(roundTrip.nonce, /^[0-9a-f-]{36}$/u);
    const roundTripStaging = driver.stagings.find((staging) =>
      staging.hostRoot.includes('roundtrip'),
    );
    assert.equal(roundTripStaging.removed, true);
    await session.close();

    const report = await windowsHostDoctor({
      host: { kind: 'fake', label: 'fake', declaration: {}, driver },
      interactive: true,
    });
    assert.equal(report.interactive.available, true);
    assert.deepEqual(report.probe, { probed: true });
    facts.interactiveUser = '';
    await assert.rejects(
      () =>
        windowsHostDoctor({
          host: { kind: 'fake', label: 'fake', declaration: {}, driver },
          interactive: true,
        }),
      /没有可用的交互会话/u,
    );
  } finally {
    driver.dispose();
  }
});

test('没有声明即没有 Windows 执行环境，错误里带可粘贴样例', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'df-no-declaration-'));
  try {
    assert.throws(
      () =>
        resolveWindowsHost({
          declarationPath: path.join(directory, 'config.json'),
          discoverParallels: () => null,
        }),
      /本机没有 Windows 执行环境[\s\S]*"kind": "ssh"[\s\S]*"kind": "parallels"/u,
    );
    // No declaration, but there is exactly one Windows guest machine in the native Parallels list: Mechanical detection is selected, no additional files need to be written.
    const discovered = resolveWindowsHost({
      declarationPath: path.join(directory, 'config.json'),
      discoverParallels: () => ({ kind: 'parallels', vm: 'Windows 11', discovered: true }),
    });
    assert.equal(discovered.kind, 'parallels');
    assert.equal(discovered.declaration.vm, 'Windows 11');
    assert.equal(discovered.label, 'Parallels 客机「Windows 11」');
    writeFileSync(path.join(directory, 'config.json'), JSON.stringify({ vm: 'Windows 11' }));
    // Declaration Priority: No further detection if there is a declaration.
    const host = resolveWindowsHost({
      declarationPath: path.join(directory, 'config.json'),
      discoverParallels: () => {
        throw new Error('不应探测');
      },
    });
    assert.equal(host.kind, 'parallels');
    assert.equal(host.driver.kind, 'parallels');
    writeFileSync(
      path.join(directory, 'config.json'),
      JSON.stringify({
        host: '192.0.2.10',
        user: 'dev',
        stagingRoot: 'D:\\gate',
      }),
    );
    const ssh = resolveWindowsHost({
      declarationPath: path.join(directory, 'config.json'),
      discoverParallels: () => {
        throw new Error('不应探测');
      },
    });
    assert.equal(ssh.driver.kind, 'ssh');
    assert.equal(ssh.declaration.identityFile, path.join(directory, 'id_ed25519'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Parallels 会话的中等长度脚本也通过文件执行，绕过长内联超时并回收暂存区', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'df-parallels-transport-'));
  const homeDirectory = path.resolve(import.meta.dirname, '../..');
  const requests = [],
    executed = [],
    payloads = [];
  const driver = createParallelsDriver(
    { kind: 'parallels', vm: 'fixture' },
    {
      homeDirectory,
      run: () => {
        throw new Error('本例不调用真实客机');
      },
      async exec(command, args) {
        requests.push({ command, args });
        if (args.includes('-EncodedCommand')) {
          // Simulated transmission failure replicated in the actual execution machine: The script content itself is error-free.
          return { status: null, stdout: '', stderr: '', timedOut: true };
        }
        const guest = args[args.indexOf('-File') + 1];
        const segments = guest.split(String.fromCharCode(92)).filter(Boolean);
        assert.deepEqual(segments.slice(0, 2), ['Mac', 'Home']);
        const source = readFileSync(path.join(homeDirectory, ...segments.slice(2)), 'utf8');
        const payload = [...source.matchAll(/'([^']+\.ps1)'/gu)].at(-1)?.[1];
        assert.ok(payload, '产品环境启动器必须以文件执行实际脚本');
        const payloadPath = path.join(
          homeDirectory,
          ...payload.split(String.fromCharCode(92)).filter(Boolean).slice(2),
        );
        payloads.push(payloadPath);
        executed.push(readFileSync(payloadPath, 'utf8'));
        return { status: 0, stdout: 'TRANSPORT_OK', stderr: '', timedOut: false };
      },
    },
  );
  const session = createWindowsHostSession({
    kind: 'parallels',
    label: 'fixture',
    declaration: {},
    driver,
  });
  try {
    const script = ["Write-Output 'TRANSPORT_OK'", '# ' + 'x'.repeat(1800)].join(
      String.fromCharCode(10),
    );
    assert.ok(
      Buffer.from(script, 'utf16le').toString('base64').length < POWERSHELL_INLINE_LIMIT,
      '此回归必须覆盖旧通道仍会内联的脚本',
    );
    for (const body of [script, "Write-Output 'TRANSPORT_OK'"]) {
      await session.run(body, { marker: 'TRANSPORT_OK' });
      assert.ok(executed.at(-1).endsWith(body));
      assert.equal(executed.at(-1).charCodeAt(0), 0xfeff);
    }
    assert.ok(
      requests.every(
        (request) => request.args.includes('-File') && !request.args.includes('-EncodedCommand'),
      ),
    );
    const guest = requests[0].args.at(-1);
    const stagingName = guest.split(String.fromCharCode(92)).at(-2);
    await session.close();
    for (const payload of payloads) assert.throws(() => readFileSync(payload), { code: 'ENOENT' });
  } finally {
    await session.close();
    rmSync(home, { recursive: true, force: true });
  }
});
