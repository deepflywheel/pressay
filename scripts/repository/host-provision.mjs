#!/usr/bin/env node
/**
 * Create a base image for the isolated host runner.
 *
 * Run it only once. The output is a aircraft called `df-macos-host-base`, which already contains:
 * Never sleep, never lock screen, install Node properly, install local public key, and grant accessibility permissions.
 * Every time Tier 3 is run, a one-time copy is cloned from it (Tart's clone uses write-once copying).
 * Seconds to completion, but destroyed upon completion—“clean TCC state reproducibility” is precisely the trump card of virtual machines over physical machines.
 *
 * Only one step in the entire process requires human intervention: activating accessibility features in the passenger aircraft. See printGrantInstructions for details.
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

import {
  BASE_IMAGE,
  BASE_VM as PUBLISHED_VM,
  GUEST_REPO,
  GUEST_USER,
  ensureKey,
  guestExec,
  guestIp,
  keyPath,
  repoRootPath,
  startVm,
  stopVm,
  tart,
  vmExists,
  vmRunning,
  waitForSsh,
} from '../../scripts/toolchain/scripts/host-vm/vm.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

/**
 * The runtime version of the passenger aircraft is derived from existing facts in the repository, and no additional description is provided here.
 *
 * Writing a dead code is like providing a second version for the client. After the host upgrades Node or pnpm, the client will receive the new version in a few weeks.
 * A bunch of unrelated errors failed, and no one thought to modify this script.
 */
// A partially configured guest must never be selected by verification.
const BASE_VM = 'df-macos-host-scratch-setup';
const NODE_VERSION = readFileSync(path.join(repoRootPath(), '.nvmrc'), 'utf8').trim();
const PNPM_SPEC = JSON.parse(
  readFileSync(path.join(repoRootPath(), 'package.json'), 'utf8'),
).packageManager;

/**
 * The reason for the two paragraphs is practical operation, not a code hygiene.
 *
 * The intermediate step must be initiated by a person inside the passenger aircraft, and the provisioning may be initiated by a coding agent.
 * A script that is blocked on stdin is deadlocked for it. Therefore: `--stage=setup` prepares the aircraft.
 * Exit after triggering the authorization request and allow the passenger aircraft to continue running; `--stage=finish` verifies and concludes the process after the person has made the decision.
 * Without `--stage`, run interactively at the terminal and press Enter between steps.
 */
async function main() {
  // Publish outside disposable worktrees. Verification only boots local clones.
  process.env.TART_HOME = path.join(homedir(), '.tart');
  const stage = (process.argv.find((a) => a.startsWith('--stage=')) ?? '').split('=')[1] ?? 'all';
  if (stage === 'finish') return finishStage();

  const recreate = process.argv.includes('--recreate');
  if (vmExists(PUBLISHED_VM) && !recreate) {
    console.log(`[host-vm] ${PUBLISHED_VM} 已存在。要重建请加 --recreate。`);
    return;
  }
  if (vmExists(BASE_VM) && !recreate)
    throw new Error('Unfinished setup. Use --stage=finish or explicitly recreate the staging VM.');
  if (vmExists(BASE_VM)) {
    console.log(`[host-vm] 删除旧的 ${BASE_VM}`);
    tart(['delete', BASE_VM], { stdio: 'inherit' });
  }

  ensureKey();

  // Both authorization and verification are performed using real helper functions, so the product must exist on the host side first.
  console.log('[host-vm] 宿主侧编译原生 helper');
  const built = spawnSync('pnpm', ['run', 'build:native'], {
    cwd: repoRootPath(),
    stdio: 'inherit',
  });
  if (built.status !== 0) throw new Error('原生 helper 编译失败');

  console.log(`[host-vm] 从 ${BASE_IMAGE} 克隆 ${BASE_VM}`);
  expectOk(tart(['clone', BASE_IMAGE, BASE_VM], { stdio: 'inherit' }), '克隆基础镜像失败');
  // Contract testing runs only one helper process. Providing sufficient resources is to ensure quick startup, not for computational power.
  expectOk(
    tart(['set', BASE_VM, '--cpu', '4', '--memory', '8192', '--disk-size', '64']),
    '设置资源失败',
  );

  startVm(BASE_VM, repoRootPath(), { writable: false });
  const ip = guestIp(BASE_VM);
  console.log(`[host-vm] 客机 IP ${ip}，等待 SSH`);
  await waitForFirstBoot(ip);

  installKey(ip);
  await waitForSsh(ip, { name: BASE_VM });

  if (guestExec(ip, 'sudo -n true').status !== 0) enablePasswordlessSudo(ip);
  configureGuest(ip);
  installNode(ip);

  // Test first: The base image may already have accessibility features enabled (CirrusLabs's images are for CI purposes).
  // As tested, it is indeed the case. Making assumptions without testing is like using someone else's time to fulfill one's own hypotheses.
  console.log('[host-vm] 检查辅助功能是否已经可用');
  const initial = probeAccessibility(ip);
  if (initial.ok) {
    console.log(`[host-vm] 基础镜像已授予辅助功能：${initial.detail}，无需人工介入`);
    sealBaseImage();
    return;
  }

  console.log(`[host-vm] 尚不可用（${initial.detail}），从真实执行路径触发系统授权请求`);
  triggerAccessibilityPrompt(ip);
  printGrantInstructions(ip);

  if (stage === 'setup') {
    console.log('[host-vm] 客机继续运行。授权完成后跑 `--stage=finish` 验证并收尾。');
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  for (;;) {
    await rl.question('按回车验证 > ');
    if (verifyGrant(ip)) break;
  }
  rl.close();
  sealBaseImage();
}

/** After authorization by the user: Verification → Shutdown → Finalization of the base image. */
function finishStage() {
  if (!vmRunning(BASE_VM)) {
    throw new Error(`${BASE_VM} 没在运行；先跑 \`--stage=setup\``);
  }
  const ip = guestIp(BASE_VM);
  if (!verifyGrant(ip)) {
    throw new Error('辅助功能仍未生效，基础镜像未定型');
  }
  sealBaseImage();
}

function verifyGrant(ip) {
  const verdict = probeAccessibility(ip);
  console.log(
    verdict.ok
      ? `[host-vm] 辅助功能已生效：${verdict.detail}`
      : `[host-vm] 还没生效：${verdict.detail}`,
  );
  if (!verdict.ok) {
    console.log('[host-vm] 常见原因：开关拨了但没生效，关掉再打开一次。');
    triggerAccessibilityPrompt(ip);
  }
  return verdict.ok;
}

function sealBaseImage() {
  console.log('[host-vm] 关闭客机，基础镜像定型');
  stopVm(BASE_VM);
  if (vmExists(PUBLISHED_VM)) {
    if (!process.argv.includes('--recreate')) throw new Error('Refusing to replace existing base');
    expectOk(tart(['delete', PUBLISHED_VM]), 'Failed to replace old host base');
  }
  expectOk(tart(['rename', BASE_VM, PUBLISHED_VM]), 'Failed to publish host base');
  console.log(`[host-vm] 基础镜像就绪：${PUBLISHED_VM}`);
  console.log('[host-vm] 之后用 `pnpm run verify --gate macos-host` 跑宿主独占用例。');
}

/** First connection requires the default password for mirroring; after a successful connection, it switches to the key. */
async function waitForFirstBoot(ip, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (guestExec(ip, 'true', { password: true }).status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error('客机首次启动后 SSH 没有就绪');
}

function installKey(ip) {
  const publicKey = readFileSync(`${keyPath}.pub`, 'utf8').trim();
  console.log('[host-vm] 安装本机公钥');
  expectOk(
    guestExec(
      ip,
      `mkdir -p ~/.ssh && chmod 700 ~/.ssh && printf '%s\\n' ${JSON.stringify(publicKey)} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`,
      { password: true },
    ),
    '安装公钥失败',
  );
}

/**
 * Enable all subsequent sudo commands without password.
 *
 * In unattended execution, a sudo that prompts for a password will not report an error; it will simply hang quietly until it times out.
 * The phenomenon observed during troubleshooting is "stuck", not "permission denied". Let's resolve this uncertainty first.
 * Every subsequent step has only two possible outcomes: success or failure. The passenger aircraft is one-time use, and does not carry any confidential information.
 */
function enablePasswordlessSudo(ip) {
  console.log('[host-vm] 客机内启用免密 sudo');
  const rule = `${GUEST_USER} ALL=(ALL) NOPASSWD: ALL`;
  expectOk(
    guestExec(
      ip,
      `printf '%s\\n' admin | sudo -S -p '' /bin/sh -c ` +
        `"echo '${rule}' > /etc/sudoers.d/df-macos-host-vm && chmod 440 /etc/sudoers.d/df-macos-host-vm" && ` +
        `sudo -n true`,
    ),
    '启用免密 sudo 失败',
  );
}

/**
 * Unattended configuration of the passenger aircraft.
 *
 * Lock screen and hibernation are common pitfalls in such environments: as soon as the screen is locked, WindowServer refuses to take screenshots.
 * When called with AX, the test fails with a bunch of uninterpretable permission errors, while the machine appears to be functioning normally.
 */
function configureGuest(ip) {
  console.log('[host-vm] 配置客机：永不休眠、永不锁屏');
  const steps = [
    'sudo diskutil apfs resizeContainer disk0s2 0 || df -k /',
    'sudo scutil --set LocalHostName df-macos-host-base',
    'sudo pmset -a sleep 0 displaysleep 0 disksleep 0',
    'sudo systemsetup -setcomputersleep Off',
    'defaults -currentHost write com.apple.screensaver idleTime -int 0',
    `sysadminctl -screenLock off -password admin`,
    'sudo defaults write /Library/Preferences/com.apple.loginwindow autoLoginUser -string admin',
  ];
  for (const step of steps) {
    const result = guestExec(ip, step);
    if (result.status !== 0)
      console.warn(`[host-vm] 警告：\`${step}\` 未成功：${result.stderr.trim()}`);
  }
}

/**
 * The passenger aircraft only requires runtime, no toolchain is needed.
 *
 * The Swift helper is compiled by the host's `build:native` and then brought in through the shared directory, so on the client side
 * Don't install Xcode—skip the 2GB download and a whole set of configurations unrelated to the behavior being tested.
 */
function installNode(ip) {
  const pnpmSpec = PNPM_SPEC.split('+')[0];
  const pnpmVersion = pnpmSpec.slice('pnpm@'.length);
  // The base image comes with Node, but does not include pnpm. Checking for Node will cause the entire section to be skipped.
  // The missing issues will only be exposed as "pnpm: command not found" when running tests in the passenger aircraft.
  const hasNode = guestExec(ip, `node --version | grep -Fxq "v${NODE_VERSION}"`).status === 0;
  const hasPnpm = guestExec(ip, `pnpm --version | grep -Fxq "${pnpmVersion}"`).status === 0;
  if (hasNode && hasPnpm) {
    console.log('[host-vm] 客机已有可用的 Node 与 pnpm');
    return;
  }
  if (hasNode) {
    console.log(`[host-vm] 客机已有 Node，补装 ${pnpmVersion}`);
    expectOk(
      guestExec(ip, `sudo npm install -g --force ${pnpmSpec} && pnpm --version`, {
        stdio: 'inherit',
      }),
      '安装 pnpm 失败',
    );
    return;
  }
  console.log(`[host-vm] 安装 Node ${NODE_VERSION} 与 ${pnpmVersion}`);
  const tarball = `node-v${NODE_VERSION}-darwin-arm64`;
  expectOk(
    guestExec(
      ip,
      `curl -fsSL https://nodejs.org/dist/v${NODE_VERSION}/${tarball}.tar.gz -o /tmp/node.tar.gz && ` +
        `sudo mkdir -p /usr/local && ` +
        `sudo tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 && ` +
        `sudo /usr/local/bin/npm install -g --force ${pnpmSpec} && ` +
        `/usr/local/bin/node --version && /usr/local/bin/pnpm --version`,
      { stdio: 'inherit' },
    ),
    '安装 Node 失败',
  );
}

/**
 * Unique step requiring human intervention.
 *
 * The accessibility permission does not have supported programming interfaces: `tccutil` can only be reset, not granted, and cannot be changed directly.
 * TCC.db requires shutting down SIP first, and shutting down SIP itself can only be done manually in Recovery mode—a roundabout process.
 * More manual steps. So here, just click once, and then the base image will be permanently fixed: every time it runs afterward.
 * All are cloned from this authorized snapshot, no second time will be asked for.
 *
 * The authorized entity is not an helper: the helper has an ad-hoc signature, and it changes each time `build:native`.
 * The signature has changed, and the record in TCC becomes invalid. The actual ones who need authorization are the "responsible processes" in the execution chain.
 * The helper is inherited as a child process, so re-creating the helper does not invalidate the snapshot.
 *
 * Who is responsible for the specific process depends on the macOS version and the execution method. Guessing the path is not reliable. Therefore, here
 * Trigger the system's own authorization request from the same execution path that will be used in testing: macOS will handle it correctly.
 * That one is pre-filled under "Privacy and Security → Accessibility", and you only need to turn the switch to on.
 */
function printGrantInstructions(ip) {
  console.log('');
  console.log('════════ 需要你操作一次（约 60 秒，此后永久固化） ════════');
  console.log('客机正在运行。用任意 VNC 客户端连上去（Finder → 前往 → 连接服务器）：');
  console.log(`  vnc://${ip}`);
  console.log(`  用户名 ${GUEST_USER}，密码 admin`);
  console.log('');
  console.log('在客机里打开 系统设置 → 隐私与安全性 → 辅助功能。');
  console.log('列表里应当已经出现一条刚刚被系统加进去的条目——把它的开关打开即可。');
  console.log('（不需要自己找路径添加；系统填进去的那一条才是正确的负责进程。）');
  console.log('══════════════════════════════════════════════════════');
}

/** Let macOS decide who to include in the accessibility list. */
function triggerAccessibilityPrompt(ip) {
  const helper = `${GUEST_REPO}/artifacts/desktop/native/mac-helper/pressay-mac-helper`;
  guestExec(
    ip,
    `printf '%s\\n' '{"id":"1","cmd":"request-accessibility"}' | ${shellQuote(helper)}`,
    { gui: true },
  );
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Use a real helper as a probe.
 *
 * No additional detection program required: The object under test can answer these two questions on its own, and its answers are consistent with subsequent...
 * Consistent results observed in contract testing—writing additional probes would only create a gap where the probe passes but the test fails.
 */
export function probeAccessibility(ip) {
  const helper = `${GUEST_REPO}/artifacts/desktop/native/mac-helper/pressay-mac-helper`;
  const command =
    `printf '%s\\n%s\\n' '{"id":"1","cmd":"permissions"}' '{"id":"2","cmd":"watch-keys"}' ` +
    `| ${shellQuote(helper)}`;
  const result = guestExec(ip, command, { gui: true });
  const output = `${result.stdout}${result.stderr}`.trim();
  if (result.status !== 0) return { ok: false, detail: `helper 没跑起来：${output.slice(0, 200)}` };

  const trusted = /"accessibility"\s*:\s*true/.test(output);
  const tapped = /"running"\s*:\s*true/.test(output);
  if (trusted && tapped) return { ok: true, detail: 'AXIsProcessTrusted 与 event tap 均成功' };
  return {
    ok: false,
    detail: `AX=${String(trusted)} eventTap=${String(tapped)}；原始输出 ${output.slice(0, 200)}`,
  };
}

function expectOk(result, message) {
  if (result.status !== 0) {
    throw new Error(`${message}：${(result.stderr ?? '').toString().trim()}`);
  }
}

export default main;
