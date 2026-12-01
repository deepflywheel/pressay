#!/usr/bin/env node

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSimulatorRemoved, watchOwnedSimulator } from './ios-simulator-recovery.mjs';
import { ensureLibrime } from './ensure-librime.mjs';
import {
  assertNoExternalSimulatorSelection,
  IOS_XCTEST_LOCK_PATH,
  machineLockArguments,
  prepareIOSSimulatorBuild,
  ownedSimulatorCleanupCommands,
  runOwnedSimulatorXCTest,
} from './ios-xctest-control.mjs';
import { assertParentLockContext } from '../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import { spawnSync } from 'node:child_process';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.join(mobileRoot, 'ios', 'PressayMobile.xcworkspace');
const derivedData = path.resolve(mobileRoot, '../../artifacts/mobile/ios-simulator-qa');
// Consistent with src/domain/onboarding.ts's ONBOARDING_STEPS.finish: Added here during the onboarding process; otherwise, the last few steps cannot be completed.
const LAST_ONBOARDING_STEP = 12;
const offlineFixture = process.argv.includes('--offline-fixture');
const buildOnly = process.argv.includes('--build-only');
const onboardingStepArg = process.argv.find((argument) =>
  argument.startsWith('--onboarding-step='),
);
const onboardingStep = onboardingStepArg
  ? Number(onboardingStepArg.slice('--onboarding-step='.length))
  : null;

if (
  onboardingStep !== null &&
  (!offlineFixture ||
    !Number.isInteger(onboardingStep) ||
    onboardingStep < 0 ||
    onboardingStep > LAST_ONBOARDING_STEP)
) {
  throw new Error(
    `--onboarding-step 必须与 --offline-fixture 同用，且取值为 0–${LAST_ONBOARDING_STEP}。`,
  );
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? mobileRoot,
    ...(options.timeout ? { timeout: options.timeout } : {}),
    encoding: options.capture ? 'utf8' : undefined,
    stdio: options.capture ? 'pipe' : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    const detail = options.capture ? `\n${result.stdout ?? ''}${result.stderr ?? ''}` : '';
    throw new Error(`${command} 失败（退出码 ${result.status}）${detail}`);
  }
  return options.capture ? `${result.stdout ?? ''}${result.stderr ?? ''}` : '';
}

if (process.platform !== 'darwin')
  throw new Error('iOS Simulator QA 只能在 macOS + Xcode 上构建。');
assertNoExternalSimulatorSelection(process.env);
if (!process.argv.includes('--locked')) {
  const result = spawnSync(
    '/usr/bin/lockf',
    machineLockArguments(fileURLToPath(import.meta.url), [...process.argv.slice(2), '--locked']),
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
// Internal parameters are not granted permissions; only the parent runner who truly holds the original iOS full machine lock is accepted.
assertParentLockContext([IOS_XCTEST_LOCK_PATH]);
prepareIOSSimulatorBuild({ mobileRoot, ensureLibrime, run: spawnSync });
if (!existsSync(workspace))
  throw new Error('找不到 PressayMobile.xcworkspace；请先在 ios 目录执行 pod install。');

function cleanup(ownedUdid) {
  const [shutdown, deletion] = ownedSimulatorCleanupCommands(ownedUdid);
  const errors = [];
  try {
    run('xcrun', shutdown, { allowFailure: true, timeout: 30_000 });
  } catch (error) {
    errors.push(error);
  }
  try {
    run('xcrun', deletion, { capture: true, timeout: 30_000 });
  } catch (error) {
    errors.push(error);
  }
  if (errors.length) throw new AggregateError(errors, 'iOS QA 临时设备清理失败');
  assertSimulatorRemoved(ownedUdid);
}

process.exitCode = buildOnly
  ? verifyRelease(null)
  : runOwnedSimulatorXCTest({
      target: { deviceTypeName: 'iPhone 17 Pro' },
      capture: (args, timeout = 30_000) => run('xcrun', args, { capture: true, timeout }),
      runXcodebuild: verifyRelease,
      cleanup,
      track: (udid) => watchOwnedSimulator(udid, { lockPath: IOS_XCTEST_LOCK_PATH }),
    });

function verifyRelease(ownedUdid) {
  run('xcodebuild', [
    '-workspace',
    workspace,
    '-scheme',
    'PressayMobile',
    '-configuration',
    'Release',
    '-sdk',
    'iphonesimulator',
    '-destination',
    buildOnly ? 'generic/platform=iOS Simulator' : `platform=iOS Simulator,id=${ownedUdid}`,
    '-derivedDataPath',
    derivedData,
    '-quiet',
    'CODE_SIGN_STYLE=Automatic',
    'PROVISIONING_PROFILE_SPECIFIER=',
    'ONLY_ACTIVE_ARCH=YES',
    'build',
  ]);

  const appBundle = path.join(
    derivedData,
    'Build',
    'Products',
    'Release-iphonesimulator',
    'Pressay.app',
  );
  const infoPlist = path.join(appBundle, 'Info.plist');
  const jsBundle = path.join(appBundle, 'main.jsbundle');
  const keyboard = path.join(appBundle, 'PlugIns', 'PressayKeyboard.appex');
  for (const required of [infoPlist, jsBundle, keyboard]) {
    if (!existsSync(required)) throw new Error(`Release 模拟器产物不完整：${required}`);
  }

  // The name of the App Group changes with DF_BUNDLE_PREFIX: When the local version is overridden with Local.xcconfig to a personal prefix,
  // It doesn't count as a company value. Writing down the company name here will prevent personal signatures from ever passing this check—and "literal values"
  // "Scattered" is exactly the condition that the App Group tries to treat with a single variable. Writing it again in the script will lead to recurrence. Using the keyboard
  // Based on the Info.plist output, DFAppGroup is used: it reads the same keys as PressayAppGroup.swift.
  const expectedAppGroup = run(
    'plutil',
    ['-extract', 'DFAppGroup', 'raw', '-o', '-', path.join(keyboard, 'Info.plist')],
    { capture: true },
  ).trim();
  if (!expectedAppGroup.startsWith('group.')) {
    throw new Error(`键盘 Info.plist 的 DFAppGroup 不合法：${expectedAppGroup}`);
  }

  // Simulator uses a local signature and cannot execute an App Store restricted
  // entitlement signature. Verify Xcode's generated payloads here; the physical
  // device gate remains the authority for the actual App Group container.
  for (const [target, product] of [
    ['PressayKeyboard', keyboard],
    ['PressayMobile', appBundle],
  ]) {
    const entitlement = path.join(
      derivedData,
      'Build',
      'Intermediates.noindex',
      'PressayMobile.build',
      'Release-iphonesimulator',
      `${target}.build`,
      `${path.basename(product)}-Simulated.xcent`,
    );
    if (!existsSync(entitlement)) throw new Error(`缺少 Simulator entitlement：${entitlement}`);
    const payload = run('plutil', ['-p', entitlement], { capture: true });
    if (!payload.includes(expectedAppGroup)) {
      throw new Error(`${target} 缺少 App Group entitlement。`);
    }
    // Keep the local Simulator signature fresh after the RN bundling phase has
    // replaced resources. Restricted entitlements are verified above and are
    // exercised by the mandatory physical-device gate, not injected ad hoc.
    run('codesign', ['--force', '--sign', '-', product]);
  }
  run('codesign', ['--verify', '--deep', '--strict', appBundle]);
  const bundleId = run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPlist], {
    capture: true,
  }).trim();
  if (bundleId !== 'com.deepflywheel.pressay') throw new Error(`模拟器 App 身份错误：${bundleId}`);

  if (buildOnly) {
    console.log(`已验证 Release 同源 iOS Simulator QA 构建：${appBundle}`);
    return 0;
  }
  run('xcrun', ['simctl', 'terminate', ownedUdid, bundleId], { allowFailure: true });
  run('xcrun', ['simctl', 'install', ownedUdid, appBundle]);
  run('xcrun', [
    'simctl',
    'spawn',
    ownedUdid,
    'launchctl',
    offlineFixture ? 'setenv' : 'unsetenv',
    'PRESSAY_OFFLINE_QA',
    ...(offlineFixture ? ['1'] : []),
  ]);
  run('xcrun', [
    'simctl',
    'spawn',
    ownedUdid,
    'launchctl',
    onboardingStep === null ? 'unsetenv' : 'setenv',
    'PRESSAY_OFFLINE_QA_ONBOARDING_STEP',
    ...(onboardingStep === null ? [] : [`${onboardingStep}`]),
  ]);
  run('xcrun', ['simctl', 'launch', '--terminate-running-process', ownedUdid, bundleId]);
  console.log(
    `已验证、安装并启动 Release 同源 iOS Simulator QA${offlineFixture ? '（隔离断网 fixture）' : ''}：${appBundle}`,
  );
  return 0;
}
