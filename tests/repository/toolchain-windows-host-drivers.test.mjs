import { protectNewPath } from '../../scripts/distribution/private-path.mjs';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { POWERSHELL_INLINE_LIMIT } from '../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import { INTERACTIVE_STATUS_MARKER } from '../../scripts/toolchain/scripts/windows-host/interactive.mjs';
import {
  createParallelsDriver,
  discoverParallelsWindowsGuest,
  parallelsExecArgs,
  parallelsSharedPath,
  parallelsWindowsGuestNames,
  PARALLELS_SHARED_HOME,
  windowsGuestPowerPlan,
} from '../../scripts/toolchain/scripts/windows-host/parallels.mjs';
import {
  createSshDriver,
  isTransientScpFailure,
  isTransientSshConnectFailure,
  SCP_ATTEMPTS,
  SCP_BACKOFF_MS,
  scpArgs,
  sshArgs,
  sshRemoteCommand,
  sshRemotePath,
} from '../../scripts/toolchain/scripts/windows-host/ssh.mjs';

const repositoryRoot = path.resolve(import.meta.dirname, '../..');
const artifacts = path.join(repositoryRoot, 'artifacts');

const sshDeclaration = Object.freeze({
  kind: 'ssh',
  host: '192.0.2.10',
  user: 'dev',
  port: 2222,
  identityFile: '/keys/id_ed25519',
  knownHostsFile: '/keys/known_hosts',
  stagingRoot: 'D:\\dev\\gate',
  repoRoot: null,
});

test('Parallels 客机按来时的电源状态进入并还原', () => {
  assert.deepEqual(windowsGuestPowerPlan("VM 'Windows 11' exist suspended"), {
    state: 'suspended',
    enter: 'resume',
    restore: 'suspend',
  });
  assert.deepEqual(windowsGuestPowerPlan("VM 'Windows 11' exist stopped"), {
    state: 'stopped',
    enter: 'start',
    restore: 'stop',
  });
  assert.deepEqual(windowsGuestPowerPlan("VM 'Windows 11' exist running"), {
    state: 'running',
    enter: null,
    restore: null,
  });
  assert.throws(() => windowsGuestPowerPlan("VM 'Windows 11' exist paused"), /paused/u);
  assert.throws(() => windowsGuestPowerPlan("VM 'Windows 11' exist"), /无法判定/u);
});

test('没有声明时按 Parallels 清单的 OS 字段机械探测唯一 Windows 客机', () => {
  const inventory = JSON.stringify([
    { Name: 'Ubuntu', OS: 'ubuntu', State: 'stopped' },
    { Name: 'Windows 11', OS: 'win-11', State: 'suspended' },
  ]);
  assert.deepEqual(parallelsWindowsGuestNames(inventory), ['Windows 11']);
  assert.throws(() => parallelsWindowsGuestNames('nope'), /没有返回有效 JSON/u);
  assert.throws(() => parallelsWindowsGuestNames('{}'), /不是客机清单/u);

  const withPrlctl = (listResult) => (command, args) => {
    if (command === '/usr/bin/which')
      return { status: 0, stdout: '/usr/local/bin/prlctl\n', stderr: '' };
    assert.deepEqual([command, ...args], ['prlctl', 'list', '--all', '--info', '--json']);
    return listResult;
  };
  assert.deepEqual(
    discoverParallelsWindowsGuest({
      run: withPrlctl({ status: 0, stdout: inventory, stderr: '' }),
    }),
    { kind: 'parallels', vm: 'Windows 11', discovered: true },
  );
  // The absence of prlctl on the PATH does not mean a failure; it simply indicates the absence of Parallels.
  assert.equal(
    discoverParallelsWindowsGuest({ run: () => ({ status: 1, stdout: '', stderr: '' }) }),
    null,
  );
  // The existence of prlctl but failure of the inventory command indicates an execution environment failure, which should not be considered as non-existent.
  assert.throws(
    () =>
      discoverParallelsWindowsGuest({
        run: withPrlctl({ status: 2, stdout: '', stderr: 'no server' }),
      }),
    /prlctl list 失败.*no server/u,
  );
  // No Windows aircraft available; multiple units must be specified in the declaration.
  assert.equal(
    discoverParallelsWindowsGuest({
      run: withPrlctl({ status: 0, stdout: '[{"Name":"Ubuntu","OS":"ubuntu"}]', stderr: '' }),
    }),
    null,
  );
  assert.throws(
    () =>
      discoverParallelsWindowsGuest({
        run: withPrlctl({
          status: 0,
          stdout: '[{"Name":"A","OS":"win-11"},{"Name":"B","OS":"win-10"}]',
          stderr: '',
        }),
      }),
    /多台 Windows 客机（A、B）/u,
  );
});

test('Parallels 驱动经 --current-user 执行，暂存区映射为 Home 共享路径', () => {
  assert.deepEqual(parallelsExecArgs('Windows 11', 'powershell.exe', ['-NoProfile']), [
    'exec',
    'Windows 11',
    '--current-user',
    'powershell.exe',
    '-NoProfile',
  ]);
  assert.equal(
    parallelsSharedPath('/Users/dev/Documents/pressay-x/a.exe', '/Users/dev'),
    '\\\\Mac\\Home\\Documents\\pressay-x\\a.exe',
  );
  assert.throws(() => parallelsSharedPath('/tmp/a.exe', '/Users/dev'), /位于用户 Home/u);
  assert.throws(() => parallelsSharedPath('/Users/dev', '/Users/dev'), /位于用户 Home/u);
});

test('Parallels 驱动的暂存区在所属产品 artifacts 内，pull 即本地复制，push 是空操作', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'df-parallels-home-'));
  try {
    const calls = [];
    const driver = createParallelsDriver(
      { kind: 'parallels', vm: 'Windows 11' },
      {
        homeDirectory: repositoryRoot,
        run: (command, args) => {
          calls.push([command, ...args]);
          return { status: 0, stdout: "VM 'Windows 11' exist running\n", stderr: '' };
        },
        exec: async (command, args) => {
          calls.push([command, ...args]);
          return { status: 0, stdout: 'DF_WINDOWS_HOST_READY', stderr: '', timedOut: false };
        },
      },
    );
    assert.equal(driver.interactive, null);
    assert.deepEqual(driver.probe(), { powerState: 'running' });
    const plan = await driver.enter();
    assert.equal(plan.restore, null);
    const callsBeforeStaging = calls.length;
    const staging = driver.createStaging('pressay-test');
    try {
      assert.ok(
        staging.hostRoot.startsWith(
          path.join(artifacts, 'commands/windows-host/staging') + path.sep,
        ),
      );
      assert.ok(
        staging.guestRoot.startsWith('\\\\Mac\\Home\\') &&
          staging.guestRoot.includes('artifacts\\commands\\windows-host\\staging'),
      );
      assert.equal(staging.guestRoot, parallelsSharedPath(staging.hostRoot, repositoryRoot));
      assert.equal(staging.guestPath('desktop/x.mjs'), `${staging.guestRoot}\\desktop\\x.mjs`);
      mkdirSync(staging.hostPath('out'), { recursive: true });
      writeFileSync(staging.hostPath('out/result.txt'), 'built');
      await staging.push();
      const pulled = path.join(home, 'pulled.txt');
      await staging.pull('out/result.txt', pulled);
      assert.equal(readFileSync(pulled, 'utf8'), 'built');
    } finally {
      await staging.remove();
    }
    assert.equal(existsSync(staging.hostRoot), false);
    assert.equal(calls.length, callsBeforeStaging);
    await driver.restore(plan);
    assert.ok(calls.some(([command, sub]) => command === 'prlctl' && sub === 'exec'));
    assert.ok(
      !calls.some(
        ([command, sub]) => command === 'prlctl' && (sub === 'stop' || sub === 'suspend'),
      ),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Parallels 驱动从 stopped 进入后按来时状态 stop 还原', async () => {
  const calls = [];
  let state = 'stopped';
  const driver = createParallelsDriver(
    { kind: 'parallels', vm: 'Windows 11' },
    {
      homeDirectory: repositoryRoot,
      run: (command, args) => {
        calls.push([command, ...args]);
        if (args[0] === 'start') state = 'running';
        if (args[0] === 'stop') state = 'stopped';
        return { status: 0, stdout: `VM 'Windows 11' exist ${state}\n`, stderr: '' };
      },
      exec: async () => ({
        status: 0,
        stdout: 'DF_WINDOWS_HOST_READY',
        stderr: '',
        timedOut: false,
      }),
    },
  );
  const plan = await driver.enter();
  assert.deepEqual(plan, { state: 'stopped', enter: 'start', restore: 'stop' });
  await driver.restore(plan);
  assert.deepEqual(
    calls.filter(([, sub]) => sub === 'start' || sub === 'stop').map(([, ...rest]) => rest),
    [
      ['start', 'Windows 11'],
      ['stop', 'Windows 11', '--acpi'],
    ],
  );
});

test('Parallels 子进程绑定产品内临时目录与 .NET 状态并保留原始命令', async () => {
  let command;
  let launcher;
  let script;
  let fail = false;
  const homeDirectory = repositoryRoot;
  const driver = createParallelsDriver(
    { vm: 'fixture' },
    {
      homeDirectory,
      exec: async (executable, args) => {
        command = { executable, args };
        const guest = args[args.indexOf('-File') + 1];
        assert.ok(guest.startsWith(PARALLELS_SHARED_HOME + '\\'));
        launcher = path.join(
          homeDirectory,
          ...guest.slice(PARALLELS_SHARED_HOME.length + 1).split('\\'),
        );
        script = readFileSync(launcher, 'utf8');
        if (fail) throw new Error('transport failure');
        return { status: 0, stdout: 'proof' };
      },
    },
  );
  const result = await driver.runPowerShell({
    executable: 'powershell.exe',
    args: ['-File', "C:\\fixture path\\probe's.ps1"],
  });
  assert.equal(result.stdout, 'proof');
  assert.equal(command.executable, 'prlctl');
  assert.ok(command.args.join(' ').length < POWERSHELL_INLINE_LIMIT, '启动使用短文件命令');
  assert.ok(launcher.startsWith(artifacts + path.sep));
  assert.equal(existsSync(launcher), false, '完成后清理启动脚本');
  for (const name of [
    'TEMP',
    'DOTNET_CLI_HOME',
    'NUGET_PACKAGES',
    'NUGET_HTTP_CACHE_PATH',
    'NUGET_PLUGINS_CACHE_PATH',
    'DOTNET_BUNDLE_EXTRACT_BASE_DIR',
  ]) {
    assert.ok(script.includes(`$env:${name} = `));
  }
  assert.ok(script.includes('artifacts'));
  assert.ok(script.includes('node_modules\\.cache'));
  assert.ok(script.includes("probe''s.ps1"));
  assert.ok(script.includes("Join-Path $env:USERPROFILE '.nuget\\packages'"));
  assert.ok(script.includes("Join-Path $env:LOCALAPPDATA 'NuGet\\v3-cache'"));
  assert.ok(
    script.indexOf('if (!$env:NUGET_SCRATCH)') < script.indexOf('$env:TEMP ='),
    '先固定原生下载锁再隔离临时目录',
  );
  assert.ok(!script.includes('.cache\\windows-host\\nuget-http'));

  fail = true;
  await assert.rejects(
    driver.runPowerShell({ executable: 'powershell.exe', args: ['-File', 'C:\\fixture.ps1'] }),
    /transport failure/u,
  );
  assert.equal(existsSync(launcher), false, '失败也清理启动脚本');
});

test('Parallels 准备失败仍还原进入前的客机电源状态', async () => {
  const calls = [];
  const driver = createParallelsDriver(
    { vm: 'fixture' },
    {
      run: (_command, args) => {
        calls.push(args);
        return { status: 0, stdout: args[0] === 'status' ? 'fixture suspended' : '' };
      },
    },
  );
  await assert.rejects(driver.enter({ readyTimeoutMs: 0 }), /没有在/u);
  assert.ok(calls.some((args) => args[0] === 'resume'));
  assert.ok(calls.some((args) => args[0] === 'suspend'));
});

test('SSH 命令行只由 shell 中立片段组成，密钥、known_hosts 与端口来自声明', () => {
  const args = sshArgs(
    sshDeclaration,
    sshRemoteCommand('powershell.exe', ['-NoProfile', '-EncodedCommand', 'QQ==']),
  );
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('StrictHostKeyChecking=accept-new'));
  assert.ok(args.includes('UserKnownHostsFile=/keys/known_hosts'));
  assert.ok(args.includes('/keys/id_ed25519'));
  assert.deepEqual(args.slice(-4), [
    '-p',
    '2222',
    'dev@192.0.2.10',
    'powershell.exe -NoProfile -EncodedCommand QQ==',
  ]);
  assert.throws(
    () => sshRemoteCommand('powershell.exe', ['-File', 'D:\\a b\\x.ps1']),
    /无法中立传递/u,
  );
  assert.equal(
    sshRemotePath(sshDeclaration, 'D:\\dev\\gate\\x\\a.txt'),
    'dev@192.0.2.10:D:/dev/gate/x/a.txt',
  );
  const scp = scpArgs(sshDeclaration, ['/tmp/a', '/tmp/b'], 'dev@192.0.2.10:D:/dev/gate/x', {
    recursive: true,
  });
  assert.deepEqual(scp.slice(0, 3), ['-q', '-O', '-r']);
  assert.deepEqual(scp.slice(-4), ['2222', '/tmp/a', '/tmp/b', 'dev@192.0.2.10:D:/dev/gate/x']);
  assert.ok(scp.includes('-P'));
});

test('SSH 驱动的暂存区落在 stagingRoot 下，push 建远程目录后 scp，remove 两侧回收', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'df-ssh-staging-'));
  const keys = mkdtempSync(path.join(tmpdir(), 'df-ssh-keys-'));
  try {
    const identityFile = path.join(keys, 'id_ed25519');
    writeFileSync(identityFile, '', { mode: 0o600 });
    protectNewPath(identityFile);
    writeFileSync(identityFile, 'key');
    const commands = [];
    const driver = createSshDriver(
      { ...sshDeclaration, identityFile },
      {
        temporaryRoot,
        run: () => ({ status: 0, stdout: '/usr/bin/ssh\n', stderr: '' }),
        exec: async (command, args) => {
          commands.push([command, ...args]);
          return { status: 0, stdout: 'DF_WINDOWS_HOST_READY', stderr: '', timedOut: false };
        },
      },
    );
    assert.deepEqual(driver.probe(), { identityFile, target: 'dev@192.0.2.10' });
    const plan = await driver.enter();
    assert.deepEqual(plan, { state: 'remote', enter: null, restore: null });
    const staging = driver.createStaging('pressay-test');
    const name = path.basename(staging.hostRoot);
    assert.equal(staging.guestRoot, `D:\\dev\\gate\\${name}`);
    await staging.prepare();
    mkdirSync(staging.hostPath('desktop'), { recursive: true });
    writeFileSync(staging.hostPath('desktop/a.txt'), 'a');
    writeFileSync(staging.hostPath('probe.ps1'), 'exit 0');
    await staging.push();
    const scpCalls = commands.filter(([command]) => command === 'scp');
    assert.equal(scpCalls.length, 1);
    assert.ok(scpCalls[0].includes('-r'));
    assert.ok(scpCalls[0].includes(staging.hostPath('desktop')));
    assert.ok(scpCalls[0].includes(staging.hostPath('probe.ps1')));
    assert.equal(scpCalls[0].at(-1), `dev@192.0.2.10:D:/dev/gate/${name}`);
    await staging.pull('out/x.exe', path.join(temporaryRoot, 'x.exe'));
    assert.equal(
      commands
        .filter(([command]) => command === 'scp')
        .at(-1)
        .at(-2),
      `dev@192.0.2.10:D:/dev/gate/${name}/out/x.exe`,
    );
    await staging.remove();
    const decoded = commands
      .filter(([command]) => command === 'ssh')
      .map((call) => Buffer.from(call.at(-1).split(' ').at(-1), 'base64').toString('utf16le'));
    assert.ok(
      decoded.some((script) =>
        script.includes(`New-Item -ItemType Directory -Force -Path 'D:\\dev\\gate\\${name}'`),
      ),
    );
    assert.ok(
      decoded.some((script) =>
        script.includes(`Remove-Item -LiteralPath 'D:\\dev\\gate\\${name}' -Recurse -Force`),
      ),
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
  }
});

test('scp 对瞬时断连有界重试，对确定性失败立即失败', async () => {
  assert.equal(
    isTransientScpFailure({
      status: 1,
      stdout: '',
      stderr: 'scp: lost connection',
      timedOut: false,
    }),
    true,
  );
  assert.equal(
    isTransientScpFailure({ status: null, stdout: '', stderr: '', timedOut: true }),
    true,
  );
  assert.equal(
    isTransientScpFailure({
      status: 1,
      stdout: '',
      stderr: 'scp: D:/x: No such file or directory',
      timedOut: false,
    }),
    false,
  );
  assert.equal(SCP_ATTEMPTS, 3);

  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'df-ssh-retry-'));
  const originalWrite = process.stderr.write;
  process.stderr.write = () => true;
  try {
    let scpCalls = 0;
    const backoffs = [];
    const driver = createSshDriver(sshDeclaration, {
      temporaryRoot,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
      // Injecting a fake clock: Avoid unrealistic waits, instead using backoffs to record delays, to prevent timing vulnerabilities caused by actual 15-second waits and wall clock assertions.
      sleep: async (milliseconds) => {
        backoffs.push(milliseconds);
      },
      exec: async (command) => {
        if (command === 'scp') {
          scpCalls += 1;
          return scpCalls < 3
            ? { status: 1, stdout: '', stderr: 'scp: lost connection', timedOut: false }
            : { status: 0, stdout: '', stderr: '', timedOut: false };
        }
        return { status: 0, stdout: 'DF_WINDOWS_HOST_READY', stderr: '', timedOut: false };
      },
    });
    const staging = driver.createStaging('pressay-retry');
    writeFileSync(staging.hostPath('a.txt'), 'a');
    await staging.push();
    assert.equal(scpCalls, 3);
    // Two immediate failures result in a retreat of 5s and 10s, respectively. The third attempt is successful; the retreat duration increases with the number of attempts.
    assert.deepEqual(backoffs, [SCP_BACKOFF_MS, SCP_BACKOFF_MS * 2]);

    let deterministic = 0;
    const failing = createSshDriver(sshDeclaration, {
      temporaryRoot,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
      exec: async (command) => {
        if (command === 'scp') {
          deterministic += 1;
          return {
            status: 1,
            stdout: '',
            stderr: 'scp: D:/x: No such file or directory',
            timedOut: false,
          };
        }
        return { status: 0, stdout: 'DF_WINDOWS_HOST_READY', stderr: '', timedOut: false };
      },
    });
    const other = failing.createStaging('pressay-retry');
    writeFileSync(other.hostPath('a.txt'), 'a');
    await assert.rejects(() => other.push(), /No such file or directory/u);
    assert.equal(deterministic, 1);
  } finally {
    process.stderr.write = originalWrite;
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('ssh 命令对连接类瞬时失败有界重试，远端命令失败立即返回', async () => {
  // Connection class: exit=255 + connection error phrase (TCP connection failed) → Instantaneous; exit≠255 (remote command executed) → Non-instantaneous.
  assert.equal(
    isTransientSshConnectFailure({
      status: 255,
      stdout: '',
      stderr: 'ssh: connect to host X port 22: Operation timed out',
      timedOut: false,
    }),
    true,
  );
  assert.equal(
    isTransientSshConnectFailure({ status: null, stdout: '', stderr: '', timedOut: true }),
    true,
  );
  assert.equal(
    isTransientSshConnectFailure({
      status: 1,
      stdout: '',
      stderr: 'remote script threw',
      timedOut: false,
    }),
    false,
  );
  assert.equal(
    isTransientSshConnectFailure({
      status: 255,
      stdout: '',
      stderr: 'Permission denied (publickey).',
      timedOut: false,
    }),
    false,
  );

  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'df-ssh-cmd-retry-'));
  const originalWrite = process.stderr.write;
  process.stderr.write = () => true;
  try {
    // First two connections timed out, third connection succeeded: verification of bounded retry and finally obtaining a successful result.
    let sshCalls = 0;
    const backoffs = [];
    const driver = createSshDriver(sshDeclaration, {
      temporaryRoot,
      sleep: async (ms) => {
        backoffs.push(ms);
      },
      exec: async () => {
        sshCalls += 1;
        return sshCalls < 3
          ? {
              status: 255,
              stdout: '',
              stderr: 'ssh: connect to host X port 22: Operation timed out',
              timedOut: false,
            }
          : { status: 0, stdout: 'DF_WINDOWS_HOST_READY', stderr: '', timedOut: false };
      },
    });
    const ready = await driver.runPowerShell({ executable: 'powershell.exe', args: [] });
    assert.equal(sshCalls, 3);
    assert.equal(ready.status, 0);
    assert.deepEqual(backoffs, [SCP_BACKOFF_MS, SCP_BACKOFF_MS * 2]);

    // Remote command failed (exit=1, connected), cannot be retried: failure will be reported once.
    let cmdCalls = 0;
    const failing = createSshDriver(sshDeclaration, {
      temporaryRoot,
      sleep: async () => {},
      exec: async () => {
        cmdCalls += 1;
        return { status: 1, stdout: '', stderr: 'remote PowerShell error', timedOut: false };
      },
    });
    const failed = await failing.runPowerShell({ executable: 'powershell.exe', args: [] });
    assert.equal(cmdCalls, 1);
    assert.equal(failed.status, 1);
  } finally {
    process.stderr.write = originalWrite;
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('SSH 驱动拒绝权限过宽或缺失的密钥', () => {
  const keys = mkdtempSync(path.join(tmpdir(), 'df-ssh-keys-'));
  try {
    const identityFile = path.join(keys, 'id_ed25519');
    const run = () => ({ status: 0, stdout: '/usr/bin/ssh\n', stderr: '' });
    assert.throws(
      () => createSshDriver({ ...sshDeclaration, identityFile }, { run }).probe(),
      /密钥不存在/u,
    );
    writeFileSync(identityFile, 'key');
    chmodSync(identityFile, 0o644);
    assert.throws(
      () => createSshDriver({ ...sshDeclaration, identityFile }, { run }).probe(),
      /权限过宽/u,
    );
  } finally {
    rmSync(keys, { recursive: true, force: true });
  }
});

test('SSH 交互会话：登记任务、轮询到退出码、流回输出并注销任务', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'df-ssh-interactive-'));
  try {
    const scripts = [];
    let polls = 0;
    const driver = createSshDriver(sshDeclaration, {
      temporaryRoot,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
      exec: async (command, args) => {
        if (command === 'scp') return { status: 0, stdout: '', stderr: '', timedOut: false };
        const script = Buffer.from(args.at(-1).split(' ').at(-1), 'base64').toString('utf16le');
        scripts.push(script);
        if (script.includes('Register-ScheduledTask')) {
          return {
            status: 0,
            stdout: 'DF_WINDOWS_HOST_TASK_STARTED\n',
            stderr: '',
            timedOut: false,
          };
        }
        if (script.includes('Get-ScheduledTask ')) {
          polls += 1;
          const done = polls >= 2;
          const offset = Number(/\$offset = (\d+)/u.exec(script)[1]);
          const full = Buffer.from('hello world\n');
          const chunk = full.subarray(
            Math.min(offset, polls === 1 ? 6 : full.length),
            polls === 1 ? 6 : full.length,
          );
          return {
            status: 0,
            stdout: `${INTERACTIVE_STATUS_MARKER}${JSON.stringify({
              state: done ? 'Ready' : 'Running',
              lastResult: 0,
              pid: '4321',
              exitRecorded: done,
              exitCode: done ? '3' : '',
              outputLength: polls === 1 ? 6 : full.length,
              chunk: chunk.toString('base64'),
            })}\n`,
            stderr: '',
            timedOut: false,
          };
        }
        return { status: 0, stdout: 'DF_WINDOWS_HOST_TASK_CLEAN\n', stderr: '', timedOut: false };
      },
    });
    const scratch = driver.createStaging('df-session');
    writeFileSync(scratch.hostPath('exec-001.ps1'), 'exit 3');
    const result = await driver.interactive.run({
      executable: 'powershell.exe',
      scriptGuestPath: scratch.guestPath('exec-001.ps1'),
      scratch,
      timeoutMs: 60_000,
      pollIntervalMs: 1,
    });
    assert.equal(result.status, 3);
    assert.equal(result.timedOut, false);
    assert.equal(result.stdout, 'hello world\n');
    assert.ok(scripts.some((script) => script.includes('-LogonType Interactive')));
    assert.ok(scripts.at(-1).includes('Unregister-ScheduledTask'));
    const launcherId = /\\([a-f0-9]{32})\.launch\.ps1'/u.exec(
      scripts.find((script) => script.includes('$launcher = ')),
    )?.[1];
    assert.ok(launcherId, '登记脚本必须引用本轮启动器');
    assert.match(
      readFileSync(scratch.hostPath(`${launcherId}.launch.ps1`), 'utf8'),
      /Start-Process/u,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('SSH 交互会话超时时停任务、杀进程树并报告 timedOut', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'df-ssh-timeout-'));
  try {
    const scripts = [];
    const driver = createSshDriver(sshDeclaration, {
      temporaryRoot,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
      exec: async (command, args) => {
        if (command === 'scp') return { status: 0, stdout: '', stderr: '', timedOut: false };
        const script = Buffer.from(args.at(-1).split(' ').at(-1), 'base64').toString('utf16le');
        scripts.push(script);
        if (script.includes('Register-ScheduledTask')) {
          return {
            status: 0,
            stdout: 'DF_WINDOWS_HOST_TASK_STARTED\n',
            stderr: '',
            timedOut: false,
          };
        }
        if (script.includes('Get-ScheduledTask ')) {
          return {
            status: 0,
            stdout: `${INTERACTIVE_STATUS_MARKER}${JSON.stringify({
              state: 'Running',
              lastResult: 267009,
              pid: '99',
              exitCode: '',
              outputLength: 0,
              chunk: '',
            })}\n`,
            stderr: '',
            timedOut: false,
          };
        }
        return {
          status: 0,
          stdout: 'DF_WINDOWS_HOST_TASK_TERMINATED\nDF_WINDOWS_HOST_TASK_CLEAN\n',
          stderr: '',
          timedOut: false,
        };
      },
    });
    const scratch = driver.createStaging('df-session');
    writeFileSync(scratch.hostPath('exec-001.ps1'), 'Start-Sleep 999');
    const result = await driver.interactive.run({
      executable: 'powershell.exe',
      scriptGuestPath: scratch.guestPath('exec-001.ps1'),
      scratch,
      timeoutMs: 1,
      pollIntervalMs: 1,
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.status, null);
    assert.ok(
      scripts.some(
        (script) => script.includes('Stop-ScheduledTask') && script.includes('taskkill.exe'),
      ),
    );
    assert.ok(scripts.at(-1).includes('Unregister-ScheduledTask'));
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
