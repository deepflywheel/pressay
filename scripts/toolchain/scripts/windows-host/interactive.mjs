import { powerShellQuote } from './powershell.mjs';

/**
 * The SSH session belongs to session 0, without an interactive desktop: workload for injection, foreground windows, clipboard, and installing apps upon startup.
 * There, failure will occur quietly. Here, the script is registered as a one-time scheduled task that runs only when the user logs in, and it interacts with the interactive session.
 * The exit code, PID, and output are all processed by file recycling (the verification rules).
 *
 * This file only generates PowerShell text and parses its output, without making any process calls, to facilitate exhaustive unit testing.
 */
export const INTERACTIVE_TASK_PREFIX = 'df-windows-host-';
export const INTERACTIVE_FACTS_MARKER = 'DF_WINDOWS_HOST_FACTS:';
export const INTERACTIVE_STATUS_MARKER = 'DF_WINDOWS_HOST_TASK:';
export const INTERACTIVE_STARTED_MARKER = 'DF_WINDOWS_HOST_TASK_STARTED';
export const INTERACTIVE_TERMINATED_MARKER = 'DF_WINDOWS_HOST_TASK_TERMINATED';
export const INTERACTIVE_CLEAN_MARKER = 'DF_WINDOWS_HOST_TASK_CLEAN';

const TASK_ID = /^[a-f0-9]{32}$/u;

export function interactiveTaskName(id) {
  if (!TASK_ID.test(id)) throw new Error(`交互会话任务 id 无效：${String(id)}`);
  return `${INTERACTIVE_TASK_PREFIX}${id}`;
}

export function interactiveArtifactNames(id) {
  interactiveTaskName(id);
  return Object.freeze({
    launcher: `${id}.launch.ps1`,
    output: `${id}.out.log`,
    error: `${id}.err.log`,
    pid: `${id}.pid`,
    exitCode: `${id}.exit`,
  });
}

/**
 * Launcher running in the scheduled task: splits the actual script into child processes. First, write the PID, then wait for it to exit, and finally write the exit code.
 * The sub-process is created separately to ensure that the semantics of `exit N` are consistent with those of direct `-File` execution; the output is redirected to a file held by the launcher.
 */
export function interactiveLauncherScript({
  executable,
  scriptPath,
  workingDirectory,
  outputPath,
  errorPath,
  pidPath,
  exitCodePath,
}) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ${powerShellQuote(scriptPath)})`,
    `$process = Start-Process -FilePath ${powerShellQuote(executable)} -ArgumentList $arguments` +
      ` -WorkingDirectory ${powerShellQuote(workingDirectory)} -PassThru -WindowStyle Hidden` +
      ` -RedirectStandardOutput ${powerShellQuote(outputPath)} -RedirectStandardError ${powerShellQuote(errorPath)}`,
    // Do not touch the Handle first; after WaitForExit, ExitCode is $null: An outdated method in PowerShell's Start-Process -PassThru.
    '$null = $process.Handle',
    `Set-Content -LiteralPath ${powerShellQuote(pidPath)} -Value $process.Id -Encoding ascii`,
    '$process.WaitForExit()',
    `Set-Content -LiteralPath ${powerShellQuote(exitCodePath)} -Value $process.ExitCode -Encoding ascii`,
  ].join('\n');
}

/**
 * Register and start the task. Interactive login type = "Run only when user logs in", no password required;
 * Priority 4 is Normal: The default plan task is set to 7 (BelowNormal), which will slow down long workloads.
 */
export function interactiveRegisterScript({ taskName, launcherPath }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$launcher = ${powerShellQuote(launcherPath)}`,
    "$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + $launcher)",
    '$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited',
    '$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 3) -MultipleInstances IgnoreNew -Priority 4',
    `Register-ScheduledTask -TaskName ${powerShellQuote(taskName)} -Action $action -Principal $principal -Settings $settings -Force | Out-Null`,
    `Start-ScheduledTask -TaskName ${powerShellQuote(taskName)}`,
    `Write-Output '${INTERACTIVE_STARTED_MARKER}'`,
  ].join('\n');
}

/** One-round polling: task status, PID, exit code, and new bytes of the output file starting from offset (base64). */
export function interactiveStatusScript({
  taskName,
  pidPath,
  exitCodePath,
  outputPath,
  outputOffset,
}) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$task = Get-ScheduledTask -TaskName ${powerShellQuote(taskName)} -ErrorAction SilentlyContinue`,
    "$state = if ($null -eq $task) { 'Missing' } else { [string]$task.State }",
    '$lastResult = if ($null -eq $task) { $null } else { ($task | Get-ScheduledTaskInfo).LastTaskResult }',
    `$workerPid = if (Test-Path -LiteralPath ${powerShellQuote(pidPath)}) { ([string](Get-Content -LiteralPath ${powerShellQuote(pidPath)} -Raw)).Trim() } else { '' }`,
    `$exitRecorded = Test-Path -LiteralPath ${powerShellQuote(exitCodePath)}`,
    `$exit = if ($exitRecorded) { ([string](Get-Content -LiteralPath ${powerShellQuote(exitCodePath)} -Raw)).Trim() } else { '' }`,
    "$chunk = ''",
    '$length = 0',
    `if (Test-Path -LiteralPath ${powerShellQuote(outputPath)}) {`,
    `  $stream = [IO.File]::Open(${powerShellQuote(outputPath)}, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)`,
    '  try {',
    '    $length = $stream.Length',
    `    $offset = ${String(Number(outputOffset) || 0)}`,
    '    if ($length -gt $offset) {',
    '      $stream.Position = $offset',
    '      $buffer = New-Object byte[] ($length - $offset)',
    '      $read = $stream.Read($buffer, 0, $buffer.Length)',
    '      $chunk = [Convert]::ToBase64String($buffer, 0, $read)',
    '      $length = $offset + $read',
    '    }',
    '  } finally { $stream.Dispose() }',
    '}',
    '$status = @{ state = $state; lastResult = $lastResult; pid = $workerPid; exitRecorded = $exitRecorded; exitCode = $exit; outputLength = $length; chunk = $chunk }',
    `Write-Output ('${INTERACTIVE_STATUS_MARKER}' + ($status | ConvertTo-Json -Compress))`,
  ].join('\n');
}

export function parseInteractiveStatus(output) {
  const line = String(output)
    .split(/\r?\n/u)
    .find((candidate) => candidate.startsWith(INTERACTIVE_STATUS_MARKER));
  if (!line) throw new Error(`交互会话轮询没有返回状态标记：${String(output).trim()}`);
  const parsed = JSON.parse(line.slice(INTERACTIVE_STATUS_MARKER.length));
  return {
    state: String(parsed.state ?? 'Missing'),
    lastResult:
      parsed.lastResult === null || parsed.lastResult === undefined
        ? null
        : Number(parsed.lastResult),
    pid: /^\d+$/u.test(String(parsed.pid ?? '')) ? Number(parsed.pid) : null,
    exitRecorded: parsed.exitRecorded === true,
    exitCode: /^-?\d+$/u.test(String(parsed.exitCode ?? '')) ? Number(parsed.exitCode) : null,
    outputLength: Number(parsed.outputLength ?? 0),
    chunk: parsed.chunk ? Buffer.from(String(parsed.chunk), 'base64') : Buffer.alloc(0),
  };
}

/** Timeout cleanup: First stop the task, then kill the entire process tree based on the PID recorded by the launcher. */
export function interactiveTerminateScript({ taskName, pidPath }) {
  return [
    "$ErrorActionPreference = 'Continue'",
    `Stop-ScheduledTask -TaskName ${powerShellQuote(taskName)} -ErrorAction SilentlyContinue`,
    `if (Test-Path -LiteralPath ${powerShellQuote(pidPath)}) {`,
    `  $target = (Get-Content -LiteralPath ${powerShellQuote(pidPath)} -Raw).Trim()`,
    "  if ($target -match '^\\d+$') { & taskkill.exe /PID $target /T /F | Out-Null }",
    '}',
    `Write-Output '${INTERACTIVE_TERMINATED_MARKER}'`,
  ].join('\n');
}

export function interactiveCleanupScript({ taskName }) {
  return [
    "$ErrorActionPreference = 'Continue'",
    `Unregister-ScheduledTask -TaskName ${powerShellQuote(taskName)} -Confirm:$false -ErrorAction SilentlyContinue`,
    `Write-Output '${INTERACTIVE_CLEAN_MARKER}'`,
  ].join('\n');
}

/** Executor facts: Machine name, architecture, PowerShell version, and criteria input for interactive sessions. */
export function hostFactsScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$os = Get-CimInstance Win32_OperatingSystem',
    '$cs = Get-CimInstance Win32_ComputerSystem',
    '$facts = [ordered]@{',
    '  computerName = $env:COMPUTERNAME',
    '  architecture = [string]$os.OSArchitecture',
    '  osVersion = [string]$os.Version',
    '  powerShellVersion = [string]$PSVersionTable.PSVersion',
    '  currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
    '  interactiveUser = [string]$cs.UserName',
    '  logonUiProcesses = @(Get-Process -Name LogonUI -ErrorAction SilentlyContinue).Count',
    '  sessionId = (Get-Process -Id $PID).SessionId',
    '}',
    `Write-Output ('${INTERACTIVE_FACTS_MARKER}' + ($facts | ConvertTo-Json -Compress))`,
  ].join('\n');
}

export function parseHostFacts(output) {
  const line = String(output)
    .split(/\r?\n/u)
    .find((candidate) => candidate.startsWith(INTERACTIVE_FACTS_MARKER));
  if (!line) throw new Error(`执行机事实探针没有返回标记：${String(output).trim()}`);
  const parsed = JSON.parse(line.slice(INTERACTIVE_FACTS_MARKER.length));
  return {
    computerName: String(parsed.computerName ?? ''),
    architecture: String(parsed.architecture ?? ''),
    osVersion: String(parsed.osVersion ?? ''),
    powerShellVersion: String(parsed.powerShellVersion ?? ''),
    currentUser: String(parsed.currentUser ?? ''),
    interactiveUser: String(parsed.interactiveUser ?? ''),
    logonUiProcesses: Number(parsed.logonUiProcesses ?? 0),
    sessionId: Number(parsed.sessionId ?? 0),
  };
}

/**
 * Interactive session available = Indicates that the user is a console login user, and there is no LogonUI (lock screen or login interface) running.
 * `Win32_ComputerSystem.UserName` Only reports users in console sessions; LogonUI indicates that the desktop has been switched to a secure desktop.
 */
export function judgeInteractiveSession(facts) {
  if (!facts.interactiveUser) {
    return { available: false, reason: '执行机没有已登录的控制台用户' };
  }
  const account = (name) => name.split('\\').at(-1).toLowerCase();
  if (account(facts.interactiveUser) !== account(facts.currentUser)) {
    return {
      available: false,
      reason: `控制台登录用户 ${facts.interactiveUser} 不是声明用户 ${facts.currentUser}`,
    };
  }
  if (facts.logonUiProcesses > 0) {
    return { available: false, reason: '执行机处于锁屏或登录界面（LogonUI 在运行）' };
  }
  return { available: true, reason: '控制台用户已登录且未锁屏' };
}
