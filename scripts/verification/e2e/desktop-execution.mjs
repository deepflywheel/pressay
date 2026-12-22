import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  resolveHostVmRoute,
  resolveE2ERoute,
} from '../../../scripts/toolchain/scripts/agent-delivery/macos-routing.mjs';
import { assertResourceLockContext } from '../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import { randomUUID } from 'node:crypto';

export function createPressayGuestRunCommand(runToken = randomUUID()) {
  assertPressayRunToken(runToken);
  return ['node', 'scripts/verification/e2e/run-desktop-e2e.mjs', '--guest', runToken];
}

export function createPressayChannelRunArgs(gitRoot, runToken = randomUUID()) {
  assertPressayRunToken(runToken);
  return [
    'run',
    gitRoot,
    '--formal',
    '--build',
    createPressayE2EBuildCommand(),
    // Populate the guest's SDK cache before Playwright times the real HID drag.
    '--prewarm',
    "/usr/bin/swift -e 'import CoreGraphics; import Foundation'",
    '--',
    ...createPressayGuestRunCommand(runToken),
  ];
}

export function createPressayE2EBuildCommand() {
  return 'pnpm --dir apps/desktop run build:e2e';
}

export function assertPressayRunToken(runToken) {
  if (!/^[0-9A-Za-z-]+$/u.test(runToken)) {
    throw new Error(`非法 Pressay E2E run token：${runToken}`);
  }
}

export function assertPressayGuestContext({ gitMetadataPresent }) {
  if (gitMetadataPresent) {
    throw new Error(
      'Pressay guest runner 拒绝在带 .git 的宿主工作树执行；必须通过 df-macos-e2e 进入客机镜像',
    );
  }
}

/** When assembling the real testing framework, verify the positions. Direct calls to the underlying tests cannot bypass the machine routing. */
export function assertPressayDesktopExecution(
  channel,
  repositoryRoot,
  { run = spawnSync, platform = process.platform } = {},
) {
  if (!['df-macos-host', 'df-macos-e2e'].includes(channel) || platform !== 'darwin')
    throw new Error('macOS workload 执行上下文无效');
  const hypervisor = run('/usr/sbin/sysctl', ['-n', 'kern.hv_vmm_present'], { encoding: 'utf8' });
  const guestRoot =
    channel === 'df-macos-host' ? '/Users/admin/work/pressay-host' : '/Users/admin/work/run';
  if (
    hypervisor.status === 0 &&
    hypervisor.stdout.trim() === '1' &&
    path.resolve(repositoryRoot) === guestRoot
  ) {
    if (channel === 'df-macos-e2e')
      assertPressayGuestContext({
        gitMetadataPresent: existsSync(path.join(repositoryRoot, '.git')),
      });
    return;
  }
  // The development work tree cannot impersonate the host machine; the host rollback must be carried out by a still-running locked runner.
  const route = channel === 'df-macos-host' ? resolveHostVmRoute(run) : resolveE2ERoute(run);
  if (route.route !== 'host')
    throw new Error('已配置客机，禁止在宿主直接运行 workload；请使用产品 verify --gate');
  assertResourceLockContext([channel, 'macos-desktop', 'worktree'], repositoryRoot, { run });
}
