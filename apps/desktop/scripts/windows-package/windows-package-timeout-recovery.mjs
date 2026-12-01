const PROBE_ID = /^[a-f0-9]{32}$/u;

export function windowsPackageProbeOwnership(probeId) {
  if (!PROBE_ID.test(probeId)) throw new Error('Windows package probe id 无效');
  return {
    workDirectoryName: `pressay-package-probe-${probeId}`,
    progressLogName: `pressay-package-probe-progress-${probeId}.log`,
  };
}

/**
 * Passenger aircraft collects debris after the host times out. This script only recognizes the probeId/PID of this round and the work within this round.
 * Ownership marker; Restoring the APPDATA/Protocol is a prerequisite for deleting work. If the restoration fails, the backup will be retained.
 */
export function windowsPackageTimeoutRecoveryScript({ probeId, pid }) {
  const { workDirectoryName, progressLogName } = windowsPackageProbeOwnership(probeId);
  if (pid !== null && !/^\d+$/u.test(pid)) throw new Error('Windows package probe PID 无效');
  return String.raw`
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:TEMP '${workDirectoryName}'
$progressLog = Join-Path $env:TEMP '${progressLogName}'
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
$uninstallRegistryRoot = 'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$cleanupSucceeded = $false
try {
  ${pid ? `& taskkill.exe /PID ${pid} /T /F | Out-Null` : ''}
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*probe-${probeId}.ps1*' } |
    ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }

  if (Test-Path -LiteralPath $installAttemptMarker) {
    Get-Process Pressay,pressay-windows-helper -ErrorAction SilentlyContinue |
      Stop-Process -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $installDir) {
      $uninstaller = Get-ChildItem -LiteralPath $installDir -Filter 'Uninstall*.exe' -ErrorAction SilentlyContinue |
        Select-Object -First 1
      if ($null -ne $uninstaller) {
        $process = Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -PassThru -ErrorAction SilentlyContinue
        if ($null -ne $process -and -not $process.WaitForExit(30000)) {
          Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        }
      }
      Remove-Item -LiteralPath $installDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $desktopShortcut,$startShortcut -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $uninstallRegistryRoot) {
      Get-ChildItem -LiteralPath $uninstallRegistryRoot -ErrorAction SilentlyContinue |
        Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue).DisplayName -match '^Pressay( [0-9]|$)' } |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  if (Test-Path -LiteralPath $productDataBackup) {
    Remove-Item -LiteralPath $productData -Recurse -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $productDataBackup -Destination $productData -Force
  } elseif (Test-Path -LiteralPath $productDataBackupMarker) {
    if (-not (Test-Path -LiteralPath $productData)) { throw 'preexisting_product_data_lost' }
  } elseif (Test-Path -LiteralPath $installAttemptMarker) {
    Remove-Item -LiteralPath $productData -Recurse -Force -ErrorAction SilentlyContinue
  }

  if (Test-Path -LiteralPath $protocolBackupMarker) {
    if (-not (Test-Path -LiteralPath $protocolBackup)) { throw 'protocol_registry_backup_lost' }
    Remove-Item -LiteralPath $protocolRegistryPath -Recurse -Force -ErrorAction SilentlyContinue
    & reg.exe import $protocolBackup | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'protocol_registry_restore_failed' }
  } elseif (Test-Path -LiteralPath $installAttemptMarker) {
    Remove-Item -LiteralPath $protocolRegistryPath -Recurse -Force -ErrorAction SilentlyContinue
  }

  $cleanupSucceeded = $true
  Write-Output 'PRESSAY_WINDOWS_PACKAGE_TIMEOUT_RECOVERED'
} finally {
  if ($cleanupSucceeded) {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $progressLog -Force -ErrorAction SilentlyContinue
  }
}
`;
}
