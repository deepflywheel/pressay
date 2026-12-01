#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { openSync, closeSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import {
  assertNoExternalSimulatorSelection,
  assertOwnedSimulatorUdid,
  IOS_XCTEST_LOCK_PATH,
  machineLockArguments,
  prepareIOSSimulatorBuild,
  ownedSimulatorCleanupCommands,
  selectIOSSimulatorTarget,
  temporarySimulatorName,
} from '../ios-xctest-control.mjs';
import { assertSimulatorRemoved, watchOwnedSimulator } from '../ios-simulator-recovery.mjs';
import { ensureLibrime } from '../ensure-librime.mjs';
import { startTicketLifecycleFixture } from './ios-ticket-lifecycle-fixture.mjs';
import { assertParentLockContext } from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

if (process.platform !== 'darwin') throw new Error('iOS 生命周期测试需要 macOS + Xcode。');
assertNoExternalSimulatorSelection(process.env);
const self = fileURLToPath(import.meta.url);
if (!process.argv.includes('--locked')) {
  const result = spawnSync('/usr/bin/lockf', [...machineLockArguments(self), '--locked'], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
assertParentLockContext([IOS_XCTEST_LOCK_PATH]);

const mobileRoot = path.resolve(path.dirname(self), '../..');
const artifactRoot = path.resolve(mobileRoot, '../../artifacts/mobile/ios-ticket-lifecycle');
mkdirSync(artifactRoot, { recursive: true });
const exec = promisify(execFile);
const capture = async (args, options = {}) =>
  (
    await exec('xcrun', args, {
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      ...options,
    })
  ).stdout.trim();
const waitFor = async (condition, label, timeout = 20_000) => {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`等待 ${label} 超时`);
    await delay(100);
  }
};

let ownedUdid;
let releaseSimulator;
let fixture;
let buildLog;
const report = {
  kind: 'simulator-real-app-lifecycle-local-ticket-fixture',
  rounds: [],
  outcome: 'failed',
};
try {
  prepareIOSSimulatorBuild({ mobileRoot, ensureLibrime, run: spawnSync });
  const { runtime, deviceType } = selectIOSSimulatorTarget(
    JSON.parse(await capture(['simctl', 'list', 'runtimes', 'available', '--json'])).runtimes,
  );
  ownedUdid = assertOwnedSimulatorUdid(
    await capture([
      'simctl',
      'create',
      temporarySimulatorName(),
      deviceType.identifier,
      runtime.identifier,
    ]),
  );
  releaseSimulator = watchOwnedSimulator(ownedUdid, { lockPath: IOS_XCTEST_LOCK_PATH });
  report.runtime = runtime.version;
  report.device = deviceType.name;
  console.log(
    `[pressay] 生命周期测试使用独占 ${deviceType.name} / iOS ${runtime.version}；会启动模拟器 App。`,
  );
  await capture(['simctl', 'boot', ownedUdid]);
  await capture(['simctl', 'bootstatus', ownedUdid, '-b']);
  console.log('[pressay] 构建 Release App；编译输出写入 ios-ticket-lifecycle/build.log。');
  buildLog = openSync(path.join(artifactRoot, 'build.log'), 'w');
  // Asynchronous execution to prevent HTTP fixtures from failing to receive Simulator requests due to synchronous shell calls.
  await new Promise((resolve, reject) => {
    const child = spawn(
      'xcrun',
      [
        'xcodebuild',
        '-workspace',
        path.join(mobileRoot, 'ios/PressayMobile.xcworkspace'),
        '-scheme',
        'PressayMobile',
        '-configuration',
        'Release',
        '-destination',
        `platform=iOS Simulator,id=${ownedUdid}`,
        '-derivedDataPath',
        path.join(artifactRoot, 'derived'),
        'CODE_SIGNING_ALLOWED=NO',
        'ONLY_ACTIVE_ARCH=YES',
        'build',
      ],
      { cwd: mobileRoot, timeout: 1_200_000, stdio: ['ignore', buildLog, buildLog] },
    );
    child.on('error', reject);
    child.on('exit', (code, signal) =>
      code === 0
        ? resolve()
        : reject(new Error(`Release 构建失败 (${code ?? signal})，见 build.log`)),
    );
  });
  closeSync(buildLog);
  buildLog = null;
  const app = path.join(artifactRoot, 'derived/Build/Products/Release-iphonesimulator/Pressay.app');
  if (!existsSync(path.join(app, 'main.jsbundle')))
    throw new Error('Release App 缺少实际 RN bundle');
  const bundleId = (
    await exec('/usr/bin/plutil', [
      '-extract',
      'CFBundleIdentifier',
      'raw',
      '-o',
      '-',
      path.join(app, 'Info.plist'),
    ])
  ).stdout.trim();
  assert.equal(bundleId, 'com.deepflywheel.pressay');
  await capture(['simctl', 'install', ownedUdid, app]);
  await capture(['simctl', 'privacy', ownedUdid, 'grant', 'microphone', bundleId]);
  fixture = await startTicketLifecycleFixture();
  const launchEnv = {
    ...process.env,
    SIMCTL_CHILD_PRESSAY_OFFLINE_QA: '1',
    SIMCTL_CHILD_PRESSAY_OFFLINE_QA_ONBOARDING_STEP: '0',
    SIMCTL_CHILD_PRESSAY_TICKET_LIFECYCLE_QA_URL: fixture.url,
  };
  const firstLaunch = await capture(['simctl', 'launch', ownedUdid, bundleId], { env: launchEnv });
  const pid = firstLaunch.split(':').at(-1).trim();
  assert.match(pid, /^\d+$/u);
  report.pid = pid;
  await waitFor(
    () => fixture.evidence.requests.length === 1 && fixture.evidence.warmSyncs > 0,
    '首次预热',
    60_000,
  );
  // The state changes during startup are not counted towards the eight user operations.
  await delay(500);
  assert.equal(fixture.evidence.requests.length, 1, '没有切换前只能预热一枚');
  for (let round = 1; round <= 8; round++) {
    const stateStart = fixture.evidence.states.length;
    const syncsBefore = fixture.evidence.warmSyncs;
    await capture(['simctl', 'launch', ownedUdid, 'com.apple.Preferences']);
    await waitFor(
      () => fixture.evidence.states.slice(stateStart).includes('background'),
      `第 ${round} 次后台`,
    );
    const returned = await capture(['simctl', 'launch', ownedUdid, bundleId], { env: launchEnv });
    assert.equal(returned.split(':').at(-1).trim(), pid, '切回必须复用原进程，不能重启');
    await waitFor(
      () =>
        fixture.evidence.states.slice(stateStart).includes('active') &&
        fixture.evidence.warmSyncs > syncsBefore,
      `第 ${round} 次回前台恢复预热`,
    );
    const states = fixture.evidence.states.slice(stateStart);
    assert.deepEqual(states, ['inactive', 'background', 'active']);
    assert.equal(fixture.evidence.requests.length, 1, '回前台必须复用有效票据，不得重复申请');
    assert.equal(fixture.evidence.errors.length, 0, '切换不得产生限流');
    const request = fixture.evidence.requests.at(-1);
    report.rounds.push({ round, states, requests: fixture.evidence.requests.length, ...request });
    console.log(
      `[pressay] 第 ${round}/8 轮：${states.join(' → ')}，累计 ${fixture.evidence.requests.length} 次申请，HTTP ${request.status}。`,
    );
  }
  assert.deepEqual(
    fixture.evidence.requests.map((request) => request.status),
    [200],
  );
  assert.deepEqual(fixture.evidence.errors, []);
  report.outcome = 'passed';
  console.log('[pressay] 回归通过：首次预热 + 8 次真实切回，仅 1 次申请，零 rate_limited。');
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
  console.error(`[pressay] 生命周期测试失败：${report.error}`);
} finally {
  if (buildLog != null) closeSync(buildLog);
  report.evidence = fixture?.evidence;
  writeFileSync(path.join(artifactRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (fixture) await fixture.close();
  if (ownedUdid) {
    const [shutdown, deletion] = ownedSimulatorCleanupCommands(ownedUdid);
    await capture(shutdown).catch(() => undefined);
    await capture(deletion);
    assertSimulatorRemoved(ownedUdid);
    releaseSimulator?.();
  }
}
