#!/usr/bin/env node
import { mobileExecution } from './execution.mjs';
import { fileURLToPath } from 'node:url';
import { unitTasks, instrumentationArchitectures } from './android-tasks.mjs';

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { androidGradleOutputs, androidQaApk } from '../mobile-artifacts.mjs';

import { androidEnv, androidProjectRoot, androidRequirements } from '../android-toolchain.mjs';
import { resolveAndroidRoute } from '../../../../scripts/toolchain/scripts/agent-delivery/platform-routing.mjs';
import {
  assertTargetEmulatorReady,
  assertTargetEmulatorUnchanged,
  avdDirectoryCandidates,
  avdSearchRoots,
  ephemeralAvdConfig,
  ephemeralAvdLayout,
  ephemeralAvdLaunchArgs,
  ephemeralAvdName,
  readAvdConsoleName,
  parseAvdExpectation,
  parseConnectedEmulatorTransports,
  selectTargetEmulator,
  validatedEphemeralAvdConfig,
} from '../../../../scripts/toolchain/scripts/platform-testing/android-emulator-selection.mjs';

// Machine Routing (the verification rules): The host is "not executed" if it does not have the Android SDK or if the source AVD is not configured.
// The named machine fails to correctly handle the Android declaration as a mandatory capability at the adjudication point.
const { mandatory, parallel: combined } = mobileExecution();
const androidRoute = resolveAndroidRoute(androidRequirements());
if (androidRoute.route === 'not-executed') {
  if (mandatory) throw new Error(`必跑 Android 插桩测试未执行：${androidRoute.reason}`);
  // Daily checks must still run unit tests when there is no emulator.
  if (combined) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./test-android.mjs', import.meta.url))],
      { stdio: 'inherit' },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  console.warn(
    `[android-instrumentation] ${androidRoute.localHostName} 未执行：${androidRoute.reason}`,
  );
  process.exit(0);
}
const { androidSdk, env } = androidEnv();
const androidDir = path.join(androidProjectRoot, 'android');
const adb = path.join(
  androidSdk,
  'platform-tools',
  process.platform === 'win32' ? 'adb.exe' : 'adb',
);
const emulator = path.join(
  androidSdk,
  'emulator',
  process.platform === 'win32' ? 'emulator.exe' : 'emulator',
);
const sourceAvd = process.env.PRESSAY_ANDROID_AVD?.trim() || 'Pressay_API_35';
const ownedAvd = ephemeralAvdName(randomUUID(), 'Pressay_QA');
const targetPackage = 'com.deepflywheel.pressay.qa';
const testPackage = `${targetPackage}.test`;

function capture(command, args, timeout = 30_000) {
  const result = spawnSync(command, args, { encoding: 'utf8', env, timeout });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `${command} ${args.join(' ')} 失败`);
  return result.stdout.trim();
}

function tryCapture(command, args, timeout = 30_000) {
  const result = spawnSync(command, args, { encoding: 'utf8', env, timeout });
  if (result.error || result.status !== 0) return undefined;
  return result.stdout.trim();
}

function connectedEmulators() {
  return parseConnectedEmulatorTransports(capture(adb, ['devices', '-l']));
}

function runningOwnedEmulator() {
  const candidates = connectedEmulators().map((candidate) => ({
    ...candidate,
    avdName: readAvdConsoleName(candidate, (args) => tryCapture(adb, args)),
  }));
  const serial = selectTargetEmulator(candidates, ownedAvd);
  return candidates.find((candidate) => candidate.serial === serial);
}

function loadAvdExpectation() {
  for (const avdRoot of avdSearchRoots(env, homedir())) {
    const pointerPath = path.join(avdRoot, `${sourceAvd}.ini`);
    const pointerSource = existsSync(pointerPath) ? readFileSync(pointerPath, 'utf8') : undefined;
    for (const directory of avdDirectoryCandidates(sourceAvd, avdRoot, pointerSource)) {
      const configPath = path.join(directory, 'config.ini');
      if (existsSync(configPath)) {
        const configSource = validatedEphemeralAvdConfig(readFileSync(configPath, 'utf8'));
        return {
          ...parseAvdExpectation(configSource),
          configPath,
          configSource,
        };
      }
    }
  }
  throw new Error(`找不到 Android 配置源 AVD ${sourceAvd} 的 config.ini`);
}

function emulatorIdentity(target) {
  const selector = ['-t', String(target.transportId)];
  return {
    ...target,
    avdName: readAvdConsoleName(target, (args) => capture(adb, args)),
    api: Number(capture(adb, [...selector, 'shell', 'getprop', 'ro.build.version.sdk'])),
    abi: capture(adb, [...selector, 'shell', 'getprop', 'ro.product.cpu.abi']),
    bootComplete: capture(adb, [...selector, 'shell', 'getprop', 'sys.boot_completed']) === '1',
    bootId: capture(adb, [...selector, 'shell', 'cat', '/proc/sys/kernel/random/boot_id']),
  };
}

function assertBoundEmulator(boundIdentity) {
  const exactTarget = runningOwnedEmulator();
  if (
    exactTarget?.serial !== boundIdentity.serial ||
    exactTarget?.transportId !== boundIdentity.transportId
  ) {
    throw new Error(
      `Android emulator 身份已失效：本轮 clone ${ownedAvd} 当前 ` +
        `serial=${exactTarget?.serial ?? '(none)'}, transport=${String(exactTarget?.transportId)}；` +
        `期望 serial=${boundIdentity.serial}, transport=${String(boundIdentity.transportId)}`,
    );
  }
  const actual = emulatorIdentity(exactTarget);
  assertTargetEmulatorUnchanged(actual, boundIdentity);
  return actual;
}

function captureOnBoundEmulator(boundIdentity, args, timeout = 30_000) {
  assertBoundEmulator(boundIdentity);
  return capture(adb, ['-t', String(boundIdentity.transportId), ...args], timeout);
}

function installedPackagePath(boundIdentity, packageName) {
  assertBoundEmulator(boundIdentity);
  return tryCapture(adb, [
    '-t',
    String(boundIdentity.transportId),
    'shell',
    'pm',
    'path',
    packageName,
  ]);
}

function tryDestructiveCleanup(boundIdentity, args, timeout = 30_000) {
  try {
    assertBoundEmulator(boundIdentity);
  } catch {
    return false;
  }
  const result = spawnSync(adb, ['-t', String(boundIdentity.transportId), ...args], {
    env,
    stdio: 'ignore',
    timeout,
  });
  return !result.error && result.status === 0;
}

async function waitUntil(message, timeoutMs, predicate) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(message);
}

async function waitForProcessExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', finish);
      resolve(false);
    }, timeoutMs);
    child.once('exit', finish);
  });
}

const available = capture(emulator, ['-list-avds']).split(/\r?\n/u).filter(Boolean);
if (!available.includes(sourceAvd)) {
  throw new Error(`找不到 Android 配置源 AVD ${sourceAvd}；可用：${available.join(', ')}`);
}
const expectation = loadAvdExpectation();
const expectedIdentity = { avdName: ownedAvd, api: expectation.api, abi: expectation.abi };
let target;
let emulatorProcess;
let emulatorLaunchError;
let emulatorDataRoot;
let startedHere = false;
let status = 1;
const packagesInstalledByRun = [];
let boundIdentity;
try {
  const build = spawnSync(
    process.platform === 'win32' ? 'gradlew.bat' : path.join(androidDir, 'gradlew'),
    [
      '--project-dir',
      '.',
      ...(combined ? unitTasks : []),
      ...instrumentationArchitectures(expectation.abi, process.env),
      ':app:assembleProductionQa',
      ':app:assembleProductionQaAndroidTest',
      '--console=plain',
    ],
    {
      cwd: androidDir,
      env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      timeout: combined ? 1_800_000 : 600_000,
    },
  );
  if (build.error) throw build.error;
  if (build.status !== 0)
    throw new Error(`Android instrumentation APK 构建失败（${build.status}）`);

  // No emulator is required to build the APK. Once the build is completed, simply launch and bind the instance to reduce the time the testing device is occupied.
  startedHere = true;
  emulatorDataRoot = mkdtempSync(path.join(tmpdir(), 'pressay-android-qa-'));
  const clone = ephemeralAvdLayout(ownedAvd, emulatorDataRoot, expectation.api);
  mkdirSync(clone.avdDirectory, { recursive: true });
  writeFileSync(clone.configPath, ephemeralAvdConfig(expectation.configSource, ownedAvd), 'utf8');
  writeFileSync(clone.pointerPath, clone.pointerSource, 'utf8');
  emulatorProcess = spawn(emulator, ephemeralAvdLaunchArgs(ownedAvd), {
    env: { ...env, ANDROID_AVD_HOME: clone.avdHome },
    stdio: 'ignore',
  });
  emulatorProcess.once('error', (error) => {
    emulatorLaunchError = error;
  });
  await waitUntil(`Android 临时 AVD ${ownedAvd} 180 秒内未连接`, 180_000, () => {
    if (emulatorLaunchError) throw emulatorLaunchError;
    if (emulatorProcess.exitCode !== null) {
      throw new Error(`Android 临时 AVD 提前退出（${String(emulatorProcess.exitCode)}）`);
    }
    target = runningOwnedEmulator();
    return Boolean(target);
  });
  await waitUntil(`Android 临时 AVD ${ownedAvd} 180 秒内未完成启动`, 180_000, () => {
    target = runningOwnedEmulator();
    if (!target) return false;
    return (
      tryCapture(adb, [
        '-t',
        String(target.transportId),
        'shell',
        'getprop',
        'sys.boot_completed',
      ]) === '1'
    );
  });
  const initialIdentity = emulatorIdentity(target);
  assertTargetEmulatorReady(initialIdentity, expectedIdentity);
  boundIdentity = initialIdentity;

  // Continue checking the immutable boot_id before installation to prevent the serial number from being reused.
  assertBoundEmulator(boundIdentity);

  // The connectedDebugAndroidTest function of AGP is executed through the Unified Test Platform by default, and a download is required during the first execution.
  // Plugins such as host-emulator-control add execution dependencies that are unrelated to the testing itself.
  // Here, the native Android platform's install + am instrument channel is used: the test runner and the resulting semantics remain unchanged.
  // APK build still allows for preparing its own Gradle dependencies, and device testing does not require additional dependencies from remote execution plugins.
  const testApk = path.join(
    androidGradleOutputs,
    'apk/androidTest/productionQa/app-productionQa-androidTest.apk',
  );
  // productionQa uses a separate package name and never uninstalls or clears data from the official package. If an accidental clone already exists, it will be handled accordingly.
  // QA/Testing package, runner fails before any write operations; ownership of existing data cannot be guessed based on the package name.
  for (const packageName of [targetPackage, testPackage]) {
    if (installedPackagePath(boundIdentity, packageName)) {
      throw new Error(
        `Android 临时 AVD ${ownedAvd} 已安装 ${packageName}；runner 拒绝覆盖或卸载非本轮数据`,
      );
    }
  }
  for (const [apk, packageName] of [
    [androidQaApk, targetPackage],
    [testApk, testPackage],
  ]) {
    if (!existsSync(apk)) throw new Error(`Android instrumentation APK 不存在：${apk}`);
    // Do not use -r/-d: If another process preempts the installation after the precondition, the installation must fail and its data cannot be overwritten.
    captureOnBoundEmulator(boundIdentity, ['install', '-t', apk], 120_000);
    packagesInstalledByRun.push(packageName);
    if (!installedPackagePath(boundIdentity, packageName)) {
      throw new Error(`Android instrumentation 安装后未发现预期包：${packageName}`);
    }
  }
  const runSuite = (className) => {
    captureOnBoundEmulator(boundIdentity, ['logcat', '-c']);
    const output = captureOnBoundEmulator(
      boundIdentity,
      [
        'shell',
        'am',
        'instrument',
        '-w',
        '-r',
        '-e',
        'class',
        className,
        `${testPackage}/android.test.InstrumentationTestRunner`,
      ],
      300_000,
    );
    assertBoundEmulator(boundIdentity);
    process.stdout.write(`${output}\n`);
    if (/\bOK \(\d+ tests?\)/u.test(output)) return;
    const diagnostics = spawnSync(
      adb,
      ['-t', String(boundIdentity.transportId), 'logcat', '-d', '-v', 'threadtime'],
      {
        encoding: 'utf8',
        env,
        timeout: 30_000,
      },
    );
    if (diagnostics.stdout) {
      const relevant = diagnostics.stdout
        .split(/\r?\n/u)
        .filter((line) =>
          /pressay|instrument|androidruntime|fatal exception|process crashed/iu.test(line),
        )
        .filter((line) => !/AppsFilter|PackageUpdatedTask|ShortcutService|AiAiEcho/iu.test(line))
        .slice(-250)
        .join('\n');
      if (relevant) process.stderr.write(`${relevant}\n`);
    }
    throw new Error(`Android instrumentation ${className} 未报告成功测试结果`);
  };

  // Permission denied must be read by production prerequisites on a newly installed, unauthorized app.
  // Then, real authorization is performed outside of the instrumentation process: revoking/granting permissions to the target package will terminate the process.
  // The target process is running, so the recovery state must be the second independent instrumentation lifecycle.
  runSuite('com.deepflywheel.pressay.PressayPermissionDeniedSmokeTest');
  captureOnBoundEmulator(boundIdentity, [
    'shell',
    'pm',
    'grant',
    targetPackage,
    'android.permission.RECORD_AUDIO',
  ]);
  if (boundIdentity.api >= 33) {
    captureOnBoundEmulator(boundIdentity, [
      'shell',
      'pm',
      'grant',
      targetPackage,
      'android.permission.POST_NOTIFICATIONS',
    ]);
  }
  runSuite('com.deepflywheel.pressay.PressayPlatformSmokeTest');
  runSuite('com.deepflywheel.pressay.PressayRecordingStoreTest');
  status = 0;
} finally {
  if (boundIdentity) {
    for (const packageName of packagesInstalledByRun.toReversed()) {
      if (!tryDestructiveCleanup(boundIdentity, ['uninstall', packageName])) {
        status = 1;
        process.stderr.write(
          `[pressay] 未能安全清理本轮安装的 Android QA 包 ${packageName}；目标身份变化或卸载失败\n`,
        );
        break;
      }
    }
  }
  if (startedHere && emulatorProcess) {
    // Console commands cannot bind transport_id. Stop only the owned child,
    // never a different instance which happens to reuse its serial.
    // On Windows emulator.exe owns a separate QEMU process that keeps the
    // temporary AVD locked after the launcher exits. Terminate only this tree.
    if (
      process.platform === 'win32' &&
      emulatorProcess.pid &&
      emulatorProcess.exitCode === null &&
      emulatorProcess.signalCode === null
    ) {
      const killed = spawnSync(
        path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/PID', String(emulatorProcess.pid), '/T', '/F'],
        { windowsHide: true, timeout: 15000 },
      );
      if (killed.status !== 0) {
        status = 1;
        process.stderr.write('[pressay] Failed to close the owned Android emulator process tree\n');
      }
    } else {
      emulatorProcess.kill('SIGTERM');
    }
  }
  if (startedHere && emulatorProcess && !(await waitForProcessExit(emulatorProcess, 15_000))) {
    emulatorProcess.kill('SIGKILL');
    if (!(await waitForProcessExit(emulatorProcess, 5_000))) status = 1;
  }
  if (emulatorDataRoot) {
    const safePrefix = path.join(tmpdir(), 'pressay-android-qa-');
    if (!emulatorDataRoot.startsWith(safePrefix)) {
      status = 1;
      process.stderr.write(`[pressay] 拒绝清理非本轮 Android 临时目录：${emulatorDataRoot}\n`);
    } else {
      try {
        rmSync(emulatorDataRoot, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      } catch (error) {
        status = 1;
        process.stderr.write(
          `[pressay] Android 临时 AVD 目录清理失败：${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
  }
}
process.exit(status);
