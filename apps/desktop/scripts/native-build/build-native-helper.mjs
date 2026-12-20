#!/usr/bin/env node
import { desktopArtifacts } from '../desktop-artifacts.mjs';
/**
 * Compile the native code for the current platform.
 *
 * Directly call `swiftc` / `clang++`, without using SwiftPM/Xcode/node-gyp: Source files are few, and all dependencies are system frameworks.
 * Introducing a build system adds an additional point of failure for CI.
 *
 * There are two macOS products, both included in the package via electron-builder's extraResources, and kept outside of asar:
 * - `pressay-mac-helper`: Independent executable file, containing event tapping, AX, and injection.
 * - `pressay-panel-activation.node`: N-API module, its sole responsibility is to provide WindowServer for the capsule window
 *   "Prevent activation" marker; Compiled using the native Node header file, ABI is stable, and does not change with Electron versions.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { assertResourceLockContext } from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import {
  openWindowsHost,
  probeGuest,
} from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { powerShellQuote } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import { cacheNativeBuild } from './native-build-cache.mjs';

const windowsTarget = process.platform === 'win32' || process.argv.includes('--windows');
// The cache can probe dotnet before publish. First use of an isolated CLI
// home must never append that home's tools directory to the user's PATH.
if (windowsTarget) {
  process.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = '0';
  process.env.DOTNET_CLI_HOME ||= path.join(desktopArtifacts, 'windows-helper/dotnet');
}

if (await cacheNativeBuild('helper')) process.exit(0);

const builderPath = fileURLToPath(import.meta.url);
const appRoot = path.resolve(path.dirname(builderPath), '../..');
/** Consistent with the minimumSystemVersion of electron-builder. */
const MACOS_DEPLOYMENT_TARGET = '13.0';

if (windowsTarget) {
  const windowsArchitectures = process.argv.includes('--windows')
    ? ['x64', 'arm64']
    : [currentWindowsArchitecture()];
  await buildWindowsHelpers(windowsArchitectures);
  process.exit(0);
}

if (process.platform !== 'darwin') {
  console.log('[pressay] 当前平台没有原生 helper 构建目标，跳过。');
  process.exit(0);
}

const sourceDir = path.join(appRoot, 'native', 'mac-helper', 'Sources');
const outputDir = path.join(desktopArtifacts, 'native/mac-helper');
const outputFile = path.join(outputDir, 'pressay-mac-helper');

const sources = readdirSync(sourceDir)
  .filter((name) => name.endsWith('.swift'))
  .map((name) => path.join(sourceDir, name));

if (sources.length === 0) {
  console.error(`[pressay] ${sourceDir} 下没有 Swift 源文件。`);
  process.exit(1);
}

buildMacPanelActivation();

mkdirSync(outputDir, { recursive: true });

// swiftc only recognizes the last -target. Multiple architectures must be compiled separately before merging with lipo.
// Passing the -target twice will silently generate a single architecture binary, which is the most common mistake here.
const architectures = ['arm64', 'x86_64'];

try {
  const sliceFiles = architectures.map((arch) => {
    const sliceFile = path.join(outputDir, `pressay-mac-helper.${arch}`);
    execFileSync(
      'swiftc',
      [
        '-O',
        '-whole-module-optimization',
        '-target',
        `${arch}-apple-macosx${MACOS_DEPLOYMENT_TARGET}`,
        '-framework',
        'AppKit',
        '-framework',
        'AVFoundation',
        '-framework',
        'ApplicationServices',
        '-framework',
        'Carbon',
        '-framework',
        'CoreGraphics',
        ...sources,
        '-o',
        sliceFile,
      ],
      { stdio: 'inherit' },
    );
    return sliceFile;
  });

  execFileSync('lipo', ['-create', ...sliceFiles, '-output', outputFile], { stdio: 'inherit' });
  for (const sliceFile of sliceFiles) rmSync(sliceFile, { force: true });
} catch (error) {
  console.error('[pressay] 原生 helper 编译失败。');
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

// UnSigned binaries cannot request accessibility permissions under certain system policies. Therefore, an ad-hoc signature is applied here.
// During official distribution, the electron-builder will be re-signed with a developer certificate.
execFileSync('codesign', ['--force', '--sign', '-', outputFile], { stdio: 'inherit' });

console.log(`[pressay] 已构建原生 helper：${path.relative(appRoot, outputFile)}`);

/**
 * N-API module with the "Prevent Activation" tag for capsule window (native/mac-panel/panel-activation.mm).
 *
 * The header file is taken from the currently running Node (the official distribution comes with include/node). The generated file is in the .node format for the MH_BUNDLE mode.
 * Identical to the node-gyp output; both architectures are compiled into a universal format at once, consistent with the helper and application packages.
 */
function buildMacPanelActivation() {
  const source = path.join(appRoot, 'native', 'mac-panel', 'panel-activation.mm');
  const panelOutputDir = path.join(desktopArtifacts, 'native/mac-panel');
  const output = path.join(panelOutputDir, 'pressay-panel-activation.node');
  const nodeInclude = path.resolve(path.dirname(process.execPath), '..', 'include', 'node');
  if (!existsSync(path.join(nodeInclude, 'node_api.h'))) {
    console.error(
      `[pressay] 找不到 Node 头文件：${nodeInclude}/node_api.h；需要官方分发的 Node（含 include/node）。`,
    );
    process.exit(1);
  }
  mkdirSync(panelOutputDir, { recursive: true });
  try {
    execFileSync(
      'clang++',
      [
        '-x',
        'objective-c++',
        '-std=c++17',
        '-fno-objc-arc',
        '-O2',
        '-arch',
        'arm64',
        '-arch',
        'x86_64',
        `-mmacosx-version-min=${MACOS_DEPLOYMENT_TARGET}`,
        '-I',
        nodeInclude,
        '-bundle',
        '-Wl,-undefined,dynamic_lookup',
        '-framework',
        'AppKit',
        '-framework',
        'Foundation',
        source,
        '-o',
        output,
      ],
      { stdio: 'inherit' },
    );
    execFileSync('codesign', ['--force', '--sign', '-', output], { stdio: 'inherit' });
  } catch (error) {
    console.error('[pressay] panel-activation 模块编译失败。');
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  console.log(`[pressay] 已构建 panel-activation 模块：${path.relative(appRoot, output)}`);
}

function currentWindowsArchitecture() {
  if (process.arch === 'x64' || process.arch === 'arm64') return process.arch;
  throw new Error(`[pressay] 不支持当前 Windows 架构：${process.arch}`);
}

function dotnetPublishArguments(
  project,
  artifacts,
  runtime,
  output,
  config = path.resolve(appRoot, '../../scripts/development/cache/NuGet.Config'),
) {
  return [
    'publish',
    project,
    '--configuration',
    'Release',
    '--artifacts-path',
    artifacts,
    '--runtime',
    runtime,
    '--self-contained',
    'true',
    '--output',
    output,
    '-p:PublishSingleFile=true',
    '-p:EnableWindowsTargeting=true',
    `-p:RestoreConfigFile=${config}`,
  ];
}

async function buildWindowsHelpers(architectures) {
  if (process.platform !== 'win32')
    assertResourceLockContext(['windows-host', 'worktree'], path.resolve(appRoot, '../..'));
  const project = path.join(appRoot, 'native', 'windows-helper', 'Pressay.WindowsHelper.csproj');
  const windowsSources = readdirSync(path.dirname(project))
    .filter(
      (name) => name.endsWith('.cs') || name.endsWith('.csproj') || name.endsWith('.manifest'),
    )
    .map((name) => path.join(path.dirname(project), name));
  const windowsArtifacts = path.resolve(appRoot, '../../artifacts/desktop/windows-helper');
  // WindowsDesktop SDK is distributed along with the Windows SDK: The native platform is Windows, or DOTNET_EXE is explicitly specified for local build.
  // Otherwise, it is handed over to the local declared Windows execution environment (the verification rules).
  const useLocalDotnet = process.platform === 'win32' || Boolean(process.env['DOTNET_EXE']);
  const session = useLocalDotnet ? null : await openWindowsHost();
  try {
    for (const architecture of architectures) {
      const runtime = `win-${architecture}`;
      const windowsOutput = path.join(desktopArtifacts, 'native/windows-helper', runtime);
      const windowsBinary = path.join(windowsOutput, 'pressay-windows-helper.exe');

      mkdirSync(windowsOutput, { recursive: true });
      try {
        if (useLocalDotnet) {
          execFileSync(
            process.env['DOTNET_EXE'] ?? 'dotnet',
            dotnetPublishArguments(project, windowsArtifacts, runtime, windowsOutput),
            { stdio: 'inherit' },
          );
        } else {
          // A transport failure may leave the compiler running. Every attempt
          // gets fresh staging and only a successful publish is copied back.
          await probeGuest(() =>
            buildWindowsHelperOnHost(session, {
              project,
              windowsSources,
              runtime,
              windowsBinary,
            }),
          );
        }
      } catch (error) {
        console.error(
          '[pressay] Windows 原生 helper 编译失败。请安装 .NET 8 SDK，或用 DOTNET_EXE 指定 dotnet.exe。',
        );
        console.error(error instanceof Error ? error.message : error);
        throw error;
      }

      if (!existsSync(windowsBinary)) {
        console.error(`[pressay] Windows helper 构建完成但缺少 ${windowsBinary}`);
        process.exit(1);
      }
      console.log(`[pressay] 已构建原生 helper：${path.relative(appRoot, windowsBinary)}`);
    }
  } finally {
    if (session) await session.close();
  }
}

/**
 * Executor cannot see the repository: This dependency-free helper project is temporarily stored in the current staging area. After the executor performs local build, it will be available.
 * Only bring back the single-file product, without expanding the access range of the execution machine to the host for packaging purposes.
 */
async function buildWindowsHelperOnHost(
  session,
  { project, windowsSources, runtime, windowsBinary },
) {
  const staging = session.createStaging('pressay-windows-helper');
  try {
    mkdirSync(staging.hostPath('source'), { recursive: true });
    for (const source of windowsSources) {
      copyFileSync(source, staging.hostPath(`source/${path.basename(source)}`));
    }
    copyFileSync(
      path.resolve(appRoot, '../../scripts/development/cache/NuGet.Config'),
      staging.hostPath('source/NuGet.Config'),
    );
    await staging.push();
    const buildProject = staging.guestPath(`source/${path.basename(project)}`);
    const buildArtifacts = staging.guestPath('artifacts');
    const buildOutput = staging.guestPath(`output/${runtime}`);
    const quotedArgs = dotnetPublishArguments(
      buildProject,
      buildArtifacts,
      runtime,
      buildOutput,
      staging.guestPath('source/NuGet.Config'),
    )
      .map((value) => powerShellQuote(value))
      .join(', ');
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '$candidates = @(',
      "  (Join-Path $env:ProgramFiles 'dotnet\\dotnet.exe'),",
      "  (Join-Path $env:LOCALAPPDATA 'Microsoft\\dotnet\\dotnet.exe')",
      ')',
      '$dotnet = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1',
      "if (-not $dotnet) { throw '.NET 8 SDK 未安装' }",
      "$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = '0'",
      `$env:DOTNET_CLI_HOME = ${powerShellQuote(staging.guestPath('artifacts/dotnet'))}`,
      `$env:NUGET_PLUGINS_CACHE_PATH = ${powerShellQuote(staging.guestPath('artifacts/nuget-plugins'))}`,
      `& $dotnet @(${quotedArgs})`,
      'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
    ].join('\n');
    await session.run(script, {
      label: `dotnet publish ${runtime}`,
      timeoutMs: 900_000,
      echo: true,
    });
    await staging.pull(`output/${runtime}/pressay-windows-helper.exe`, windowsBinary);
    if (!existsSync(windowsBinary))
      throw new Error(`Windows helper 构建完成但缺少 ${windowsBinary}`);
  } finally {
    await staging.remove();
  }
}
