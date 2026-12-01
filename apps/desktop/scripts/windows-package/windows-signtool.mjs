import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

import { powerShellQuote } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';

const require = createRequire(import.meta.url);
const HOST_SIGNTOOL_MARKER = 'PRESSAY_SIGNTOOL:';
const HOST_SIGNTOOL_MISSING = 'PRESSAY_SIGNTOOL_MISSING';
const discoveredByLabel = new Map();

/**
 * There are only two sources for the Windows signtool, which are mechanically selected in order:
 * Built-in executor (signtool.exe on the PATH, or the latest version matching the executor architecture in Windows Kits 10);
 *    Use it directly for signing and verification. The temporary storage area for this round only holds documents pending signing.
 * 2. electron-builder's own toolchain: Download winCodeSign as needed and provide `windows-10/x64/signtool.exe`.
 *    Available on cold machines; the entire directory is executed with the temporary storage.
 * The cache directory that is actually present during scanning is not included in it – this will only result in an ENOENT failure on a new machine.
 */
export function hostSignToolDiscoveryScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$found = (Get-Command signtool.exe -ErrorAction SilentlyContinue).Source',
    'if (-not $found) {',
    "  $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { @('arm64', 'x64') } else { @('x64') }",
    "  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\\10\\bin'",
    '  if (Test-Path -LiteralPath $kits) {',
    '    $versions = Get-ChildItem -LiteralPath $kits -Directory |',
    "      Where-Object { $_.Name -match '^10\\.' } |",
    '      Sort-Object { [version]$_.Name } -Descending',
    '    foreach ($version in $versions) {',
    '      foreach ($candidateArchitecture in $architecture) {',
    "        $candidate = Join-Path $version.FullName (Join-Path $candidateArchitecture 'signtool.exe')",
    '        if (-not $found -and (Test-Path -LiteralPath $candidate)) { $found = $candidate }',
    '      }',
    '    }',
    '  }',
    '}',
    `if ($found) { Write-Output ('${HOST_SIGNTOOL_MARKER}' + $found) } else { Write-Output '${HOST_SIGNTOOL_MISSING}' }`,
  ].join('\n');
}

export function parseHostSignTool(output) {
  const line = String(output)
    .split(/\r?\n/u)
    .map((candidate) => candidate.trim())
    .find(
      (candidate) =>
        candidate.startsWith(HOST_SIGNTOOL_MARKER) || candidate === HOST_SIGNTOOL_MISSING,
    );
  if (!line) throw new Error(`执行机 signtool 探测没有返回标记：${String(output).trim()}`);
  if (line === HOST_SIGNTOOL_MISSING) return null;
  const found = line.slice(HOST_SIGNTOOL_MARKER.length).trim();
  if (!/^[A-Za-z]:\\.+signtool\.exe$/iu.test(found)) {
    throw new Error(`执行机 signtool 路径无效：${found}`);
  }
  return found;
}

/** Each execution environment is detected only once; within the same process, the electron-builder will call sign for dozens of PEs one by one. */
export async function discoverHostSignTool(session) {
  if (!discoveredByLabel.has(session.label)) {
    const result = await session.run(hostSignToolDiscoveryScript(), {
      label: '执行机 signtool 探测',
      timeoutMs: 60_000,
    });
    discoveredByLabel.set(session.label, parseHostSignTool(result.stdout));
  }
  return discoveredByLabel.get(session.label);
}

/**
 * On the Windows host, select signtool: The sequence is the same as the execution machine detection—PATH, Windows Kits 10, and the latest version of the same architecture.
 * Didn't use the version downloaded with electron-builder. This process only detects once.
 */
let localSignTool = null;
export async function resolveLocalSignTool(packager = null) {
  if (process.platform !== 'win32') throw new Error('本机 signtool 只在 Windows 上解析');
  if (!localSignTool) {
    const output = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        hostSignToolDiscoveryScript(),
      ],
      { encoding: 'utf8' },
    );
    localSignTool = parseHostSignTool(output) ?? (await resolveBundledSignTool(packager)).signTool;
  }
  return localSignTool;
}

export async function resolveBundledSignTool(packager = null) {
  let toolInfo = null;
  const manager = packager?.signingManager ? await packager.signingManager.value : null;
  if (manager && typeof manager.getToolPath === 'function') {
    toolInfo = await manager.getToolPath(true);
  } else {
    const electronBuilderRequire = createRequire(require.resolve('electron-builder/package.json'));
    const { getSignToolPath } = electronBuilderRequire('app-builder-lib/out/toolsets/windows');
    toolInfo = await getSignToolPath(null, true);
  }
  const signTool = toolInfo?.path;
  if (typeof signTool !== 'string' || !signTool.toLowerCase().endsWith('signtool.exe')) {
    throw new Error(`electron-builder 没有给出 Windows signtool.exe：${String(signTool)}`);
  }
  // The DLL in the same directory as signtool.exe is its runtime dependency; the entire directory is executed together with the executable.
  return Object.freeze({ signTool, directory: path.dirname(signTool) });
}

/**
 * Selected signtool for this round: Direct reference from the executor; otherwise, provide the local directory to be pushed along with the temporary storage.
 * The returned `setupLines` is placed within the try block of the executor script (where $work has been established). After execution, `$tool` can be used.
 */
export async function selectWindowsSignTool(session, packager = null) {
  const hostSignTool = await discoverHostSignTool(session);
  if (hostSignTool) {
    return Object.freeze({
      source: 'host',
      hostSignTool,
      bundledDirectory: null,
      setupLines: (_stagedToolDirectory) => [`$tool = ${powerShellQuote(hostSignTool)}`],
    });
  }
  const bundled = await resolveBundledSignTool(packager);
  return Object.freeze({
    source: 'bundled',
    hostSignTool: null,
    bundledDirectory: bundled.directory,
    setupLines: (stagedToolDirectory) => [
      `Copy-Item -LiteralPath ${powerShellQuote(stagedToolDirectory)} -Destination (Join-Path $work 'tool') -Recurse -Force`,
      "$tool = Join-Path $work 'tool\\signtool.exe'",
    ],
  });
}
