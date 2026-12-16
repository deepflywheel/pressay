import { desktopArtifactsRelative } from '../desktop-artifacts.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cachedBuild } from '../../../../scripts/toolchain/scripts/build-cache/index.mjs';
import { rememberToolchain, macToolchainPaths } from './native-toolchain.mjs';
import { windowsCodecToolchain } from './recording-codec-toolchain.mjs';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const repositoryRoot = path.resolve(packageRoot, '../..');
const probe = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();

export async function cacheNativeBuild(kind) {
  if (process.env.DF_NATIVE_BUILD_SOURCE === '1') return false;
  // Cross-machine publish does not use a host toolchain; the execution machine must have its own toolchain detection.
  if (process.argv.includes('--windows') && process.platform !== 'win32') return false;
  if (kind === 'helper' && !['darwin', 'win32'].includes(process.platform)) return false;
  const mac = process.platform === 'darwin',
    windows = process.platform === 'win32';
  const detect = () => {
    const sdkArgs = ['--sdk', process.env.SDKROOT || 'macosx'];
    const toolchain = mac
      ? {
          clang: probe('clang', ['--version']),
          sdk: probe('xcrun', [...sdkArgs, '--show-sdk-version']),
          sdkPath: probe('xcrun', [...sdkArgs, '--show-sdk-path']),
          xcode: probe('xcodebuild', ['-version']),
          target: 'arm64,x86_64-macos13.0',
        }
      : {};
    if (kind === 'helper') {
      if (mac) {
        toolchain.swift = probe('swiftc', ['--version']);
        toolchain.clangxx = probe('clang++', ['--version']);
      } else toolchain.dotnet = probe(process.env.DOTNET_EXE || 'dotnet', ['--info']);
    } else if (windows) {
      const { cmake, generator, installationPath } = windowsCodecToolchain();
      Object.assign(toolchain, {
        cmake: probe(cmake, ['--version']),
        generator,
        visualStudio: probe(
          path.win32.join(
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
            'Microsoft Visual Studio/Installer/vswhere.exe',
          ),
          ['-latest', '-format', 'json'],
        ),
        installationPath,
      });
    } else {
      toolchain.cmake = probe('cmake', ['--version']);
      toolchain.cc = probe(process.env.CC || (mac ? 'clang' : 'cc'), ['--version']);
    }
    return toolchain;
  };
  const toolchain = mac
    ? rememberToolchain(
        path.join(packageRoot, 'node_modules/.cache/df-build', `toolchain-${kind}.json`),
        macToolchainPaths(kind),
        detect,
        Object.fromEntries(
          ['PATH', 'SDKROOT', 'DEVELOPER_DIR', 'CC'].map((key) => [key, process.env[key] ?? null]),
        ),
      )
    : detect();
  const script = kind === 'codec' ? 'build-recording-codec.mjs' : 'build-native-helper.mjs';
  const outputs =
    kind === 'codec'
      ? (windows ? ['win-x64', 'win-arm64'] : [mac ? 'macos' : `linux-${process.arch}`]).flatMap(
          (target) => [
            `native/recording-codec/${target}/${windows ? 'pressay-opusenc.dll' : mac ? 'libpressay-opusenc.dylib' : 'libpressay-opusenc.so'}`,
            `native/recording-codec/${target}/licenses`,
          ],
        )
      : mac
        ? ['native/mac-helper/pressay-mac-helper', 'native/mac-panel/pressay-panel-activation.node']
        : (process.argv.includes('--windows') ? ['x64', 'arm64'] : [process.arch]).map(
            (arch) => `native/windows-helper/win-${arch}`,
          );
  const result = await cachedBuild({
    repositoryRoot,
    packageRoot,
    name: `native-${kind}`,
    command: [
      'node',
      `scripts/native-build/${script}`,
      ...(process.argv.includes('--windows') ? ['--windows'] : []),
    ],
    outputs,
    outputDirectory: desktopArtifactsRelative,
    sourcePaths:
      kind === 'codec'
        ? [
            '../../scripts/development/cache/native-source-cache.mjs',
            'native/recording-codec/CMakeLists.txt',
            'native/recording-codec/sources.json',
            'scripts/native-build/build-recording-codec.mjs',
            'scripts/native-build/recording-codec-toolchain.mjs',
            'scripts/native-build/native-build-cache.mjs',
            'scripts/desktop-artifacts.mjs',
            'scripts/desktop-artifacts-path.mjs',
            'scripts/native-build/native-toolchain.mjs',
          ]
        : [
            'native/mac-helper/Sources',
            'native/mac-panel',
            'native/windows-helper',
            'scripts/native-build/build-native-helper.mjs',
            'scripts/native-build/native-build-cache.mjs',
            'scripts/desktop-artifacts.mjs',
            'scripts/desktop-artifacts-path.mjs',
            'scripts/native-build/native-toolchain.mjs',
            'scripts/native-build/recording-codec-toolchain.mjs',
          ],
    toolchain,
    environment: [
      'CC',
      'CXX',
      'CFLAGS',
      'CXXFLAGS',
      'CPPFLAGS',
      'LDFLAGS',
      'SDKROOT',
      'DEVELOPER_DIR',
      'MACOSX_DEPLOYMENT_TARGET',
      'CMAKE_GENERATOR',
      'CMAKE_TOOLCHAIN_FILE',
      'DOTNET_EXE',
      'CPATH',
      'C_INCLUDE_PATH',
      'CPLUS_INCLUDE_PATH',
      'LIBRARY_PATH',
      'INCLUDE',
      'LIB',
      'CL',
      '_CL_',
    ],
    env: {
      ...process.env,
      ...(mac ? { SDKROOT: toolchain.sdkPath } : {}),
      DF_NATIVE_BUILD_SOURCE: '1',
      ...(process.env.CMAKE_TOOLCHAIN_FILE ? { DF_BUILD_CACHE: 'off' } : {}),
    },
  });
  console.log(
    `[native-cache] ${result.materialized ? 'materialized' : result.cached ? 'restored' : 'built'} ${kind}`,
  );
  return true;
}
