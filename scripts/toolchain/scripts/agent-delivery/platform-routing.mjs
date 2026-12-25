import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { readLocalHostName, resolvePlatformRoute } from './machine-capabilities.mjs';
import {
  missingDeclarationMessage,
  readWindowsHostDeclaration,
  WINDOWS_HOST_DECLARATION_PATH,
  windowsHostLabel,
} from '../windows-host/declaration.mjs';
import { discoverParallelsWindowsGuest } from '../windows-host/parallels.mjs';
import {
  avdDirectoryCandidates,
  avdSearchRoots,
  parseAvdExpectation,
  validatedEphemeralAvdConfig,
} from '../platform-testing/android-emulator-selection.mjs';
import { androidEnv } from '../platform-testing/android-toolchain.mjs';
import { selectIOSSimulatorTarget } from '../platform-testing/ios-simulator.mjs';

/**
 * The execution location of the platform-bound access control (iOS host emulator, Android-derived AVD, Windows execution environment) on the local machine.
 *
 * Machine Routing (the verification rules): The host is marked as "not executed" if there is no corresponding runtime or execution environment.
 * Also indicate which loop determines that there is no issue; the execution environment exists but the probe fails, and this should not be disguised as no issue.
 * The named machine fails if a certain platform is declared as a mandatory capability and then missing (machine-capabilities.mjs).
 * The macOS desktop channel (df-macos-e2e / df-macos-host) has a host fallback, located in macos-routing.mjs.
 */

function probeFailure(reason, error) {
  const detail = error instanceof Error ? error.message : String(error ?? '');
  return { available: false, reason: detail ? `${reason}：${detail}` : reason };
}

export function probeIosSimulator(run = spawnSync, requirements = {}) {
  const found = run('/usr/bin/which', ['xcodebuild'], { encoding: 'utf8' });
  if (found.error) throw found.error;
  if (found.status !== 0)
    return { available: false, reason: '宿主没有 Xcode（PATH 上无 xcodebuild）' };
  const listed = (args) => {
    const result = run('xcrun', ['simctl', 'list', ...args, '--json'], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `xcrun simctl list ${args.join(' ')} 失败：${(result.stderr || result.stdout || '').trim()}`,
      );
    }
    return JSON.parse(result.stdout);
  };
  // The failure of simctl itself is considered an "execution environment failure," not a "no result" situation: Xcode will explicitly report a failure if it is broken.
  // Same pair selection as the runner: The probe reports the actual runtime and model that the access control will be built with.
  const runtimes = listed(['runtimes', 'available']).runtimes;
  let target;
  try {
    target = selectIOSSimulatorTarget(runtimes, requirements);
  } catch (error) {
    return probeFailure('宿主没有支持 iPhone 的可用 iOS Simulator runtime', error);
  }
  return { available: true, reason: '', runtime: target.runtime, deviceType: target.deviceType };
}

export function resolveIosHostRoute(run = spawnSync, requirements = {}) {
  const localHostName = readLocalHostName(run);
  const probe = probeIosSimulator(run, requirements);
  return Object.freeze({
    ...resolvePlatformRoute({ capability: 'ios-host', localHostName, ...probe }),
    runtime: probe.runtime ?? null,
    deviceType: probe.deviceType ?? null,
  });
}

export function loadAvdExpectation(sourceAvd, environment, home = homedir()) {
  for (const avdRoot of avdSearchRoots(environment, home)) {
    const pointerPath = path.join(avdRoot, `${sourceAvd}.ini`);
    const pointerSource = existsSync(pointerPath) ? readFileSync(pointerPath, 'utf8') : undefined;
    for (const directory of avdDirectoryCandidates(sourceAvd, avdRoot, pointerSource)) {
      const configPath = path.join(directory, 'config.ini');
      if (!existsSync(configPath)) continue;
      return parseAvdExpectation(validatedEphemeralAvdConfig(readFileSync(configPath, 'utf8')));
    }
  }
  throw new Error(`找不到 Android 配置源 AVD ${sourceAvd} 的 config.ini`);
}

export function probeAndroidToolchain({
  environment = process.env,
  home = homedir(),
  sourceAvd,
  supportedJavaMajors,
  resolveEnv = () => androidEnv({ supportedJavaMajors, environment }),
} = {}) {
  let toolchain;
  try {
    if (!sourceAvd) throw new Error('产品未声明配置源 AVD');
    toolchain = resolveEnv();
  } catch (error) {
    return probeFailure('宿主没有 Android SDK 或 JDK', error);
  }
  for (const executable of [
    path.join(
      toolchain.androidSdk,
      'platform-tools',
      process.platform === 'win32' ? 'adb.exe' : 'adb',
    ),
    path.join(
      toolchain.androidSdk,
      'emulator',
      process.platform === 'win32' ? 'emulator.exe' : 'emulator',
    ),
    path.join(toolchain.javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'),
  ]) {
    if (!existsSync(executable)) {
      return { available: false, reason: `Android 工具链缺少可执行文件：${executable}` };
    }
  }
  let avd;
  try {
    avd = loadAvdExpectation(sourceAvd, toolchain.env, home);
  } catch (error) {
    return probeFailure(`宿主没有 Android 配置源 AVD ${sourceAvd}`, error);
  }
  return { available: true, reason: '', sourceAvd, avd, toolchain };
}

export function resolveAndroidRoute({ run = spawnSync, ...options } = {}) {
  const localHostName = readLocalHostName(run);
  const probe = probeAndroidToolchain(options);
  return Object.freeze({
    ...resolvePlatformRoute({ capability: 'android', localHostName, ...probe }),
    sourceAvd: probe.sourceAvd ?? null,
    avd: probe.avd ?? null,
    toolchain: probe.toolchain
      ? Object.freeze({
          androidSdk: probe.toolchain.androidSdk,
          javaHome: probe.toolchain.javaHome,
        })
      : null,
  });
}

/**
 * Windows Execution Environment: Declarations take precedence; in the absence of declarations, only mechanical detection is performed on the local Parallels unique Windows host.
 * (the verification rules). Neither of them means "no Windows execution environment".
 * Even if a bad statement or detection command fails, it should not be ignored as if it did not occur.
 */
export function probeWindowsHost({
  run = spawnSync,
  declarationPath = WINDOWS_HOST_DECLARATION_PATH,
  discover = (options) => discoverParallelsWindowsGuest(options),
} = {}) {
  const declaration = readWindowsHostDeclaration({ declarationPath }) ?? discover({ run });
  if (!declaration) {
    return { available: false, reason: missingDeclarationMessage(declarationPath) };
  }
  return { available: true, reason: '', declaration, label: windowsHostLabel(declaration) };
}

export function resolveWindowsHostRoute({ run = spawnSync, ...options } = {}) {
  const localHostName = readLocalHostName(run);
  const probe = probeWindowsHost({ run, ...options });
  return Object.freeze({
    ...resolvePlatformRoute({ capability: 'windows-host', localHostName, ...probe }),
    declaration: probe.declaration ?? null,
    label: probe.label ?? null,
  });
}

/** The `platform` field of the gate registry to the unique mapping of the adjudication function; null indicates that the access control is not bound to the platform execution environment. */
const GATE_PLATFORM_RESOLVERS = Object.freeze({
  'ios-host': (run, requirements) => resolveIosHostRoute(run, requirements),
  'windows-host': (run) => resolveWindowsHostRoute({ run }),
});

export function assertGatePlatform(platform) {
  if (platform !== null && !Object.hasOwn(GATE_PLATFORM_RESOLVERS, platform)) {
    throw new Error(`gate 绑定了未知平台执行环境：${String(platform)}`);
  }
  return platform;
}

export function resolveGatePlatformRoute(gate, run = spawnSync) {
  const platform = assertGatePlatform(gate.platform ?? null);
  if (platform === null) return Object.freeze({ route: 'execute', reason: '', capability: null });
  return GATE_PLATFORM_RESOLVERS[platform](run, gate.platformRequirements);
}
