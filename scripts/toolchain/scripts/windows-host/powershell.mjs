import { selectNativeWindowsNode } from './node-runtime.mjs';
import path from 'node:path';

/**
 * Pure functions for PowerShell invocation patterns and executor path; both drivers share, without any process invocation.
 */
export const POWERSHELL_EXECUTABLE = 'powershell.exe';
/**
 * The x64 CSP/KSP of SimplySign can only be loaded by x86/x64 processes; native PowerShell cannot be installed on ARM64 Windows.
 * x86 PowerShell is available on both x64 and ARM64 Windows systems (apps/desktop/scripts/windows-package/windows-signing-preflight.mjs).
 */
export const POWERSHELL_X86_EXECUTABLE =
  'C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe';
export const POWERSHELL_BASE_ARGS = Object.freeze([
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
]);
/**
 * The maximum length of the command line in cmd.exe is 8191 characters; the remote default shell may be cmd.
 * The base64 encoding of the inline script exceeds this security limit, so it is temporarily stored in the cache and then executed using the -File option.
 */
export const POWERSHELL_INLINE_LIMIT = 6000;

/** When the remote default shell is unknown, only these characters do not require escaping in both cmd and PowerShell. */
const SHELL_NEUTRAL_TOKEN = /^[A-Za-z0-9_.:\\/+=-]+$/u;

export function isShellNeutralToken(value) {
  return typeof value === 'string' && value.length > 0 && SHELL_NEUTRAL_TOKEN.test(value);
}

export function assertShellNeutralTokens(tokens) {
  for (const token of tokens) {
    if (!isShellNeutralToken(token)) {
      throw new Error(`命令片段含远程 shell 无法中立传递的字符：${JSON.stringify(token)}`);
    }
  }
  return tokens;
}

export function utf8ConsolePrelude() {
  // The non-terminating error simply continues to run, and the successful markers are still displayed—it is necessary to implement a fail-closed mechanism, and the script can override this when it needs to be relaxed.
  // The progress records in the console-less SSH session will be serialized into CLIXML and sent to the stderr. Please close it first.
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '',
  ].join('\n');
}

/** When using Chinese Windows, the OEM code page may convert non-ASCII outputs into garbled text; therefore, UTF-8 is applied to each script section first. */
export function withUtf8Console(script) {
  return `${utf8ConsolePrelude()}${script}`;
}

export function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function powerShellQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function inlinePowerShellArgs(script) {
  return [...POWERSHELL_BASE_ARGS, '-EncodedCommand', encodePowerShell(script)];
}

export function filePowerShellArgs(guestScriptPath) {
  return [...POWERSHELL_BASE_ARGS, '-File', guestScriptPath];
}

/** Execution machine path concatenation: Only relative segments are accepted. `..` will invalidate the buffer boundary. */
export function windowsJoin(root, ...segments) {
  const parts = segments
    .flatMap((segment) => String(segment).split(/[\\/]+/u))
    .filter((part) => part !== '');
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new Error(`执行机路径片段不得含 . 或 ..：${segments.join('/')}`);
    }
  }
  const base = root.replace(/[\\/]+$/u, '');
  return parts.length === 0 ? base : `${base}\\${parts.join('\\')}`;
}

/** SCP and SFTP only recognize Windows absolute paths in alphanumeric format. */
export function scpPath(windowsPath) {
  return windowsPath.replaceAll('\\', '/');
}

/** UTF-8 BOM: PowerShell 5.1 will break the Chinese characters in .ps1 scripts without a BOM character when reading them in ANSI mode. */
export function powerShellFileSource(script) {
  return `\uFEFF${script}`;
}

export function relativeSegments(relative) {
  return String(relative)
    .split(/[\\/]+/u)
    .filter((part) => part !== '');
}

export function hostRelativePath(relative) {
  return path.join(...relativeSegments(relative));
}

/**
 * Executor dependency probe. The version of pnpm is read from a temporary directory containing only a declaration of the repository `packageManager`:
 * PNPM will switch to the version specified in the declaration, so the version that the repository actually uses is what is read, not the version that the executor happens to have installed.
 * The installed version is denoted as pnpmInstalledVersion, used solely for diagnostic purposes.
 */
export function windowsHostDependencyPowerShell({ packageManager }) {
  if (!/^pnpm@[0-9][^\s'"]*$/u.test(String(packageManager))) {
    throw new Error(`packageManager 声明无法安全嵌入探针：${String(packageManager)}`);
  }
  return String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if ($PSVersionTable.PSVersion.Major -ne 5) { throw ('powershell_version:' + $PSVersionTable.PSVersion) }
$node = (Get-Command node.exe -ErrorAction Stop).Source
${nativeWindowsNodePowerShell()}
# Only search for executable programs by name, not fixate on .cmd: The pnpm installed by scoop is pnpm.exe, and there may be other entries in the PATH.
# The pnpm.cmd wrapper left by msys2 (no output), forcing the .cmd file to be null objects.
# When there are multiple executable programs with the same name, Get-Command will return all of them, and only the first one will be selected according to the PATH order.
$pnpm = (Get-Command pnpm -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$git = (Get-Command git.exe -ErrorAction Stop).Source
$dotnet = @(
  (Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'),
  (Join-Path $env:LOCALAPPDATA 'Microsoft\dotnet\dotnet.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $dotnet) { throw 'dotnet_sdk_missing' }
$dotnetSdks = @(& $dotnet --list-sdks)
if ($LASTEXITCODE -ne 0) { throw ('dotnet_list_sdks_exit:' + $LASTEXITCODE) }
$dotnet8Sdks = @($dotnetSdks | Where-Object { $_ -match '^([0-9]+)\.[0-9]+\.[0-9]+\s+\[' -and [int]$Matches[1] -ge 8 })
if ($dotnet8Sdks.Count -eq 0) { throw ('dotnet_sdk_8_or_newer_missing:' + ($dotnetSdks -join ',')) }
$pnpmProbeDir = Join-Path $env:TEMP ('df-preflight-pnpm-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $pnpmProbeDir | Out-Null
try {
  Push-Location $env:TEMP
  try { $pnpmInstalledVersion = (& $pnpm --version) } finally { Pop-Location }
  Set-Content -LiteralPath (Join-Path $pnpmProbeDir 'package.json') -Value '{"packageManager":"${packageManager}"}' -Encoding ascii
  Push-Location $pnpmProbeDir
  try { $pnpmVersion = (& $pnpm --version) } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw ('pnpm_version_exit:' + $LASTEXITCODE + ':' + $pnpmVersion) }
} finally {
  Remove-Item -LiteralPath $pnpmProbeDir -Recurse -Force -ErrorAction SilentlyContinue
}
$proof = [ordered]@{
  architecture = (Get-CimInstance Win32_OperatingSystem).OSArchitecture
  nodeVersion = (& $node --version)
  nativeNode = $DF_NativeNodeProof
  pnpmVersion = $pnpmVersion
  pnpmInstalledVersion = $pnpmInstalledVersion
  gitVersion = (& $git --version)
  dotnetPath = $dotnet
  dotnet8Sdks = $dotnet8Sdks
}
Write-Output ('DF_WINDOWS_PREFLIGHT_OK:' + ($proof | ConvertTo-Json -Compress))
`;
}

/** Choose not to modify the global PATH; both the general pre-check and packager use this script and the same proof. */
export function nativeWindowsNodePowerShell() {
  const select = `process.stdout.write(JSON.stringify((${selectNativeWindowsNode.toString()})({
    hostArchitecture:process.argv[1],
    nodeArchitecture:process.arch,executable:process.execPath,localAppData:process.env.LOCALAPPDATA})))`;
  return [
    '$DF_PathNode = (Get-Command node.exe -ErrorAction Stop).Source',
    '$DF_HostArchitecture = (Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture',
    `$DF_NodeSelectionJson = (& $DF_PathNode -e ${powerShellQuote(select)} $DF_HostArchitecture)`,
    "if ($LASTEXITCODE -ne 0) { throw 'native_node_selection_failed' }",
    '$DF_NodeSelection = $DF_NodeSelectionJson | ConvertFrom-Json',
    '$DF_NodePath = $DF_NodeSelection.executable',
    "if (-not (Test-Path -LiteralPath $DF_NodePath -PathType Leaf)) { throw ('native_node_missing:' + $DF_NodePath) }",
    `$DF_NativeNodeJson = (& $DF_NodePath -p 'JSON.stringify({executable:process.execPath,architecture:process.arch,version:process.version})')`,
    "if ($LASTEXITCODE -ne 0) { throw 'native_node_probe_failed' }",
    '$DF_NativeNodeProof = $DF_NativeNodeJson | ConvertFrom-Json',
    "if ($DF_NativeNodeProof.architecture -ne $DF_NodeSelection.architecture) { throw 'native_node_architecture_mismatch' }",
    '$DF_PathNodeVersion = (& $DF_PathNode --version)',
    "if ($LASTEXITCODE -ne 0) { throw 'path_node_probe_failed' }",
    "if ($DF_NativeNodeProof.version.Split('.')[0] -ne $DF_PathNodeVersion.Split('.')[0]) { throw 'native_node_version_mismatch' }",
    '$DF_NativeNodeProof | Add-Member -NotePropertyName sha256 -NotePropertyValue ((Get-FileHash -LiteralPath $DF_NodePath -Algorithm SHA256).Hash.ToLower())',
    "Write-Output ('DF_WINDOWS_NATIVE_NODE:' + ($DF_NativeNodeProof | ConvertTo-Json -Compress))",
  ].join('\n');
}
