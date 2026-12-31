#!/usr/bin/env node
/**
 * Run a command in an isolated host, and destroy it after completion.
 *
 * Default runs the Tier 3 contract test with Pressay. Always clones one copy from `df-macos-host-base`.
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
import { packHostWorkspace } from './host-inputs.mjs';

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
  assertResourceLockContext(['df-macos-host', 'macos-desktop', 'worktree'], repoRootPath());
  const keep = process.argv.includes('--keep');
  const custom = process.argv.slice(2).find((argument) => !argument.startsWith('--'));
  const command = custom ?? DEFAULT_COMMAND;
  const route = resolveHostVmRoute();

  if (route.route === 'host') {
    if (keep || custom) {
      throw new Error('没有 df-macos-host 客机时不支持 --keep 或自定义客机命令');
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

  console.log(`[host-vm] 从 ${BASE_VM} clone 一次性副本`);
  if (tart(['clone', BASE_VM, RUNNER_VM]).status !== 0) throw new Error('clone 失败');

  let vm = null,
    failure = null,
    exitCode = 1,
    snapshot,
    owned = true;
  const cleanup = () => {
    if (!owned) return;
    const errors = [];
    for (const action of [
      () => stopVm(RUNNER_VM),
      () => {
        if (snapshot) rmSync(snapshot, { recursive: true, force: true });
      },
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
    const exchange = path.join(repoRootPath(), 'artifacts/commands/verify/host-vm', RUNNER_VM);
    mkdirSync(exchange, { recursive: true });
    vm = startVm(RUNNER_VM, exchange);
    // Only host-local work overlaps guest boot. No guest action precedes the
    // interactive-session and clipboard isolation checks.
    prepareHost();
    snapshot = mkdtempSync(path.join(exchange, 'run-'));
    const archive = path.join(snapshot, 'workspace.tar');
    const metrics = packHostWorkspace(repoRootPath(), archive);
    console.log('[host-vm:archive]', JSON.stringify(metrics));
    const ip = guestIp(RUNNER_VM);
    console.log(`[host-vm] 客机 ${ip}（需要肉眼观察时连 vnc://${ip}）`);
    await waitForSsh(ip, { name: RUNNER_VM });

    // After the cold start, WindowServer and login sessions may not be ready; use real premises for access control.
    // Instead of sleeping for a fixed number of seconds based on intuition.
    await waitForGuiSession(ip);

    isolateGuestClipboard(ip);
    console.log('[host-vm] 剪贴板隔离已确认：共享关闭，客机同步代理已停用');
    prepareGuestWorkspace(ip, exchange, archive);
    rmSync(snapshot, { recursive: true, force: true });
    snapshot = undefined;
    console.log('[host-vm] 执行宿主独占用例');
    const result = guestExec(ip, command, { gui: true, stdio: 'inherit', retryHandshake: true });
    exitCode = result.status ?? 1;
    const evidence = `${GUEST_REPO}/results`;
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
    console.log(`[host-vm] 本轮证据：${path.join(exchange, 'results')}`);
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
function prepareGuestWorkspace(ip, inputs, archive) {
  const target = GUEST_WORKSPACE;
  const guestArchive = `${GUEST_REPO}/${path.relative(inputs, archive)}`;
  const result = guestExec(
    ip,
    `mkdir -p ${shellQuote(target)} && tar -xf ${shellQuote(guestArchive)} -C ${shellQuote(target)} && ` +
      `node ${shellQuote(`${target}/scripts/repository/host-inputs.mjs`)} && ` +
      `node ${shellQuote(`${target}/apps/desktop/scripts/desktop-artifacts.mjs`)} prepare`,
    { stdio: 'inherit', retryHandshake: true },
  );
  if (result.status !== 0) throw new Error('宿主客机本地产品副本准备失败');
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
