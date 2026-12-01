#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
if (process.env.APPLE_TESTFLIGHT_RELEASE_APPROVED !== '1') {
  throw new Error('发布 TestFlight 需要 APPLE_TESTFLIGHT_RELEASE_APPROVED=1');
}

function runNode(script, args = [], capture = false) {
  const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, script), ...args], {
    cwd: appRoot,
    encoding: capture ? 'utf8' : undefined,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: process.env,
  });
  if (result.status !== 0) throw new Error(`${script} ${args.join(' ')} 执行失败`);
  return capture ? result.stdout : '';
}

// Internal TestFlight allows use of Release Simulator to complete candidate version acceptance; official App Store
// Review still uses a separate command to validate a physical device. Evidence from this simulator applies only to the simulator.
runNode('ios-review/index.mjs', ['source']);
runNode('../build-ios-simulator-qa.mjs');
runNode('sync-ios-version.mjs');
runNode('configure-app-store-signing.mjs');
runNode('release-ios.mjs', ['all']);

const deadline = Date.now() + 30 * 60 * 1000;
let buildReady = false;
while (Date.now() < deadline) {
  const status = JSON.parse(runNode('app-store-connect.mjs', ['build-status'], true));
  if (status.processingState === 'VALID') {
    buildReady = true;
    break;
  }
  if (status.processingState === 'FAILED') throw new Error('Apple 处理 TestFlight build 失败');
  process.stdout.write(
    `Apple 正在处理 TestFlight build（${status.processingState}），30 秒后重试\n`,
  );
  await new Promise((resolve) => setTimeout(resolve, 30_000));
}
if (!buildReady) throw new Error('等待 Apple 处理 TestFlight build 超过 30 分钟');

runNode('app-store-connect.mjs', ['testflight']);
runNode('app-store-connect.mjs', ['build-status']);
process.stdout.write('Pressay iOS 已发布到内部 TestFlight；未提交 App Store 审核。\n');

// Manual Verification: Internal TestFlight is not blocked; only the key iOS paths that need retesting on this package are listed.
// They must all be validly confirmed before submission for review.
const report = spawnSync(
  process.execPath,
  [
    path.resolve(appRoot, '../../scripts/distribution/transaction/attestation.mjs'),
    'check',
    '--platforms',
    'ios',
    '--report',
  ],
  { cwd: appRoot, stdio: 'inherit' },
);
if (report.status !== 0) throw new Error('人工确认台账无法判定，请检查验收用例配置与确认台账');
