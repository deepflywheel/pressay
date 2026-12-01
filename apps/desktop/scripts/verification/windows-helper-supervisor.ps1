param([Parameter(Mandatory = $true)][string]$Root)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-clipboard-guard.ps1')

# Even the regression fixtures are guarded, preserving the real user's clipboard.
$testCode = Invoke-ClipboardGuardedProcess -TimeoutMs 60000 -Executable 'powershell.exe' -Arguments (
  '-NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "' +
  (Join-Path $Root 'tests\host\windows\clipboard-guard.test.ps1') + '"'
)
if ($testCode -ne 0) { throw 'Clipboard cleanup regression failed.' }
$node = (Get-Command node.exe -ErrorAction Stop).Source
$osArchitecture = (Get-CimInstance Win32_OperatingSystem).OSArchitecture
if ($osArchitecture -match 'ARM') { $env:PRESSAY_WINDOWS_NATIVE_ARM64 = '1' }
$code = Invoke-ClipboardGuardedProcess -Executable $node -Arguments (
  '"' + (Join-Path $Root 'scripts\verification\windows-helper-probe.mjs') + '" "' +
  (Join-Path $Root 'native\windows-helper') + '"'
)
exit $code
