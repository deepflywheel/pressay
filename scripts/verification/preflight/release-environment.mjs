#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { lookup } from 'node:dns/promises';
import { isIP, Socket } from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { devSmokePorts } from '../../distribution/transaction/dev-smoke.mjs';
import { formatPreflight, runPreflight } from '../../distribution/transaction/preflight.mjs';
import { WINDOWS_INTERFERING_SECURITY_PROCESSES } from '../../../apps/desktop/scripts/windows-package/windows-process-wait.mjs';
import { parsePressayReleasePlatforms, selectedPressayReleasePlatforms } from '../gates.mjs';

/**
 * Release environment check: the first step of a release verification. It looks only at the
 * machines as they are now and fails within seconds, naming the cause and the fix, instead of
 * letting a gate fail tens of minutes later. Every check runs; all problems are listed at once.
 */

const scriptPath = fileURLToPath(import.meta.url);
const gitRoot = path.resolve(path.dirname(scriptPath), '../../..');

/** Processes that must not run on the Windows host during a release round, with the reason and fix. */
export const WINDOWS_FORBIDDEN_PROCESSES = Object.freeze([
  {
    names: ['claude'],
    reason: 'Claude 会话占用剪贴板与前台焦点',
    fix: '退出执行机上的 Claude 桌面与 Claude Code',
  },
  {
    names: ['Docker Desktop', 'com.docker.backend'],
    reason: 'Docker Desktop 会拉起 WSL 虚拟机',
    fix: '退出 Docker Desktop',
  },
  {
    names: ['wsl', 'wslhost', 'vmmemWSL', 'vmmem'],
    reason: 'WSL 在运行（WSLg 会接管剪贴板）',
    fix: '在执行机运行 wsl --shutdown',
  },
  {
    names: ['msrdc'],
    reason: 'WSLg 的 msrdc 会抢走剪贴板，windows-helper 报 paste_not_consumed',
    fix: '在执行机运行 wsl --shutdown，确认 msrdc 已退出',
  },
  {
    names: WINDOWS_INTERFERING_SECURITY_PROCESSES,
    reason: '第三方安全软件会拖慢被结束进程的退出，windows-package 等待进程退出超时',
    fix: '在执行机退出并禁用该安全软件的主动防御，发布轮次内保持关闭',
  },
]);

/** A literal IP in the declaration breaks as soon as DHCP moves the host; the mDNS name follows it. */
export function assertWindowsHostAddress(declaration) {
  if (declaration?.kind !== 'ssh') return;
  if (isIP(declaration.host))
    throw new Error(`执行机声明写死了 IP ${declaration.host}，DHCP 换地址后连到错误的机器或连不上`);
}

const describeProcesses = (found) => {
  const byName = new Map();
  for (const item of found) byName.set(item.name, [...(byName.get(item.name) ?? []), item.id]);
  return [...byName]
    .map(([name, ids]) => (ids.length === 1 ? `${name}(${ids[0]})` : `${name} ×${ids.length}`))
    .join('、');
};

/** Judge the Windows process/clipboard proof; returns problems with their fixes. */
export function judgeWindowsReleaseEnvironment(proof) {
  const problems = [];
  const running = new Map();
  for (const item of proof.processes ?? []) {
    const key = String(item.name).toLowerCase();
    running.set(key, [...(running.get(key) ?? []), item]);
  }
  for (const rule of WINDOWS_FORBIDDEN_PROCESSES) {
    const found = rule.names.flatMap((name) => running.get(name.toLowerCase()) ?? []);
    if (found.length)
      problems.push({
        problem: `${rule.reason}：${describeProcesses(found)}`,
        fix: rule.fix,
      });
  }
  for (const service of proof.securityServices ?? [])
    problems.push({
      problem: `第三方安全软件服务在运行：${service}`,
      fix: '在执行机停用该安全软件（含开机自启），发布轮次内保持关闭',
    });
  const clipboard = proof.clipboard;
  if (!clipboard)
    problems.push({ problem: '交互会话没有返回剪贴板状态', fix: '登录执行机控制台会话并保持解锁' });
  else if (clipboard.openBy)
    problems.push({
      problem: `剪贴板正被 ${clipboard.openBy} 持续占用`,
      fix: '退出该进程后重跑；WSLg 的 msrdc 用 wsl --shutdown 结束',
    });
  return problems;
}

export function windowsProcessProofPowerShell() {
  const names = WINDOWS_FORBIDDEN_PROCESSES.flatMap((rule) => rule.names);
  const list = names.map((name) => `'${name.replaceAll("'", "''")}'`).join(', ');
  return `
$ErrorActionPreference = 'Stop'
$names = @(${list})
$processes = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $names -contains $_.ProcessName } |
  ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; id = $_.Id; session = $_.SessionId } })
$services = @(Get-Service -Name 'sysdiag', 'HipsDaemon', 'HRWSCCtrl' -ErrorAction SilentlyContinue |
  Where-Object { $_.Status -eq 'Running' } | ForEach-Object { $_.Name })
$proof = [pscustomobject]@{ processes = $processes; securityServices = $services }
Write-Output ('DF_WINDOWS_RELEASE_ENV:' + ($proof | ConvertTo-Json -Compress -Depth 4))
`;
}

/** Runs in the interactive session: the clipboard belongs to the logged-in desktop, not to SSH. */
export function windowsClipboardProofPowerShell() {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PressayClipboardProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetOpenClipboardWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
}
'@
$openBy = $null
$busy = 0
for ($i = 0; $i -lt 5; $i++) {
  $window = [PressayClipboardProbe]::GetOpenClipboardWindow()
  if ($window -ne [IntPtr]::Zero) {
    $busy++
    $owner = 0
    [void][PressayClipboardProbe]::GetWindowThreadProcessId($window, [ref]$owner)
    $process = Get-Process -Id $owner -ErrorAction SilentlyContinue
    $openBy = if ($process) { "$($process.ProcessName)($owner)" } else { "pid $owner" }
  }
  Start-Sleep -Milliseconds 200
}
if ($busy -lt 5) { $openBy = $null }
$proof = [pscustomobject]@{ openBy = $openBy }
Write-Output ('DF_WINDOWS_CLIPBOARD:' + ($proof | ConvertTo-Json -Compress))
`;
}

const proofFrom = (marker, stdout) => {
  const source = new RegExp(`${marker}:(\\{.*\\})`, 'u').exec(stdout)?.[1];
  if (!source) throw new Error(`执行机没有返回 ${marker}`);
  return JSON.parse(source);
};

function tcpReachable(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const fail = (message) => {
      socket.destroy();
      reject(new Error(message));
    };
    socket.setTimeout(timeoutMs, () => fail(`${host}:${port} ${timeoutMs / 1000} 秒内无响应`));
    socket.once('error', (error) =>
      fail(`${host}:${port} 连接失败：${error.code ?? error.message}`),
    );
    socket.connect(port, host, () => {
      socket.end();
      resolve();
    });
  });
}

function portListener(port) {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pid = /^p(\d+)$/mu.exec(out)?.[1];
    const command = /^c(.+)$/mu.exec(out)?.[1];
    return pid ? `${command ?? '未知进程'}(${pid})` : null;
  } catch {
    return null;
  }
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = new Socket();
    socket.setTimeout(1_000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
    socket.connect(port, '127.0.0.1', () => {
      socket.destroy();
      resolve(true);
    });
  });
}

/** Local dev-stack ports: another session's dev stack on them breaks the release dev smoke. */
export function localPortCheck({
  ports = Object.values(devSmokePorts),
  inUse = portInUse,
  holder = portListener,
} = {}) {
  return {
    name: '本机开发栈端口空闲',
    fix: '停掉占用端口的开发栈（pnpm run pressay:dev:stop，或结束列出的进程），再重跑发布验收。',
    run: async () => {
      const busy = [];
      for (const port of ports)
        if (await inUse(port)) busy.push(`${port}${holder(port) ? ` ← ${holder(port)}` : ''}`);
      if (busy.length) throw new Error(`端口被占用：${busy.join('、')}`);
    },
  };
}

// A local, plan-bound approval can only cover the explicitly named Huorong
// processes for this Windows + Android release. Keep the full diagnostic.
export function authorizedHuorongException(plan, approval, identity) {
  return Boolean(
    plan &&
    approval &&
    identity.platform === 'win32' &&
    identity.host === identity.node + '.local' &&
    approval.node === identity.node &&
    approval.rule === 'huorong-running' &&
    approval.approved === true &&
    plan.version === '1.8.1' &&
    approval.version === plan.version &&
    plan.selection === 'windows,android' &&
    identity.platforms === 'android,windows' &&
    approval.plan === plan.id &&
    /^[a-f0-9]{12}-[a-f0-9]{12}$/u.test(plan.id) &&
    approval.head === plan.head &&
    identity.head === plan.head &&
    plan.id.startsWith(plan.head.slice(0, 12)) &&
    approval.approvedAt === '2026-12-25T02:39:22Z' &&
    identity.now >= Date.parse(approval.approvedAt) &&
    identity.now - Date.parse(approval.approvedAt) < 86400000,
  );
}

function localApproval(declaration) {
  const root = path.join(gitRoot, 'artifacts/releases');
  const file = path.join(root, 'huorong-approval.json');
  if (process.platform !== 'win32' || !existsSync(file) || declaration?.kind !== 'ssh')
    return false;
  const plan = JSON.parse(readFileSync(path.join(root, 'workflow.json'), 'utf8'));
  const approval = JSON.parse(readFileSync(file, 'utf8'));
  return authorizedHuorongException(plan, approval, {
    platform: process.platform,
    node: hostname().toLowerCase(),
    host: declaration.host,
    head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: gitRoot, encoding: 'utf8' }).trim(),
    platforms: selectedPressayReleasePlatforms()?.join(','),
    now: Date.now(),
  });
}

export function judgeApprovedEnvironment(proof, approved, log = console.warn) {
  const all = judgeWindowsReleaseEnvironment(proof);
  if (!approved || !all.length) return all;
  const rest = {
    ...proof,
    processes: proof.processes?.filter(
      (p) => !['hipsdaemon', 'hipstray', 'wsctrlsvc', 'usysdiag'].includes(p.name.toLowerCase()),
    ),
    securityServices: proof.securityServices?.filter(
      (s) => !['hipsdaemon', 'hrwscctrl', 'sysdiag'].includes(s.toLowerCase()),
    ),
  };
  if (
    rest.processes?.length !== proof.processes?.length ||
    rest.securityServices?.length !== proof.securityServices?.length
  )
    log(
      '[Pressay 1.8.1] 已授权本轮火绒运行例外，其他检查仍执行。原始诊断 ' +
        all.map((x) => x.problem).join(' / '),
    );
  return judgeWindowsReleaseEnvironment(rest);
}

export function windowsHostChecks({
  resolve = async () => {
    const { resolveWindowsHost } =
      await import('../../../scripts/toolchain/scripts/windows-host/channel.mjs');
    return resolveWindowsHost();
  },
  open = async (host) => {
    const { openWindowsHost } =
      await import('../../../scripts/toolchain/scripts/windows-host/channel.mjs');
    return openWindowsHost({ host, readyTimeoutMs: 20_000 });
  },
  resolveName = (name) => lookup(name, { all: true }),
  connect = tcpReachable,
} = {}) {
  let hostPromise, reachablePromise;
  const host = () => (hostPromise ??= resolve());
  const address = {
    name: 'Windows 执行机地址可解析且可达',
    fix:
      '执行机声明 ~/.config/deepflywheel/windows-host/config.json 的 host 用 mDNS 名（<机器名>.local），' +
      '不写 IP；确认执行机开机、与本机同网段且 OpenSSH 服务在运行。',
    timeoutMs: 10_000,
    run: () =>
      (reachablePromise ??= (async () => {
        const { declaration } = await host();
        if (declaration.kind !== 'ssh') return;
        assertWindowsHostAddress(declaration);
        const resolved = await resolveName(declaration.host).catch((error) => {
          throw new Error(`${declaration.host} 无法解析：${error.code ?? error.message}`);
        });
        // mDNS often answers a scope-less link-local IPv6 address first; try IPv4 before it.
        const addresses = [resolved]
          .flat()
          .sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1));
        const errors = [];
        for (const { address: ip } of addresses) {
          try {
            await connect(ip, declaration.port ?? 22, 3_000);
            return;
          } catch (error) {
            errors.push(error.message);
          }
        }
        throw new Error(errors.join('；') || `${declaration.host} 没有可用地址`);
      })()),
  };
  const state = {
    name: 'Windows 执行机无干扰进程且剪贴板空闲',
    fix: '按列出的问题逐项处理执行机后重跑；需要已登录且未锁屏的控制台会话。',
    timeoutMs: 90_000,
    run: async () => {
      // An unreachable host is reported once by the address check; do not wait out SSH retries.
      await address.run().catch(() => {
        throw new Error('执行机不可达，未检查进程与剪贴板');
      });
      const session = await open(await host());
      try {
        await session.assertInteractiveSession();
        const processes = proofFrom(
          'DF_WINDOWS_RELEASE_ENV',
          (
            await session.run(windowsProcessProofPowerShell(), {
              label: '执行机进程探针',
              timeoutMs: 30_000,
            })
          ).stdout,
        );
        const clipboard = proofFrom(
          'DF_WINDOWS_CLIPBOARD',
          (
            await session.run(windowsClipboardProofPowerShell(), {
              label: '执行机剪贴板探针',
              interactive: true,
              timeoutMs: 30_000,
            })
          ).stdout,
        );
        const problems = judgeApprovedEnvironment(
          { ...processes, clipboard },
          localApproval((await host()).declaration),
        );
        if (problems.length)
          throw new Error(
            problems.map((item) => `${item.problem}（修法：${item.fix}）`).join('；'),
          );
      } finally {
        await session.close();
      }
    },
  };
  return [address, state];
}

export function releaseEnvironmentChecks(platforms, overrides = {}) {
  const windows = platforms === null || platforms.includes('windows');
  return [
    localPortCheck(overrides.local),
    ...(windows ? windowsHostChecks(overrides.windows) : []),
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const index = process.argv.indexOf('--platforms');
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  const platforms =
    value === undefined
      ? selectedPressayReleasePlatforms()
      : value === 'all'
        ? null
        : parsePressayReleasePlatforms(value);
  process.chdir(gitRoot);
  const report = await runPreflight(releaseEnvironmentChecks(platforms));
  process.stdout.write(`${formatPreflight(report)}\n`);
  if (report.failures.length) process.exitCode = 1;
}
