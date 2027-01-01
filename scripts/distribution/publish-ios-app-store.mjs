import { releasePlan } from '../verification/verify.mjs';
import { executeVerificationStep, assertToolchain } from '../toolchain/scripts/verification.mjs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { checkIosAttestation } from './ios-attestation.mjs';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('../../apps/mobile', import.meta.url));
if (process.env.APPLE_APP_STORE_RELEASE_APPROVED !== '1') {
  throw new Error('提交 App Store 审核需要 APPLE_APP_STORE_RELEASE_APPROVED=1');
}

function run(script, args = [], capture = false) {
  const result = spawnSync(
    process.execPath,
    [path.resolve(appRoot, 'scripts/store', script), ...args],
    {
      cwd: appRoot,
      encoding: capture ? 'utf8' : undefined,
      stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      env: process.env,
    },
  );
  if (result.status !== 0) throw new Error(`${script} ${args.join(' ')} 执行失败`);
  return capture ? result.stdout : '';
}

// When the known conditions are not met or there are deficiencies, stop testing, building, and any external changes.
run('ios-review/index.mjs', ['submit']);
// Run the release-specific gate before formal submission; internal TestFlight does not use this entry.
assertToolchain();
const iosSteps = releasePlan(['ios']);
for (const id of ['environment', 'preflight', 'ios-ticket-lifecycle']) {
  const result = executeVerificationStep(iosSteps.find((step) => step.gateId === id));
  if (result.status !== 'passed' || result.exitCode !== 0)
    throw Error('Required iOS check failed: ' + id);
}
run('verify-ios-physical-device.mjs');
// Check before changing store metadata. Direct submission repeats the check at the final gate.
checkIosAttestation();
// Review and reuse the same Archive and build verified in TestFlight; rebuilding will render the binary evidence invalid.
for (const command of ['sync', 'age-rating', 'commercial', 'screenshots']) {
  run('app-store-connect.mjs', [command]);
}

const deadline = Date.now() + 30 * 60 * 1000;
while (Date.now() < deadline) {
  const output = run('app-store-connect.mjs', ['build-status'], true);
  const status = JSON.parse(output);
  if (status.processingState === 'VALID') break;
  if (status.processingState === 'FAILED') throw new Error('Apple 处理候选 build 失败');
  process.stdout.write(`Apple 正在处理 build（${status.processingState}），30 秒后重试\n`);
  await new Promise((resolve) => setTimeout(resolve, 30_000));
}
if (Date.now() >= deadline) throw new Error('等待 Apple 处理 build 超过 30 分钟');

for (const command of ['testflight', 'attach-build', 'submit-review', 'release-status']) {
  run('app-store-connect.mjs', [command]);
}
