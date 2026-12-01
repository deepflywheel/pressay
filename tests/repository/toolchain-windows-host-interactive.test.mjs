import assert from 'node:assert/strict';
import test from 'node:test';

import {
  hostFactsScript,
  interactiveArtifactNames,
  interactiveCleanupScript,
  interactiveLauncherScript,
  interactiveRegisterScript,
  interactiveStatusScript,
  interactiveTaskName,
  interactiveTerminateScript,
  INTERACTIVE_FACTS_MARKER,
  INTERACTIVE_STATUS_MARKER,
  judgeInteractiveSession,
  parseHostFacts,
  parseInteractiveStatus,
} from '../../scripts/toolchain/scripts/windows-host/interactive.mjs';

const id = 'a'.repeat(32);

test('任务与产物按本轮唯一 id 命名，坏 id 直接拒绝', () => {
  assert.equal(interactiveTaskName(id), `df-windows-host-${id}`);
  assert.deepEqual(interactiveArtifactNames(id), {
    launcher: `${id}.launch.ps1`,
    output: `${id}.out.log`,
    error: `${id}.err.log`,
    pid: `${id}.pid`,
    exitCode: `${id}.exit`,
  });
  assert.throws(() => interactiveTaskName('short'), /id 无效/u);
});

test('启动器先写 PID 再等退出，输出与退出码都落文件', () => {
  const script = interactiveLauncherScript({
    executable: 'powershell.exe',
    scriptPath: 'D:\\gate\\exec-001.ps1',
    workingDirectory: 'D:\\gate',
    outputPath: 'D:\\gate\\x.out.log',
    errorPath: 'D:\\gate\\x.err.log',
    pidPath: 'D:\\gate\\x.pid',
    exitCodePath: 'D:\\gate\\x.exit',
  });
  assert.match(script, /Start-Process -FilePath 'powershell\.exe'/u);
  assert.match(script, /-RedirectStandardOutput 'D:\\gate\\x\.out\.log'/u);
  // Without touching the Handle first, the ExitCode after WaitForExit is $null.
  assert.ok(script.indexOf('$null = $process.Handle') < script.indexOf('$process.WaitForExit()'));
  assert.ok(
    script.indexOf("Set-Content -LiteralPath 'D:\\gate\\x.pid'") <
      script.indexOf('$process.WaitForExit()'),
  );
  assert.ok(
    script.indexOf('$process.WaitForExit()') <
      script.indexOf("Set-Content -LiteralPath 'D:\\gate\\x.exit'"),
  );
});

test('登记脚本用 Interactive 登录类型与 Normal 优先级，并在启动后打标记', () => {
  const script = interactiveRegisterScript({
    taskName: 'df-windows-host-x',
    launcherPath: 'D:\\gate\\x.launch.ps1',
  });
  assert.match(script, /-LogonType Interactive -RunLevel Limited/u);
  assert.match(script, /-Priority 4/u);
  assert.match(script, /-MultipleInstances IgnoreNew/u);
  assert.match(script, /Start-ScheduledTask -TaskName 'df-windows-host-x'/u);
  assert.match(script, /DF_WINDOWS_HOST_TASK_STARTED/u);
});

test('轮询脚本以共享读打开输出文件并从 offset 起返回 base64 新字节', () => {
  const script = interactiveStatusScript({
    taskName: 't',
    pidPath: 'D:\\p',
    exitCodePath: 'D:\\e',
    outputPath: 'D:\\o',
    outputOffset: 40,
  });
  assert.match(script, /\[IO\.FileShare\]::ReadWrite/u);
  assert.match(script, /\$offset = 40/u);
  assert.match(script, /Get-ScheduledTaskInfo\)\.LastTaskResult/u);
  const output = `noise\n${INTERACTIVE_STATUS_MARKER}${JSON.stringify({
    state: 'Running',
    lastResult: 267009,
    pid: '1234',
    exitRecorded: false,
    exitCode: '',
    outputLength: 46,
    chunk: Buffer.from('hi').toString('base64'),
  })}\n`;
  const status = parseInteractiveStatus(output);
  assert.equal(status.state, 'Running');
  assert.equal(status.pid, 1234);
  assert.equal(status.exitRecorded, false);
  assert.equal(status.exitCode, null);
  assert.match(
    interactiveStatusScript({
      taskName: 't',
      pidPath: 'D:\\p',
      exitCodePath: 'D:\\e',
      outputPath: 'D:\\o',
      outputOffset: 0,
    }),
    /\[string\]\(Get-Content/u,
  );
  assert.equal(status.outputLength, 46);
  assert.equal(status.chunk.toString('utf8'), 'hi');
  assert.equal(
    parseInteractiveStatus(`${INTERACTIVE_STATUS_MARKER}{"state":"Ready","exitCode":"0"}`).exitCode,
    0,
  );
  assert.throws(() => parseInteractiveStatus('nothing'), /没有返回状态标记/u);
});

test('超时收尸先停任务再按 PID 杀进程树；清理注销任务', () => {
  const terminate = interactiveTerminateScript({ taskName: 't', pidPath: 'D:\\p' });
  assert.ok(
    terminate.indexOf('Stop-ScheduledTask') < terminate.indexOf('taskkill.exe /PID $target /T /F'),
  );
  assert.match(
    interactiveCleanupScript({ taskName: 't' }),
    /Unregister-ScheduledTask -TaskName 't' -Confirm:\$false/u,
  );
});

test('交互会话判据：控制台用户就是声明用户且没有 LogonUI', () => {
  const facts = parseHostFacts(
    `${INTERACTIVE_FACTS_MARKER}${JSON.stringify({
      computerName: 'PC',
      architecture: '64-bit',
      osVersion: '10.0.26100',
      powerShellVersion: '5.1.26100.1',
      currentUser: 'PC\\dev',
      interactiveUser: 'PC\\dev',
      logonUiProcesses: 0,
      sessionId: 0,
    })}`,
  );
  assert.deepEqual(judgeInteractiveSession(facts), {
    available: true,
    reason: '控制台用户已登录且未锁屏',
  });
  assert.match(judgeInteractiveSession({ ...facts, logonUiProcesses: 1 }).reason, /锁屏/u);
  assert.match(judgeInteractiveSession({ ...facts, interactiveUser: '' }).reason, /没有已登录/u);
  assert.match(
    judgeInteractiveSession({ ...facts, interactiveUser: 'PC\\other' }).reason,
    /不是声明用户/u,
  );
  assert.equal(judgeInteractiveSession({ ...facts, currentUser: 'pc\\DEV' }).available, true);
  assert.match(hostFactsScript(), /Win32_ComputerSystem/u);
  assert.throws(() => parseHostFacts('x'), /没有返回标记/u);
});
