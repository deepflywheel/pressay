#!/usr/bin/env node
/**
 * Run a command in an isolated host, and destroy it after completion.
 *
 * Default runs the Tier 3 contract test with Pressay. Always clones one copy from `df-host-base`.
 * Copy: Tart's clone uses write-once replication, which completes in seconds. Additionally, the auxiliary function authorization and clean environment in the client are provided.
 * userData and the frontend that has never been used by humans are reproduced along with the snapshot. Any state left from the last run is also preserved.
 * ——Authorization drift, residual event taps, dirty clipboard——none of these can be transmitted to the next instance.
 *
 * Usage:
 *   node scripts/toolchain/scripts/host-vm/run.mjs
 *   node scripts/toolchain/scripts/host-vm/run.mjs --keep '<Custom Command>'
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

import { resolveHostVmRoute } from '../../scripts/toolchain/scripts/agent-delivery/macos-routing.mjs';
import { assertResourceLockContext } from '../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import {
  BASE_VM,
  GUEST_REPO,
  RUNNER_VM,
  guestExec,
  guestIp,
  isolateGuestClipboard,
  repoRootPath,
  startVm,
  stopVm,
  tart,
  vmExists,
  waitForSsh,
} from '../../scripts/toolchain/scripts/host-vm/vm.mjs';

/**
 * The host compiles the Swift helper and the E2E main program first: the client does not compile the main program.
 * Both products are brought in through the shared directory. Injecting the probe manually is not an additional requirement.
 * It defines whether Tier 3 passes together with the helper contract.
 */
const HOST_BUILD_STEPS = [
  ['run', 'build:native'],
  ['--dir', 'apps/desktop', 'run', 'build:e2e'],
];

/**
 * The passenger aircraft directly calls vitest through the product environment entrance, without using pnpm.
 *
 * Copy carries inputs where the host has been installed and compiled; acceptance involves directly executing the existing binary.
 * Do not re-parse dependencies or rewrite this round of input through the package manager.
 */
const GUEST_WORKSPACE = '/Users/admin/work/pressay-host';
const DESKTOP = `${GUEST_WORKSPACE}/apps/desktop`;
export const DEFAULT_COMMAND =
  `cd ${shellQuote(DESKTOP)} && ` +
  `node ${shellQuote(`${GUEST_WORKSPACE}/scripts/runtime/run-local.mjs`)} ` +
  shellQuote(
    './node_modules/.bin/vitest --run --config vitest.host.config.ts && ' +
      'exec node scripts/verification/host-probe.mjs',
  );

async function main() {
  assertResourceLockContext(['df-host', 'macos-desktop', 'worktree'], repoRootPath());
  const keep = process.argv.includes('--keep');
  const custom = process.argv.slice(2).find((argument) => !argument.startsWith('--'));
  const command = custom ?? DEFAULT_COMMAND;
  const route = resolveHostVmRoute();

  if (route.route === 'host') {
    if (keep || custom) {
      throw new Error('没有 df-host 客机时不支持 --keep 或自定义客机命令');
    }
    console.warn(
      `[host-vm] ${route.localHostName} 没有 ${BASE_VM}，回退当前宿主；` +
        '测试会征用辅助功能、全局输入钩子与前台窗口',
    );
    prepareHost();
    runCurrentHost();
    return;
  }
  console.log(`[host-vm] ${route.localHostName} 使用 ${BASE_VM} 客机`);

  if (vmExists(RUNNER_VM)) tart(['delete', RUNNER_VM], { stdio: 'ignore' });
  console.log(`[host-vm] 从 ${BASE_VM} clone 一次性副本`);
  if (tart(['clone', BASE_VM, RUNNER_VM]).status !== 0) throw new Error('clone 失败');

  let vm = null,
    failure = null,
    exitCode = 1,
    owned = true;
  const cleanup = () => {
    if (!owned) return;
    const errors = [];
    for (const action of [
      () => stopVm(RUNNER_VM),
      () => vm?.kill('SIGTERM'),
      () => {
        if (!keep && tart(['delete', RUNNER_VM], { stdio: 'ignore' }).status !== 0)
          throw new Error('AX runner 清理失败');
      },
    ]) {
      try {
        action();
      } catch (error) {
        errors.push(error);
      }
    }
    owned = false;
    if (errors.length) throw new AggregateError(errors, 'AX runner 收尾失败');
  };
  const cancel = () => {
    try {
      cleanup();
    } catch (error) {
      console.error(error.message);
    }
    process.exit(130);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, cancel);
  try {
    vm = startVm(RUNNER_VM, repoRootPath());
    const ip = guestIp(RUNNER_VM);
    console.log(`[host-vm] 客机 ${ip}（需要肉眼观察时连 vnc://${ip}）`);
    await waitForSsh(ip, { name: RUNNER_VM });

    // After the cold start, WindowServer and login sessions may not be ready; use real premises for access control.
    // Instead of sleeping for a fixed number of seconds based on intuition.
    await waitForGuiSession(ip);

    isolateGuestClipboard(ip);
    console.log('[host-vm] 剪贴板隔离已确认：共享关闭，客机同步代理已停用');
    prepareHost();
    prepareGuestWorkspace(ip);
    console.log('[host-vm] 执行宿主独占用例');
    const result = guestExec(ip, command, { gui: true, stdio: 'inherit', retryHandshake: true });
    exitCode = result.status ?? 1;
    const evidence = `${GUEST_REPO}/artifacts/commands/verify/host-vm/${process.pid}-${Date.now()}`;
    const copied = guestExec(
      ip,
      `mkdir -p ${shellQuote(evidence)} && ` +
        `for directory in devlogs commands/verify/recording-failures; do ` +
        `source=${shellQuote(`${GUEST_WORKSPACE}/artifacts/`)}"$directory"; ` +
        `if [ -d "$source" ]; then mkdir -p ${shellQuote(evidence)}/"$directory" && ` +
        `rsync -rlpt "$source/" ${shellQuote(evidence)}/"$directory/" || exit 1; fi; done`,
      { retryHandshake: true },
    );
    if (copied.status !== 0) throw new Error('宿主客机证据回传失败');
    console.log(`[host-vm] 本轮证据：${evidence}`);
  } catch (error) {
    failure = error;
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, cancel);
    try {
      cleanup();
    } catch (error) {
      failure = failure ? new AggregateError([failure, error], 'AX workload 与清理失败') : error;
    }
  }
  if (failure) throw failure;

  console.log(exitCode === 0 ? '[host-vm] 通过' : `[host-vm] 失败（退出码 ${String(exitCode)}）`);
  process.exit(exitCode);
}

function prepareHost() {
  console.log('[host-vm] 宿主侧编译原生 helper 与 E2E 程序');
  for (const step of HOST_BUILD_STEPS) {
    const built = spawnSync('pnpm', step, { cwd: repoRootPath(), stdio: 'inherit' });
    if (built.status !== 0) throw new Error(`Host 前置构建失败：pnpm ${step.join(' ')}`);
  }
  const preparedShell = spawnSync(
    process.execPath,
    [`${repoRootPath()}/apps/desktop/scripts/dev/prepare-electron-shell.mjs`, 'e2e'],
    { cwd: repoRootPath(), stdio: 'inherit' },
  );
  if (preparedShell.status !== 0) throw new Error('Host E2E Electron 壳准备失败');
}

/** The shared mount is only used as an input and evidence channel; real-time file read/write operations must occur on the client's local disk. */
function prepareGuestWorkspace(ip) {
  const product = repoRootPath();
  const inputs = path.join(product, 'artifacts/commands/verify/host-vm-inputs');
  mkdirSync(inputs, { recursive: true });
  const snapshot = mkdtempSync(path.join(inputs, 'run-'));
  const target = GUEST_WORKSPACE;
  try {
    const archive = path.join(snapshot, 'workspace.tar');
    const packed = spawnSync(
      'tar',
      [
        '-cf',
        archive,
        '--exclude=AGENTS.md',
        '--exclude=CLAUDE.md',
        '--exclude=constitution',
        '--exclude=.cache',
        '--exclude=packages/*/code',
        '--exclude=packages/*/releases',
        '-C',
        product,
        'apps/desktop',
        'packages',
        'scripts',
        'config',
        'node_modules',
        'package.json',
        'pnpm-workspace.yaml',
        'pnpm-lock.yaml',
        '.npmrc',
        'artifacts/shared/packages',
        'artifacts/desktop/runtime-shells/e2e',
        'artifacts/desktop/dist-e2e',
        'artifacts/desktop/native/mac-helper',
        'artifacts/desktop/native/mac-panel',
        'artifacts/desktop/native/recording-codec/macos/libpressay-opusenc.dylib',
      ],
      { stdio: 'inherit' },
    );
    if (packed.error || packed.status !== 0) throw new Error('宿主客机产品输入归档失败');
    const guestArchive = `${GUEST_REPO}/${path.relative(repoRootPath(), archive)}`;
    const result = guestExec(
      ip,
      `mkdir -p ${shellQuote(target)} && tar -xf ${shellQuote(guestArchive)} -C ${shellQuote(target)} && node ${shellQuote(`${target}/apps/desktop/scripts/desktop-artifacts.mjs`)} prepare`,
      { stdio: 'inherit', retryHandshake: true },
    );
    if (result.status !== 0) throw new Error('宿主客机本地产品副本准备失败');
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

function runCurrentHost() {
  const desktop = `${repoRootPath()}/apps/desktop`;
  const steps = [
    [`${desktop}/node_modules/.bin/vitest`, ['--run', '--config', 'vitest.host.config.ts']],
    [process.execPath, ['scripts/verification/host-probe.mjs']],
  ];
  for (const [executable, args] of steps) {
    const result = spawnSync(executable, args, { cwd: desktop, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `当前宿主门禁失败：${executable}` + `（exit=${String(result.status ?? 'signal')}）`,
      );
    }
  }
  console.log('[host-vm] 当前宿主通过');
}

/** The criterion for GUI login session readiness is the ability to obtain an Aqua session, not how long the system has been running. */
async function waitForGuiSession(ip, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = guestExec(ip, 'launchctl print gui/$(id -u admin) > /dev/null 2>&1 && echo ok');
    if (probe.stdout.includes('ok')) return;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error('客机的 GUI 登录会话没有就绪；自动登录可能没配好');
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export default main;
