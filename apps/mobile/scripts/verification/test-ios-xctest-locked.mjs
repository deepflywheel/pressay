#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSimulatorRemoved, watchOwnedSimulator } from '../ios-simulator-recovery.mjs';
import { ensureLibrime } from '../ensure-librime.mjs';
import { assertParentLockContext } from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

import {
  assertNoExternalSimulatorSelection,
  IOS_XCTEST_LOCK_PATH,
  iosXCTestBuildArguments,
  ownedSimulatorCleanupCommands,
  prepareIOSSimulatorBuild,
  runOwnedSimulatorXCTest,
} from '../ios-xctest-control.mjs';

if (process.platform !== 'darwin') throw new Error('iOS XCTest 只能在 macOS + Xcode 上执行。');
assertNoExternalSimulatorSelection(process.env);

assertParentLockContext([IOS_XCTEST_LOCK_PATH]);

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.env.DF_PRESSAY_TEST_LIBRARIES = '1';
prepareIOSSimulatorBuild({ mobileRoot, ensureLibrime, run: spawnSync });

function capture(args, timeout = 30_000) {
  const result = spawnSync('xcrun', args, { encoding: 'utf8', timeout });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `xcrun ${args.join(' ')} 失败`);
  return result.stdout.trim();
}

function cleanup(ownedUdid) {
  const [shutdownArgs, deleteArgs] = ownedSimulatorCleanupCommands(ownedUdid);
  // Shut-down devices will refuse shutdown; successful deletion is the final criterion for complete release of ownership.
  spawnSync('xcrun', shutdownArgs, { stdio: 'ignore', timeout: 30_000 });
  const deletion = spawnSync('xcrun', deleteArgs, { encoding: 'utf8', timeout: 30_000 });
  if (deletion.error) throw deletion.error;
  if (deletion.status !== 0) {
    throw new Error(deletion.stderr || `未能删除本轮 iOS Simulator ${ownedUdid}`);
  }
  assertSimulatorRemoved(ownedUdid);
}

// Compilation and execution separated with a limited time limit: The compilation of the same incremental release varies between 5 to 7 minutes depending on the local load.
// When sharing a 300-second limit with test execution, whether the access is granted or not depends on whether the machine is busy at that time, rather than whether the code is correct.
// The compilation upper limit only ensures a crash; execution still lasts for 300 seconds.
const BUILD_TIMEOUT_MS = 1_200_000;
const TEST_TIMEOUT_MS = 300_000;

function runXcodebuild(ownedUdid) {
  const base = iosXCTestBuildArguments(mobileRoot, ownedUdid);
  // Xcode does not automatically export arbitrary process variables to build phases.
  base.push('DF_PRESSAY_TEST_LIBRARIES=1');
  const build = spawnSync('xcrun', [...base, 'build-for-testing'], {
    cwd: mobileRoot,
    stdio: 'inherit',
    timeout: BUILD_TIMEOUT_MS,
  });
  if (build.error) throw build.error;
  if (build.status !== 0) return build.status ?? 1;
  const test = spawnSync('xcrun', [...base, 'test-without-building'], {
    cwd: mobileRoot,
    stdio: 'inherit',
    timeout: TEST_TIMEOUT_MS,
  });
  if (test.error) throw test.error;
  return test.status ?? 1;
}

try {
  process.exitCode = runOwnedSimulatorXCTest({
    capture,
    runXcodebuild,
    cleanup,
    track: (udid) => watchOwnedSimulator(udid, { lockPath: IOS_XCTEST_LOCK_PATH }),
  });
} catch (error) {
  process.stderr.write(
    `[pressay] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
}
