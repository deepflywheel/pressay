#!/usr/bin/env node
import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { openWindowsHost } from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { powerShellQuote } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import { assertResourceLockContext } from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

if (process.platform !== 'darwin')
  throw new Error('Windows helper 验收须由 macOS 产品 verify 编排');
assertResourceLockContext(['windows-host', 'worktree'], path.resolve(appRoot, '../..'));

/**
 * Executing in the Windows execution environment declared by the native host, not on a Windows host (the verification rules):
 * Remote SSH machine or Parallels guest machine. The entry, staging, and interactive sessions are all handled by the channel. This description focuses on the workload.
 * The probe will create a foreground window, install a keyboard hook, and perform real injection. It must run within the interactive session.
 */
const session = await openWindowsHost();
let exitCode = 1;
try {
  await session.assertInteractiveSession();
  const built = spawnSync(
    process.execPath,
    [path.join(appRoot, 'scripts/native-build/build-native-helper.mjs'), '--windows'],
    { cwd: appRoot, stdio: 'inherit' },
  );
  if (built.status !== 0) throw new Error('Windows helper 构建失败');

  const staging = session.createStaging('pressay-windows-host');
  try {
    const stagedApp = staging.hostPath('desktop');
    mkdirSync(path.join(stagedApp, 'scripts', 'verification'), { recursive: true });
    copyFileSync(
      path.join(appRoot, 'scripts/verification/windows-helper-probe.mjs'),
      path.join(stagedApp, 'scripts/verification/windows-helper-probe.mjs'),
    );
    copyFileSync(
      path.join(appRoot, 'scripts/verification/windows-helper-target.ps1'),
      path.join(stagedApp, 'scripts/verification/windows-helper-target.ps1'),
    );
    for (const name of ['windows-clipboard-guard.ps1', 'windows-helper-supervisor.ps1']) {
      copyFileSync(
        path.join(appRoot, 'scripts', 'verification', name),
        path.join(stagedApp, 'scripts', 'verification', name),
      );
    }
    // Shared contract cases must be executed with the probe executor: three helper implementations run on the same instance, eliminating the need for the probe to write its own implementation.
    for (const file of [
      'tests/native/protocol/helper-protocol-cases.mjs',
      'tests/native/protocol/windows-helper-protocol.mjs',
      'tests/host/windows/clipboard-guard.test.ps1',
      'tests/host/windows/OutputMute.Tests.csproj',
      'tests/host/windows/OutputMuteTests.cs',
      'native/windows-helper/DictationOutputMute.cs',
    ]) {
      const destination = path.join(stagedApp, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(path.join(appRoot, file), destination);
    }
    cpSync(
      path.join(desktopArtifacts, 'native/windows-helper'),
      path.join(stagedApp, 'native/windows-helper'),
      { recursive: true },
    );
    copyFileSync(
      path.join(appRoot, '../../scripts/development/cache/NuGet.Config'),
      path.join(stagedApp, 'NuGet.Config'),
    );
    await staging.push();

    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$root = ${powerShellQuote(staging.guestPath('desktop'))}`,
      // Exercise the production mute state machine with fake endpoints only.
      "$dotnet = Join-Path $env:ProgramFiles 'dotnet\\dotnet.exe'",
      "if (!(Test-Path $dotnet)) { $dotnet = Join-Path $env:LOCALAPPDATA 'Microsoft\\dotnet\\dotnet.exe' }",
      "$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = '0'",
      "$env:DOTNET_CLI_HOME = Join-Path $root 'dotnet'",
      "& $dotnet run --disable-build-servers --project (Join-Path $root 'tests\\host\\windows\\OutputMute.Tests.csproj')",
      'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
      "& powershell.exe -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\\verification\\windows-helper-supervisor.ps1') -Root $root",
      'exit $LASTEXITCODE',
    ].join('\n');
    const result = await session.powershell(script, {
      interactive: true,
      echo: true,
      timeoutMs: 600_000,
    });
    if (result.timedOut) throw new Error('Windows helper 行为门禁超过 600 秒，已终止执行机进程树');
    exitCode = result.status ?? 1;
  } finally {
    await staging.remove();
  }
} finally {
  await session.close();
}
process.exitCode = exitCode;
