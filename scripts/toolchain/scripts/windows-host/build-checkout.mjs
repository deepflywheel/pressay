import { execFileSync } from 'node:child_process';

import { powerShellQuote } from './powershell.mjs';

/**
 * Build repository for the execution machine construction (the verification rules「Execution Machine Construction」).
 *
 * The host is only responsible for sending the current HEAD to the executor and ensuring that both sides have the same source code. The installation of dependencies, building, and signing are all completed on the executor itself.
 * The build repository is located in the local data directory of the current user of the executor, and is independent of the manually checked-out repository (repoRoot).
 * The shorter path is to leave a buffer of 260 characters on Windows for the deep paths of node_modules.
 */
const STATE_MARKER = 'DF_WINDOWS_BUILD_CHECKOUT_STATE:';
const READY_MARKER = 'DF_WINDOWS_BUILD_CHECKOUT_READY:';
const SHA = /^[0-9a-f]{40}$/u;

/** PowerShell snippet: Execute the root directory of the on-premise build repository. */
export const WINDOWS_BUILD_CHECKOUT_ROOT = "(Join-Path $env:LOCALAPPDATA 'df-build\\repo')";

/**
 * Original commands are executed under "Continue", success or failure is determined solely by the exit code: PowerShell 5.1 under "Stop" will handle git/pnpm
 * The progress written to stderr is wrapped into an error log and the script is aborted, while that is just normal output.
 */
export const INVOKE_NATIVE_FUNCTION = String.raw`
function Invoke-Native([string]$Label, [string]$File, [string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $File @Arguments 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($code -ne 0) { throw ($Label + ' failed:' + $code) }
}
`;

export function hostHead(gitRoot) {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: gitRoot,
    encoding: 'utf8',
  }).trim();
  if (!SHA.test(head)) throw new Error(`宿主 HEAD 无效：${head}`);
  return head;
}

/** This build only includes the submitted HEAD: uncommitted changes in the host workspace will not appear on the executor and cannot be considered verified. */
export function assertCommittedHostTree(gitRoot) {
  const status = execFileSync('git', ['status', '--porcelain'], {
    cwd: gitRoot,
    encoding: 'utf8',
  }).trim();
  if (status) {
    throw new Error(
      `Windows 本机构建只构建已提交的 HEAD，宿主工作区有未提交改动：\n${status.split('\n').slice(0, 20).join('\n')}`,
    );
  }
}

/** Current status of build repository: If not exist, create an empty repository and disable line conversion. Return its current HEAD and whether there are existing target commits. */
export function checkoutStateScript(head) {
  assertSha(head);
  return [
    "$ErrorActionPreference = 'Stop'",
    INVOKE_NATIVE_FUNCTION,
    `$root = ${WINDOWS_BUILD_CHECKOUT_ROOT}`,
    'New-Item -ItemType Directory -Path $root -Force | Out-Null',
    'Set-Location -LiteralPath $root',
    "if (-not (Test-Path -LiteralPath (Join-Path $root '.git'))) {",
    "  Invoke-Native 'git init' 'git' @('init', '--quiet')",
    '}',
    // The line break conversion will make the source code on the executor different from that of the host byte by byte, and the source list will also be distorted accordingly.
    "Invoke-Native 'git config' 'git' @('config', 'core.autocrlf', 'false')",
    "Invoke-Native 'git config' 'git' @('config', 'advice.detachedHead', 'false')",
    "$previous = $ErrorActionPreference; $ErrorActionPreference = 'Continue'",
    // Using ^0 instead of ^{commit} for committing: MSYS git is called by Windows processes, and the curly braces are expanded first, so ^{commit} becomes ^commit.
    "$current = (& git rev-parse --verify --quiet 'HEAD^0' 2>$null)",
    `& git cat-file -e '${head}^0' 2>$null`,
    '$hasTarget = ($LASTEXITCODE -eq 0)',
    '$ErrorActionPreference = $previous',
    "if (-not $current) { $current = '' }",
    `Write-Output ('${STATE_MARKER}' + (@{ root = $root; head = "$current".Trim(); hasTarget = $hasTarget } | ConvertTo-Json -Compress))`,
  ].join('\n');
}

export function parseCheckoutState(output) {
  const line = String(output)
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .find((item) => item.startsWith(STATE_MARKER));
  if (!line) throw new Error(`执行机构建仓库探测没有返回状态：${String(output).trim()}`);
  const state = JSON.parse(line.slice(STATE_MARKER.length));
  if (typeof state.root !== 'string' || !/^[A-Za-z]:\\/u.test(state.root)) {
    throw new Error(`执行机构建仓库路径无效：${String(state.root)}`);
  }
  if (state.head && !SHA.test(state.head))
    throw new Error(`执行机构建仓库 HEAD 无效：${state.head}`);
  return Object.freeze({
    root: state.root,
    head: state.head || null,
    hasTarget: state.hasTarget === true,
  });
}

/**
 * Only the executable part is moved: The executor already has a target submission, so no bundle is created; the host recognizes the current HEAD of the executor and creates an incremental version.
 * Otherwise (cold start or execution engine stuck on a submission not recognized by the host) create a copy of the history.
 */
export function bundlePlan({ head, remote, hostHasCommit }) {
  assertSha(head);
  if (remote.hasTarget) return null;
  if (remote.head && hostHasCommit(remote.head)) return ['HEAD', `^${remote.head}`];
  return ['HEAD'];
}

export function hostHasCommit(gitRoot, sha) {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: gitRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function createHostBundle(gitRoot, destination, revisions) {
  execFileSync('git', ['bundle', 'create', '--quiet', destination, ...revisions], {
    cwd: gitRoot,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

/**
 * Extract the target submission and prove that it is the HEAD for this round of hosting. The dependency directories should be retained across rounds to avoid cold starts in each round.
 * All ignored build artifacts should be cleared. The old dist or old installer must not be used to replace the current source code.
 */
export function checkoutTargetScript({ root, head, bundleGuestPath = null }) {
  assertSha(head);
  return [
    "$ErrorActionPreference = 'Stop'",
    INVOKE_NATIVE_FUNCTION,
    `Set-Location -LiteralPath ${powerShellQuote(root)}`,
    ...(bundleGuestPath
      ? [
          `Invoke-Native 'git fetch bundle' 'git' @('fetch', '--quiet', ${powerShellQuote(bundleGuestPath)}, 'HEAD')`,
        ]
      : []),
    `Invoke-Native 'git checkout' 'git' @('checkout', '--quiet', '--detach', '--force', '${head}')`,
    "Invoke-Native 'git clean' 'git' @('clean', '-ffdxq', '-e', 'node_modules')",
    '$actual = (& git rev-parse HEAD).Trim()',
    `if ($actual -ne '${head}') { throw ('build_checkout_head_mismatch:' + $actual) }`,
    '$dirty = (& git status --porcelain) -join "`n"',
    "if ($dirty) { throw ('build_checkout_dirty:' + $dirty) }",
    '$autocrlf = (& git config core.autocrlf)',
    "if ($autocrlf -ne 'false') { throw ('build_checkout_autocrlf:' + $autocrlf) }",
    `Write-Output ('${READY_MARKER}' + $actual)`,
  ].join('\n');
}

export function assertCheckoutReady(output, head) {
  const line = String(output)
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .find((item) => item.startsWith(READY_MARKER));
  if (!line) throw new Error(`执行机构建仓库没有确认就绪：${String(output).trim()}`);
  const actual = line.slice(READY_MARKER.length);
  if (actual !== head) throw new Error(`执行机构建仓库 HEAD ${actual} 与宿主 ${head} 不一致`);
}

/**
 * Synchronize the host HEAD with the actuator to create a repository, and return the root of the repository on the actuator.
 * No persistent sessions (executing PowerShell, temporary directory transfers), no use of ssh/scp or shared paths.
 */
export async function syncWindowsBuildCheckout(session, { gitRoot, log = () => {} }) {
  assertCommittedHostTree(gitRoot);
  const head = hostHead(gitRoot);
  const probe = await session.run(checkoutStateScript(head), {
    label: '执行机构建仓库探测',
    timeoutMs: 120_000,
  });
  const remote = parseCheckoutState(probe.stdout);
  const revisions = bundlePlan({
    head,
    remote,
    hostHasCommit: (sha) => hostHasCommit(gitRoot, sha),
  });
  let bundleGuestPath = null;
  const staging = revisions ? session.createStaging('df-windows-build-bundle') : null;
  try {
    if (revisions) {
      createHostBundle(gitRoot, staging.hostPath('head.bundle'), revisions);
      log(
        `[windows-build] 同步 ${head.slice(0, 12)} 到执行机（${revisions.length > 1 ? '增量' : '整份历史'}）`,
      );
      await staging.pushFile('head.bundle');
      bundleGuestPath = staging.guestPath('head.bundle');
    } else {
      log(`[windows-build] 执行机已有 ${head.slice(0, 12)}，无需搬运`);
    }
    const ready = await session.run(
      checkoutTargetScript({ root: remote.root, head, bundleGuestPath }),
      {
        label: '执行机构建仓库检出',
        timeoutMs: 600_000,
      },
    );
    assertCheckoutReady(ready.stdout, head);
  } finally {
    if (staging) await staging.remove();
  }
  return Object.freeze({ root: remote.root, head });
}

function assertSha(value) {
  if (!SHA.test(value ?? '')) throw new Error(`提交号无效：${String(value)}`);
}
