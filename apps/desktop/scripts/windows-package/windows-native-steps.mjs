import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import {
  nativeWindowsNodePowerShell,
  withUtf8Console,
} from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timeBuildPhase } from '../build-timing.mjs';

/**
 * Common steps for building the execution machine: offline access control (windows-native-build.mjs) and official release (windows-release-build.mjs)
 * Build the same set of source code before packaging, using different configurations and certificates for packaging itself.
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const workspacePackageManager = require(path.resolve(appRoot, '../../package.json')).packageManager;
const pnpmVersion = /^pnpm@([^+]+)(?:\+.*)?$/u.exec(workspacePackageManager)?.[1];
if (!pnpmVersion) throw new Error('Windows 打包缺少 workspace pnpm 声明');

/** electron-builder runs via Node CLI: Node 24 without a shell startup will report EINVAL with `.cmd`. */
export const electronBuilderCli = require.resolve('electron-builder/out/cli/cli.js');
// The exports of vite do not expose the bin subpath. The root of the package is located through package.json, and then the CLI is retrieved.
const viteCli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');

export function buildWindowsSources() {
  step('版本校验', ['scripts/verify-package-version.mjs']);
  step('发行文案校验', ['scripts/localization/check-localizations.mjs', '--release']);
  rmSync(path.join(desktopArtifacts, 'dist'), { recursive: true, force: true });
  // Both x64 and ARM64 helper libraries are distributed with Universal NSIS. Both native dotnet architectures require compilation.
  step('录音编码库', ['scripts/native-build/build-recording-codec.mjs']);
  step('原生 helper', ['scripts/native-build/build-native-helper.mjs', '--windows']);
  step('渲染与主进程构建', [viteCli, 'build']);
  step('正式 Profile 产物校验', ['scripts/verify-production-profile-artifact.mjs']);
}

/**
 * Environment of the electron-builder sub-process.
 * The bare Node CLI does not inherit the pnpm command line parameters and must be projected from the product workspace manifest to avoid npm traversing the virtual dependency tree.
 * It will convert ARM64 PE to an embedded 7z format with ARM64 BCJ filtering by default. However, the current Nsis7z plugin in NSIS cannot decode this filter.
 *   Silent installation of EXE/DLLs; universal BCJ compatible with x64, ARM64 PE, and built-in decompression plugins in the installer.
 * It looks for `pwsh.exe` first when enumerating the certificate store: WindowsApps aliases in Store version PowerShell are suspended in non-interactive sessions.
 *   Search failed and was swallowed up, resulting in cscInfo being empty. Remove these execution aliases to restore the system to powershell.exe.
 */
export function windowsBuilderEnvironment(environment) {
  const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === 'path') ?? 'Path';
  const metadataKeys = new Set(['npm_config_user_agent', 'pnpm_config_verify_deps_before_run']);
  return {
    ...Object.fromEntries(
      Object.entries(environment).filter(([key]) => !metadataKeys.has(key.toLowerCase())),
    ),
    npm_config_user_agent: `pnpm/${pnpmVersion}`,
    // The parent runner has been explicitly frozen; the collector's workspace detection cannot be reinstalled separately.
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'false',
    [pathKey]: withoutWindowsAppsAliases(environment[pathKey] ?? ''),
    ELECTRON_BUILDER_7Z_FILTER: 'BCJ',
  };
}

export function withoutWindowsAppsAliases(pathValue) {
  return pathValue
    .split(';')
    .filter((entry) => entry && !/\\Microsoft\\WindowsApps(?:\\|$)/iu.test(entry.trim()))
    .join(';');
}

export function step(label, args) {
  process.stdout.write(`[pressay] Windows 本机构建：${label}\n`);
  timeBuildPhase(`windows:sources:${label}`, () =>
    execFileSync(process.execPath, args, { cwd: appRoot, stdio: 'inherit' }),
  );
}

/** Recomputation uses the native architecture Node, and the source code tools continue to use the runtime that has been installed on their respective systems. */
export function resolveWindowsBuilderNode() {
  if (process.platform !== 'win32') throw new Error('Windows 打包 Node 只在执行机解析');
  const output = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      withUtf8Console(nativeWindowsNodePowerShell()),
    ],
    { encoding: 'utf8' },
  );
  const proof = JSON.parse(/DF_WINDOWS_NATIVE_NODE:(\{.*\})/u.exec(output)?.[1] ?? 'null');
  if (!proof?.executable || !proof.sha256) throw new Error('Windows 原生 Node 证明缺失');
  return proof.executable;
}
