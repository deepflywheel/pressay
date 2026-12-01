#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  appRoot,
  assertCurrentWindowsPackage,
  windowsInstaller,
  windowsTestInstaller,
  windowsTestUpdateBlockmap,
  windowsTestUpdateInstaller,
  windowsTestUpdateMetadata,
  windowsTestX64PayloadArchive,
} from './windows-package-provenance.mjs';
import {
  windowsPackageProbeOwnership,
  windowsPackageTimeoutRecoveryScript,
} from './windows-package-timeout-recovery.mjs';
import { WINDOWS_TEST_AUTHENTICODE_STATUSES } from './windows-test-certificate.mjs';
import { openWindowsHost } from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { assertResourceLockContext } from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

/**
 * Run installation, signing, upgrade, and uninstallation probes in the execution machine interaction session.
 *
 * The product comes from two sources: `guestFiles` has been built on the execution machine (execution machine native construction, the verification rules)
 * "Execution machine construction"), only pushes the probe script itself; `hostFiles` is pushed to the host (official release version) through the staging area first.
 */
export async function runWindowsPackageProbe(
  session,
  { manifest, testSigning, guestFiles = null, hostFiles = null },
) {
  assertResourceLockContext(['windows-host', 'worktree'], path.resolve(appRoot, '../..'));
  if (Boolean(guestFiles) === Boolean(hostFiles)) {
    throw new Error('Windows 安装器探针必须且只能给出一种产物来路：执行机本机或宿主');
  }
  await session.assertInteractiveSession();
  const staging = session.createStaging('pressay-windows-package');
  try {
    const stageFile = (source) => {
      if (!source) return '';
      const name = path.basename(source);
      copyFileSync(source, staging.hostPath(name));
      return staging.guestPath(name);
    };
    const files = guestFiles ?? {
      installer: stageFile(hostFiles.installer),
      x64PayloadArchive: stageFile(hostFiles.x64PayloadArchive),
      updateInstaller: stageFile(hostFiles.updateInstaller),
      updateMetadata: stageFile(hostFiles.updateMetadata),
      updateBlockmap: stageFile(hostFiles.updateBlockmap),
      updateFeedServer: stageFile(hostFiles.updateFeedServer),
    };
    const probeId = randomUUID().replaceAll('-', '');
    const probeScriptName = `probe-${probeId}.ps1`;
    writeFileSync(
      staging.hostPath(probeScriptName),
      `\uFEFF${packageProbeScript({
        sharedInstaller: files.installer,
        sharedX64PayloadArchive: files.x64PayloadArchive ?? '',
        sharedUpdateInstaller: files.updateInstaller ?? '',
        sharedUpdateMetadata: files.updateMetadata ?? '',
        sharedUpdateBlockmap: files.updateBlockmap ?? '',
        sharedUpdateFeedServer: files.updateFeedServer ?? '',
        usesTestSigning: testSigning,
        certificateThumbprint: manifest.certificateThumbprint,
        certificateSubjectName: manifest.certificateSubjectName,
        x64PayloadSha256: manifest.x64PayloadSha256,
        updateVersion: manifest.updateVersion,
        updateInstallerSha256: manifest.updateInstallerSha256,
        updateMetadataSha256: manifest.updateMetadataSha256,
        updateBlockmapSha256: manifest.updateBlockmapSha256,
        installedVersion: manifest.version,
        probeId,
      })}`,
      'utf8',
    );
    await staging.push();
    // Timeout cleanup is executed based on the match with probe-<id>.ps1. The script file name is therefore held by this file, without using session temporary names.
    const result = await session.powershellFile(staging.guestPath(probeScriptName), {
      interactive: true,
      echo: true,
      timeoutMs: 480_000,
    });
    const progress = await readGuestProgress(session, probeId);
    if (progress) process.stdout.write(`${progress}\n`);
    if (result.timedOut) await terminateTimedOutGuestProbe(session, progress, probeId);
    else await removeGuestProgress(session, probeId);
    if (
      result.status !== 0 ||
      !`${result.stdout}\n${progress}`.includes('PRESSAY_WINDOWS_PACKAGE_OK')
    ) {
      const lastProgress = progress.trim().split(/\r?\n/u).at(-1) ?? 'no guest progress';
      throw new Error(
        result.timedOut
          ? `Windows 安装器行为门禁超过 480 秒，已强制终止宿主命令与执行机进程树；${lastProgress}`
          : `Windows 安装器行为门禁失败（exit=${String(result.status)}；${lastProgress}）`,
      );
    }
  } finally {
    await staging.remove();
  }
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  if (process.platform === 'win32') {
    throw new Error('Windows 安装器行为门禁从非 Windows 宿主经本机声明的 Windows 执行环境执行');
  }
  if (process.argv.includes('--validate-script')) {
    await validateProbeScript();
    process.stdout.write('[pressay] Windows 安装器执行机脚本语法通过。\n');
    process.exit(0);
  }
  assertResourceLockContext(['windows-host', 'worktree'], path.resolve(appRoot, '../..'));
  const testSigning = process.argv.includes('--test-signing');
  const manifest = assertCurrentWindowsPackage(testSigning ? 'offline-test' : 'production');
  // The entry and restoration of the execution environment are exclusively handled by the windows-host channel; installation, startup, and upgrade require interaction with the desktop.
  const session = await openWindowsHost();
  try {
    await runWindowsPackageProbe(session, {
      manifest,
      testSigning,
      hostFiles: {
        installer: testSigning ? windowsTestInstaller : windowsInstaller,
        ...(testSigning
          ? {
              x64PayloadArchive: windowsTestX64PayloadArchive,
              updateInstaller: windowsTestUpdateInstaller,
              updateMetadata: windowsTestUpdateMetadata,
              updateBlockmap: windowsTestUpdateBlockmap,
              updateFeedServer: fileURLToPath(
                new URL('./windows-update-feed-server.mjs', import.meta.url),
              ),
            }
          : {}),
      },
    });
  } finally {
    await session.close();
  }
}

function packageProbeScript({
  sharedInstaller,
  sharedX64PayloadArchive,
  sharedUpdateInstaller,
  sharedUpdateMetadata,
  sharedUpdateBlockmap,
  sharedUpdateFeedServer,
  usesTestSigning,
  certificateThumbprint,
  certificateSubjectName,
  x64PayloadSha256,
  updateVersion,
  updateInstallerSha256,
  updateMetadataSha256,
  updateBlockmapSha256,
  installedVersion,
  probeId,
}) {
  const { workDirectoryName, progressLogName } = windowsPackageProbeOwnership(probeId);
  const updateFeedPort = 48_000 + (Number.parseInt(probeId.slice(0, 4), 16) % 1_000);
  const testSignatureStatuses = WINDOWS_TEST_AUTHENTICODE_STATUSES.map(
    (status) => `'${status}'`,
  ).join(',');
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$testSigning = $${usesTestSigning ? 'true' : 'false'}
$expectedSigner = '${usesTestSigning ? certificateSubjectName : 'Beijing Deep Flywheel Technology Development Co., Ltd.'}'
$certificateThumbprint = '${certificateThumbprint ?? ''}'
$testSignatureStatuses = @(${testSignatureStatuses})
$progressLog = Join-Path $env:TEMP '${progressLogName}'
$work = Join-Path $env:TEMP '${workDirectoryName}'
$installer = Join-Path $work 'Pressay-setup.exe'
$tampered = Join-Path $work 'Pressay-tampered.exe'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\Pressay'
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Pressay.lnk'
$startShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Pressay.lnk'
$productData = Join-Path $env:APPDATA 'Pressay'
$productDataBackup = Join-Path $work 'preexisting-product-data'
$productDataBackupMarker = Join-Path $work 'preexisting-product-data.marker'
$protocolRegistryPath = 'Registry::HKEY_CURRENT_USER\Software\Classes\pressay'
$protocolBackup = Join-Path $work 'preexisting-pressay-protocol.reg'
$protocolBackupMarker = Join-Path $work 'preexisting-pressay-protocol.marker'
$installAttemptMarker = Join-Path $work 'install-attempted.marker'
$uninstallRegistryRoots = @(
  'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall',
  'Registry::HKEY_LOCAL_MACHINE\Software\Microsoft\Windows\CurrentVersion\Uninstall',
  'Registry::HKEY_LOCAL_MACHINE\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
)
$perMachineInstallDirs = @(
  (Join-Path $env:ProgramFiles 'Pressay'),
  (Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Pressay')
)
$allUsersStartShortcut = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Pressay.lnk'
$productDataMoved = $false
$protocolBackedUp = $false
$installAttempted = $false
$updateFeedProcess = $null
$updateFeedPort = ${updateFeedPort}

function Write-Stage([string]$Value) {
  Write-Output $Value
  Add-Content -LiteralPath $progressLog -Value $Value -Encoding UTF8
}

function Assert-Signed([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  # The Microsoft redistributable component (d3dcompiler_47.dll) included in the Electron distribution package comes with a Microsoft signature from the factory.
  # The highest trust level of Smart App Control; signtool reports success but does not replace the signer.
  # The valid Microsoft signature is accepted as is (distribution/desktop.md), while the remaining PE still requires signature by the signer of this round.
  if ($signature.Status -eq 'Valid' -and $null -ne $signature.SignerCertificate -and
      $signature.SignerCertificate.Subject -like 'CN=Microsoft Windows, O=Microsoft Corporation*') {
    return
  }
  if ($testSigning) {
    if ($null -eq $signature.SignerCertificate -or $signature.SignerCertificate.NotAfter -le (Get-Date) -or $signature.SignerCertificate.NotBefore -gt (Get-Date)) { throw 'test_certificate_expired_or_not_yet_valid' }
    if ($testSignatureStatuses -notcontains [string]$signature.Status) {
      throw "test_signature_invalid:$($Path):$($signature.Status)"
    }
    if ($null -eq $signature.SignerCertificate -or $signature.SignerCertificate.Thumbprint -ne $certificateThumbprint) {
      throw "test_signer_invalid:$Path"
    }
  } elseif ($signature.Status -ne 'Valid') {
    throw "signature_invalid:$($Path):$($signature.Status)"
  }
  if ($null -eq $signature.SignerCertificate -or -not $signature.SignerCertificate.Subject.Contains($expectedSigner)) {
    throw "signer_invalid:$Path"
  }
  if ([string]$signature.SignatureType -ne 'Authenticode') {
    throw "signature_type_invalid:$Path"
  }
  if (-not $testSigning -and $null -eq $signature.TimeStamperCertificate) {
    throw "timestamp_missing:$Path"
  }
}

function Wait-Until([scriptblock]$Condition, [int]$Seconds, [string]$Label) {
  $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (& $Condition) { return }
    Start-Sleep -Milliseconds 250
  }
  throw "timeout:$Label"
}

function Get-PressayLiveProcesses {
  # Only processes that are actually running are counted. Get-Process will include zombie process objects that have been terminated but whose handles are still held.
  # (Probe uses it for its own purposes - PassThru holds the main process handle), using it to reset the status will still time out after the process has already exited.
  @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(Pressay|pressay-windows-helper)' })
}

# The targets of the kill commands must be from the same set of enumerations: Get-Process can only kill Pressay and pressay-windows-helper based on exact process names.
# And wait for the number of active processes to match the rules. Once there is a discrepancy between the two sides, the one that hasn't been killed will have to wait for itself to exit. After 15 seconds, a "Timeout but no active processes" message will be reported.
function Stop-PressayProcesses {
  Get-PressayLiveProcesses | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Wait-ProcessesStopped([int]$Seconds, [string]$Label) {
  $script:lastLiveSnapshot = @()
  try {
    Wait-Until {
      $now = @(Get-PressayLiveProcesses)
      if ($now.Count -gt 0) { $script:lastLiveSnapshot = @($now | ForEach-Object { $_.Name + '#' + $_.ProcessId + '<' + $_.ParentProcessId + '@' + $_.CreationDate.ToString('HH:mm:ss') }) }
      $now.Count -eq 0
    } $Seconds $Label
  } catch {
    # Only true hypervisors report alarms; any errors thrown by the enumeration itself ($ErrorActionPreference = 'Stop' under CIM)
    # Non-terminating errors will be converted into exceptions. They must be passed through unchanged; otherwise, they may be misreported as "timeouts but no active processes remaining".
    if ($_.Exception.Message -ne "timeout:$Label") {
      throw "process_enumeration_failed:$($Label):$($_.Exception.Message)"
    }
    # When the timeout occurs, it is necessary to specify who else is remaining: the active process can be distinguished by its PID, parent process, and birth time, allowing for distinction between "slow exit" and "re-launch".
    # The handle view can expose zombie objects; reporting a single timeout label means letting the next person try again.
    $live = @(Get-PressayLiveProcesses | ForEach-Object {
      $_.Name + '#' + $_.ProcessId + '<' + $_.ParentProcessId + '@' + $_.CreationDate.ToString('HH:mm:ss') })
    $handles = @(Get-Process Pressay,pressay-windows-helper -ErrorAction SilentlyContinue | ForEach-Object {
      $exited = try { [string]$_.HasExited } catch { '?' }
      $_.ProcessName + '#' + $_.Id + ' exited=' + $exited })
    throw "timeout:$($Label):live=[$($live -join ',')] handles=[$($handles -join ',')] last=[$($script:lastLiveSnapshot -join ',')]"
  }
}

function Get-PEMachine([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  $reader = [IO.BinaryReader]::new($stream)
  try {
    $stream.Position = 0x3c
    $peOffset = $reader.ReadInt32()
    $stream.Position = $peOffset + 4
    return $reader.ReadUInt16()
  } finally {
    $reader.Dispose()
    $stream.Dispose()
  }
}

# ProductVersion will lose the pre-release suffix; prioritize reading the full package version from the NSIS uninstallation items.
# Using the FileVersion string of the exe when there are no uninstalled items.
function Get-AppVersion([string]$Path) {
  $entry = @(Get-PressayUninstallEntries) | Select-Object -First 1
  if ($null -ne $entry) {
    $displayVersion = (Get-ItemProperty -LiteralPath $entry.PSPath -ErrorAction SilentlyContinue).DisplayVersion
    if (-not [string]::IsNullOrWhiteSpace($displayVersion)) { return $displayVersion.Trim() }
  }
  return (Get-Item -LiteralPath $Path).VersionInfo.FileVersion.Trim()
}

function Get-Sha512Base64([string]$Path) {
  $algorithm = [Security.Cryptography.SHA512]::Create()
  try {
    return [Convert]::ToBase64String($algorithm.ComputeHash([IO.File]::ReadAllBytes($Path)))
  } finally {
    $algorithm.Dispose()
  }
}

function Get-PressayUninstallEntries {
  # The DisplayName written by electron-builder is "Pressay <version>", which cannot be matched exactly by using the full name.
  # Check the three uninstallation roots together: per-user access should not leave anything in HKLM, as leaving anything there would be a residue.
  return @(foreach ($root in $uninstallRegistryRoots) {
    if (Test-Path $root) {
      Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue |
        Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue).DisplayName -match '^Pressay( [0-9]|$)' }
    }
  })
}

New-Item -ItemType Directory -Path $work -Force | Out-Null
try {
  Write-Stage ('PRESSAY_WINDOWS_PACKAGE_PID:' + $PID)
  if (Test-Path $installDir) { throw 'guest_precondition_contains_pressay_installation' }
  if (Test-Path $desktopShortcut) { throw 'guest_precondition_contains_pressay_installation' }
  if (Test-Path $startShortcut) { throw 'guest_precondition_contains_pressay_installation' }
  # When the per-machine installation is present, NSIS will upgrade to its location locally—that is, the official installation used by the execution machine, which must not be touched.
  foreach ($perMachineInstallDir in $perMachineInstallDirs) {
    if (Test-Path $perMachineInstallDir) { throw 'guest_precondition_contains_per_machine_pressay_installation' }
  }
  if (Test-Path $allUsersStartShortcut) { throw 'guest_precondition_contains_per_machine_pressay_installation' }
  if (@(Get-Process Pressay,pressay-windows-helper -ErrorAction SilentlyContinue).Count -gt 0) {
    throw 'guest_precondition_contains_pressay_installation'
  }
  if (@(Get-PressayUninstallEntries).Count -gt 0) {
    throw 'guest_precondition_contains_pressay_installation'
  }
  if (Test-Path $productData) {
    New-Item -ItemType File -Path $productDataBackupMarker -Force | Out-Null
    Move-Item -LiteralPath $productData -Destination $productDataBackup
    $productDataMoved = $true
  }
  if (Test-Path $protocolRegistryPath) {
    & reg.exe export 'HKCU\Software\Classes\pressay' $protocolBackup /y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'protocol_registry_backup_failed' }
    New-Item -ItemType File -Path $protocolBackupMarker -Force | Out-Null
    $protocolBackedUp = $true
    Remove-Item -LiteralPath $protocolRegistryPath -Recurse -Force
  }
  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:copy-installer'
  Copy-Item -LiteralPath '${sharedInstaller.replaceAll("'", "''")}' -Destination $installer -Force
  Assert-Signed $installer
  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:installer-signature'

  Copy-Item -LiteralPath $installer -Destination $tampered -Force
  $bytes = [IO.File]::ReadAllBytes($tampered)
  $offset = [Math]::Max(1024, $bytes.Length - 4096)
  $bytes[$offset] = $bytes[$offset] -bxor 0x01
  [IO.File]::WriteAllBytes($tampered, $bytes)
  $tamperedSignature = Get-AuthenticodeSignature -LiteralPath $tampered
  if ($testSigning) {
    if ($tamperedSignature.Status -ne 'HashMismatch') { throw "tampered_test_status:$($tamperedSignature.Status)" }
  } elseif ($tamperedSignature.Status -eq 'Valid') {
    throw 'tampered_installer_was_accepted'
  }
  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:tamper-rejected'

  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:install'

  New-Item -ItemType File -Path $installAttemptMarker -Force | Out-Null
  $installAttempted = $true
  # Explicit per-user: When installed silently as an administrator, NSIS will choose the existing installation or default mode. The acceptance only checks the per-user path.
  $install = Start-Process -FilePath $installer -ArgumentList @('/S', '/currentuser') -PassThru
  if (-not $install.WaitForExit(120000)) {
    Stop-Process -Id $install.Id -Force -ErrorAction SilentlyContinue
    throw 'installer_process_timeout'
  }
  if ($install.ExitCode -ne 0) { throw "installer_exit:$($install.ExitCode)" }
  $app = Join-Path $installDir 'Pressay.exe'
  $helper = Join-Path $installDir 'resources\native\pressay-windows-helper.exe'
  Wait-Until { (Test-Path $app) -and (Test-Path $helper) } 30 'installed files'

  $expectedMachine = if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'Arm64') { 0xAA64 } else { 0x8664 }
  if ((Get-PEMachine $app) -ne $expectedMachine) { throw 'installed_app_architecture_mismatch' }
  if ((Get-PEMachine $helper) -ne $expectedMachine) { throw 'installed_helper_architecture_mismatch' }

  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:signatures'
  Get-ChildItem -LiteralPath $installDir -Recurse -File |
    Where-Object { $_.Extension -in @('.exe', '.dll') } |
    ForEach-Object { Assert-Signed $_.FullName }

  $selfTest = & $helper '--self-test-keyboard' | ConvertFrom-Json
  if ($selfTest.result.passed -ne $true) { throw 'installed_helper_self_test_failed' }

  $application = Start-Process -FilePath $app -ArgumentList '--no-sandbox' -PassThru
  Start-Sleep -Seconds 8
  $application.Refresh()
  if ($application.HasExited) { throw "installed_app_exited:$($application.ExitCode)" }
  Wait-Until { Test-Path $protocolRegistryPath } 15 'protocol registration'
  $protocolKey = Get-Item -LiteralPath $protocolRegistryPath
  if (-not ($protocolKey.GetValueNames() -contains 'URL Protocol')) {
    throw 'protocol_url_marker_missing'
  }
  $protocolCommandPath = Join-Path $protocolRegistryPath 'shell\open\command'
  if (-not (Test-Path $protocolCommandPath)) { throw 'protocol_command_missing' }
  $protocolCommand = [string](Get-Item -LiteralPath $protocolCommandPath).GetValue('')
  if (-not $protocolCommand.Contains($app)) { throw 'protocol_command_wrong_application' }
  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:protocol-registered'
  Stop-PressayProcesses
  Wait-ProcessesStopped 15 'installed processes stopped'

  if ($testSigning) {
    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:x64-payload-copy'
    $x64Archive = Join-Path $work 'Pressay-x64-payload.zip'
    Copy-Item -LiteralPath '${sharedX64PayloadArchive.replaceAll("'", "''")}' -Destination $x64Archive -Force
    $x64ArchiveHash = (Get-FileHash -LiteralPath $x64Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($x64ArchiveHash -ne '${x64PayloadSha256 ?? ''}') { throw 'x64_payload_archive_hash_mismatch' }
    $x64Extract = Join-Path $work 'x64'
    Expand-Archive -LiteralPath $x64Archive -DestinationPath $x64Extract -Force
    $x64Root = Join-Path $x64Extract 'win-unpacked'
    $x64App = Join-Path $x64Root 'Pressay.exe'
    $x64Helper = Join-Path $x64Root 'resources\native\pressay-windows-helper.exe'
    if ((Get-PEMachine $x64App) -ne 0x8664) { throw 'x64_app_architecture_mismatch' }
    if ((Get-PEMachine $x64Helper) -ne 0x8664) { throw 'x64_helper_architecture_mismatch' }
    Get-ChildItem -LiteralPath $x64Root -Recurse -File |
      Where-Object { $_.Extension -in @('.exe', '.dll') } |
      ForEach-Object { Assert-Signed $_.FullName }
    $x64SelfTest = & $x64Helper '--self-test-keyboard' | ConvertFrom-Json
    if ($x64SelfTest.result.passed -ne $true) { throw 'x64_helper_self_test_failed' }
    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:x64-payload-launch'
    $x64Profile = Join-Path $work 'x64-profile'
    $x64Application = Start-Process -FilePath $x64App -ArgumentList @(
      '--no-sandbox',
      ('--user-data-dir=' + $x64Profile)
    ) -PassThru
    Start-Sleep -Seconds 8
    $x64Application.Refresh()
    if ($x64Application.HasExited) { throw "x64_app_exited:$($x64Application.ExitCode)" }
    Stop-Process -Id $x64Application.Id -Force -ErrorAction SilentlyContinue
    Stop-PressayProcesses
    Wait-ProcessesStopped 15 'x64 payload processes stopped'
    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:x64-payload-ok'

    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:update-feed-copy'
    $updateFeed = Join-Path $work 'update-feed'
    New-Item -ItemType Directory -Path $updateFeed -Force | Out-Null
    $updateInstaller = Join-Path $updateFeed '${path.basename(windowsTestUpdateInstaller)}'
    $updateMetadata = Join-Path $updateFeed '${path.basename(windowsTestUpdateMetadata)}'
    $updateBlockmap = Join-Path $updateFeed '${path.basename(windowsTestUpdateBlockmap)}'
    $updateFeedScript = Join-Path $work 'windows-update-feed-server.mjs'
    Copy-Item -LiteralPath '${sharedUpdateInstaller.replaceAll("'", "''")}' -Destination $updateInstaller -Force
    Copy-Item -LiteralPath '${sharedUpdateMetadata.replaceAll("'", "''")}' -Destination $updateMetadata -Force
    Copy-Item -LiteralPath '${sharedUpdateBlockmap.replaceAll("'", "''")}' -Destination $updateBlockmap -Force
    Copy-Item -LiteralPath '${sharedUpdateFeedServer.replaceAll("'", "''")}' -Destination $updateFeedScript -Force
    if ((Get-FileHash -LiteralPath $updateInstaller -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${updateInstallerSha256 ?? ''}') {
      throw 'update_installer_source_hash_mismatch'
    }
    if ((Get-FileHash -LiteralPath $updateMetadata -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${updateMetadataSha256 ?? ''}') {
      throw 'update_metadata_source_hash_mismatch'
    }
    if ((Get-FileHash -LiteralPath $updateBlockmap -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${updateBlockmapSha256 ?? ''}') {
      throw 'update_blockmap_source_hash_mismatch'
    }
    Assert-Signed $updateInstaller

    $feedReady = Join-Path $work 'update-feed-ready.json'
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $updateFeedProcess = Start-Process -FilePath $node -ArgumentList @(
      $updateFeedScript,
      $updateFeed,
      [string]$updateFeedPort,
      $feedReady
    ) -PassThru -WindowStyle Hidden
    Wait-Until { Test-Path -LiteralPath $feedReady } 15 'update feed ready'
    $download = Join-Path $work 'update-download'
    New-Item -ItemType Directory -Path $download -Force | Out-Null
    $downloadedMetadata = Join-Path $download 'latest.yml'
    $downloadedInstaller = Join-Path $download '${path.basename(windowsTestUpdateInstaller)}'
    $downloadedBlockmap = Join-Path $download '${path.basename(windowsTestUpdateBlockmap)}'
    $feedBase = 'http://127.0.0.1:' + $updateFeedPort
    Invoke-WebRequest -UseBasicParsing -Uri ($feedBase + '/latest.yml') -OutFile $downloadedMetadata
    if ((Get-FileHash -LiteralPath $downloadedMetadata -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${updateMetadataSha256 ?? ''}') {
      throw 'downloaded_update_metadata_hash_mismatch'
    }
    $metadataText = Get-Content -LiteralPath $downloadedMetadata -Raw
    $metadataVersion = [regex]::Match($metadataText, '(?m)^version:\s*([^\r\n]+)$').Groups[1].Value.Trim()
    $metadataPath = [regex]::Match($metadataText, '(?m)^path:\s*([^\r\n]+)$').Groups[1].Value.Trim()
    $metadataSha512 = [regex]::Match($metadataText, '(?m)^sha512:\s*([^\r\n]+)$').Groups[1].Value.Trim()
    if ($metadataVersion -ne '${updateVersion ?? ''}') { throw 'update_feed_version_mismatch' }
    if ($metadataPath -ne '${path.basename(windowsTestUpdateInstaller)}') { throw 'update_feed_path_mismatch' }
    if (-not $metadataSha512) { throw 'update_feed_sha512_missing' }
    Invoke-WebRequest -UseBasicParsing -Uri ($feedBase + '/' + $metadataPath) -OutFile $downloadedInstaller
    Invoke-WebRequest -UseBasicParsing -Uri ($feedBase + '/${path.basename(windowsTestUpdateBlockmap)}') -OutFile $downloadedBlockmap
    if ((Get-FileHash -LiteralPath $downloadedInstaller -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${updateInstallerSha256 ?? ''}') {
      throw 'downloaded_update_installer_hash_mismatch'
    }
    if ((Get-FileHash -LiteralPath $downloadedBlockmap -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${updateBlockmapSha256 ?? ''}') {
      throw 'downloaded_update_blockmap_hash_mismatch'
    }
    if ((Get-Sha512Base64 $downloadedInstaller) -ne $metadataSha512) {
      throw 'downloaded_update_installer_feed_sha512_mismatch'
    }
    Assert-Signed $downloadedInstaller
    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:update-feed-verified'

    $installedAppVersion = Get-AppVersion $app
    if ($installedAppVersion -ne '${installedVersion ?? ''}') {
      throw "installed_old_version_mismatch:$installedAppVersion"
    }
    $oldApplication = Start-Process -FilePath $app -ArgumentList '--no-sandbox' -PassThru
    Start-Sleep -Seconds 3
    $oldApplication.Refresh()
    if ($oldApplication.HasExited) { throw 'old_version_did_not_start' }
    $oldPid = $oldApplication.Id
    Stop-Process -Id $oldPid -Force
    Wait-ProcessesStopped 15 'old version exit'
    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:update-install'
    $update = Start-Process -FilePath $downloadedInstaller -ArgumentList @('/S', '--updated', '--force-run') -PassThru
    if (-not $update.WaitForExit(120000)) {
      Stop-Process -Id $update.Id -Force -ErrorAction SilentlyContinue
      throw 'update_installer_process_timeout'
    }
    if ($update.ExitCode -ne 0) { throw "update_installer_exit:$($update.ExitCode)" }
    Wait-Until { (Test-Path $app) -and ((Get-AppVersion $app) -eq '${updateVersion ?? ''}') } 30 'updated app version'
    Wait-Until { @(Get-Process Pressay -ErrorAction SilentlyContinue).Count -gt 0 } 30 'updated app restart'
    $newPids = @(Get-Process Pressay -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if ($newPids -contains $oldPid) { throw 'updated_app_reused_old_pid' }
    Get-ChildItem -LiteralPath $installDir -Recurse -File |
      Where-Object { $_.Extension -in @('.exe', '.dll') } |
      ForEach-Object { Assert-Signed $_.FullName }
    $updatedSelfTest = & $helper '--self-test-keyboard' | ConvertFrom-Json
    if ($updatedSelfTest.result.passed -ne $true) { throw 'updated_helper_self_test_failed' }
    Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:update-restarted'
    Stop-PressayProcesses
    Wait-ProcessesStopped 15 'updated processes stopped'
  }

  if (-not (Test-Path $desktopShortcut) -or -not (Test-Path $startShortcut)) {
    throw 'installer_shortcuts_missing'
  }

  $uninstaller = Get-ChildItem -LiteralPath $installDir -Filter 'Uninstall*.exe' | Select-Object -First 1
  if ($null -eq $uninstaller) { throw 'uninstaller_missing' }
  Assert-Signed $uninstaller.FullName
  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:uninstall'
  $uninstall = Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -PassThru
  Wait-Until { -not (Test-Path $installDir) } 60 'uninstall cleanup'
  if (-not $uninstall.HasExited) {
    if (-not $uninstall.WaitForExit(10000)) {
      Stop-Process -Id $uninstall.Id -Force -ErrorAction SilentlyContinue
      throw 'uninstaller_process_timeout'
    }
  }
  if ($uninstall.ExitCode -ne 0) { throw "uninstaller_exit:$($uninstall.ExitCode)" }
  # NSIS will first copy the uninstaller to TEMP, and then the sub-process will complete the shell registration cleanup.
  # The exit status of the original process and installation directory does not converge to the desktop state. Just wait for it to actually disappear, without attempting to delete it on the spot.
  Wait-Until {
    -not (Test-Path $desktopShortcut) -and -not (Test-Path $startShortcut)
  } 30 'uninstall shortcut cleanup'
  Wait-Until {
    @(Get-PressayUninstallEntries).Count -eq 0
  } 30 'uninstall registry entry cleanup'
  Wait-Until {
    -not (Test-Path $protocolRegistryPath)
  } 30 'uninstall protocol cleanup'
  if (Test-Path $desktopShortcut) { throw 'desktop_shortcut_residue' }
  if (Test-Path $startShortcut) { throw 'start_menu_shortcut_residue' }
  if (@(Get-PressayUninstallEntries).Count -ne 0) { throw 'uninstall_registry_residue' }
  if (Test-Path $protocolRegistryPath) { throw 'protocol_registry_residue' }

  Write-Stage 'PRESSAY_WINDOWS_PACKAGE_OK'
} catch {
  Write-Stage ('PRESSAY_WINDOWS_PACKAGE_ERROR:' + $_.Exception.Message)
  throw
} finally {
  $ownedInstallAttempt = Test-Path -LiteralPath $installAttemptMarker
  if ($null -ne $updateFeedProcess -and -not $updateFeedProcess.HasExited) {
    Stop-Process -Id $updateFeedProcess.Id -Force -ErrorAction SilentlyContinue
  }
  Stop-PressayProcesses
  if ($ownedInstallAttempt -and (Test-Path $installDir)) {
    $cleanupUninstaller = Get-ChildItem -LiteralPath $installDir -Filter 'Uninstall*.exe' -ErrorAction SilentlyContinue |
      Select-Object -First 1
    if ($null -ne $cleanupUninstaller) {
      $cleanup = Start-Process -FilePath $cleanupUninstaller.FullName -ArgumentList '/S' -PassThru -ErrorAction SilentlyContinue
      if ($null -ne $cleanup) { $null = $cleanup.WaitForExit(60000) }
    }
    Remove-Item -LiteralPath $installDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($ownedInstallAttempt) {
    Remove-Item -LiteralPath $desktopShortcut,$startShortcut -Force -ErrorAction SilentlyContinue
    Get-PressayUninstallEntries |
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  }

  if (Test-Path -LiteralPath $productDataBackup) {
    Remove-Item -LiteralPath $productData -Recurse -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $productDataBackup -Destination $productData -Force
  } elseif (Test-Path -LiteralPath $productDataBackupMarker) {
    if (-not (Test-Path -LiteralPath $productData)) { throw 'preexisting_product_data_lost' }
  } elseif ($ownedInstallAttempt) {
    Remove-Item -LiteralPath $productData -Recurse -Force -ErrorAction SilentlyContinue
  }

  if (Test-Path -LiteralPath $protocolBackupMarker) {
    if (-not (Test-Path -LiteralPath $protocolBackup)) { throw 'protocol_registry_backup_lost' }
    Remove-Item -LiteralPath $protocolRegistryPath -Recurse -Force -ErrorAction SilentlyContinue
    & reg.exe import $protocolBackup | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'protocol_registry_restore_failed' }
  } elseif ($ownedInstallAttempt) {
    Remove-Item -LiteralPath $protocolRegistryPath -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($testSigning -and $certificateThumbprint.Length -eq 40) {
    foreach ($store in @('My', 'Root', 'TrustedPublisher')) {
      $certificatePath = "Cert:\CurrentUser\$store\" + $certificateThumbprint
      if (Test-Path -LiteralPath $certificatePath) {
        if ((Get-Item -LiteralPath $certificatePath).HasPrivateKey) {
          Remove-Item -LiteralPath $certificatePath -DeleteKey -Force -ErrorAction SilentlyContinue
        } else {
          Remove-Item -LiteralPath $certificatePath -Force -ErrorAction SilentlyContinue
        }
      }
    }
  }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
`;
}

async function validateProbeScript() {
  const session = await openWindowsHost();
  try {
    const staging = session.createStaging('pressay-windows-probe-syntax');
    try {
      const probeId = randomUUID().replaceAll('-', '');
      const probeScriptName = `probe-${probeId}.ps1`;
      // PowerShell will still parse the entire file before executing exit; thus, using the same generator for pure syntax access control.
      // Will not copy the installer or modify the executor.
      writeFileSync(
        staging.hostPath(probeScriptName),
        `\uFEFFexit 0\r\n${packageProbeScript({
          sharedInstaller: 'C:\\missing-installer.exe',
          sharedX64PayloadArchive: 'C:\\missing-x64.zip',
          sharedUpdateInstaller: 'C:\\missing-update.exe',
          sharedUpdateMetadata: 'C:\\missing-latest.yml',
          sharedUpdateBlockmap: 'C:\\missing-update.exe.blockmap',
          sharedUpdateFeedServer: 'C:\\missing-feed-server.mjs',
          usesTestSigning: true,
          certificateThumbprint: '0'.repeat(40),
          certificateSubjectName: 'Pressay Offline Test Signing syntaxcheck',
          x64PayloadSha256: '0'.repeat(64),
          updateVersion: '0.8.1',
          updateInstallerSha256: '0'.repeat(64),
          updateMetadataSha256: '0'.repeat(64),
          updateBlockmapSha256: '0'.repeat(64),
          installedVersion: '0.8.0',
          probeId,
        })}`,
        'utf8',
      );
      await staging.push();
      const result = await session.powershellFile(staging.guestPath(probeScriptName), {
        timeoutMs: 60_000,
      });
      if (result.status !== 0 || result.timedOut) {
        throw new Error(`Windows 安装器执行机脚本语法失败：${result.output}`);
      }
    } finally {
      await staging.remove();
    }
  } finally {
    await session.close();
  }
}

async function terminateTimedOutGuestProbe(session, progress, probeId) {
  const pid = /PRESSAY_WINDOWS_PACKAGE_PID:(\d+)/u.exec(progress)?.[1];
  const script = windowsPackageTimeoutRecoveryScript({ probeId, pid: pid ?? null });
  const result = await session.powershell(script, { timeoutMs: 60_000 });
  const output = result.output;
  if (output) process.stdout.write(`${output}\n`);
  if (result.status !== 0 || !output.includes('PRESSAY_WINDOWS_PACKAGE_TIMEOUT_RECOVERED')) {
    throw new Error(
      `Windows 超时收尸未能恢复本轮用户状态；备份保留在执行机 TEMP/${windowsPackageProbeOwnership(probeId).workDirectoryName}：${output}`,
    );
  }
}

async function readGuestProgress(session, probeId) {
  const script = String.raw`
$path = Join-Path $env:TEMP 'pressay-package-probe-progress-${probeId}.log'
if (Test-Path -LiteralPath $path) { Get-Content -LiteralPath $path -Raw }
`;
  const result = await session.powershell(script, { timeoutMs: 60_000 });
  return result.status === 0 ? result.stdout.trim() : '';
}

async function removeGuestProgress(session, probeId) {
  const script = String.raw`
Remove-Item -LiteralPath (Join-Path $env:TEMP 'pressay-package-probe-progress-${probeId}.log') -Force -ErrorAction SilentlyContinue
`;
  await session.powershell(script, { timeoutMs: 60_000 });
}
