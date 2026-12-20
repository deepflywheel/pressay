import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  missingDeclarationMessage,
  readWindowsHostDeclaration,
  WINDOWS_HOST_DECLARATION_PATH,
  windowsHostLabel,
} from './declaration.mjs';
import { hostFactsScript, judgeInteractiveSession, parseHostFacts } from './interactive.mjs';
import { createParallelsDriver, discoverParallelsWindowsGuest } from './parallels.mjs';
import {
  encodePowerShell,
  filePowerShellArgs,
  inlinePowerShellArgs,
  POWERSHELL_EXECUTABLE,
  POWERSHELL_INLINE_LIMIT,
  powerShellFileSource,
  powerShellQuote,
  withUtf8Console,
} from './powershell.mjs';
import { describeResult } from './run.mjs';
import { createSshDriver } from './ssh.mjs';

/**
 * Windows Execution Environment Observed by Access Control: The driver is selected by the local machine, and then it is wrapped into a session.
 * The access control system relies solely on the following primitives: PowerShell execution, this round’s temporary storage area, interactive sessions, fact probes, and round-trip self-checks.
 * Do not directly touch the commands within the driver, remote commands, or shared paths (the verification rules).
 */
export const ROUNDTRIP_MARKER = 'DF_WINDOWS_HOST_ROUNDTRIP_OK';

export function createWindowsHostDriver(declaration, options = {}) {
  return declaration.kind === 'ssh'
    ? createSshDriver(declaration, options)
    : createParallelsDriver(declaration, options);
}

/**
 * Declarations take precedence; in the absence of declarations, only one mechanical detection is performed—the only Windows guest in this Parallels list.
 * Neither one of them has a Windows execution environment; failures in bad declarations or detection commands should still be reported as errors, not ignored.
 */
export function resolveWindowsHost({
  declarationPath = WINDOWS_HOST_DECLARATION_PATH,
  driverOptions = {},
  discoverParallels = discoverParallelsWindowsGuest,
} = {}) {
  const declaration = readWindowsHostDeclaration({ declarationPath }) ?? discoverParallels();
  if (!declaration) throw new Error(missingDeclarationMessage(declarationPath));
  return Object.freeze({
    kind: declaration.kind,
    label: windowsHostLabel(declaration),
    declaration,
    driver: createWindowsHostDriver(declaration, driverOptions),
  });
}

export function createWindowsHostSession(host, { plan = null } = {}) {
  const { driver } = host;
  let scratch = null;
  let ordinal = 0;
  let closed = false;

  function scratchStaging() {
    if (!scratch) scratch = driver.createStaging('df-windows-host-session');
    return scratch;
  }

  async function stageScript(body) {
    const staging = scratchStaging();
    ordinal += 1;
    const name = `exec-${String(ordinal).padStart(3, '0')}.ps1`;
    writeFileSync(staging.hostPath(name), powerShellFileSource(body), 'utf8');
    await staging.pushFile(name);
    return { staging, guestPath: staging.guestPath(name) };
  }

  const session = {
    kind: host.kind,
    label: host.label,
    declaration: host.declaration,
    driver,
    plan,

    /**
     * Execute a PowerShell script. Choose between inline or temporary files according to the drive transfer requirements; long scripts and interactive sessions should always use -File.
     * Return { status, stdout, stderr, output, timedOut }, and never throw a remote non-zero exit.
     */
    async powershell(
      script,
      {
        executable = POWERSHELL_EXECUTABLE,
        echo = false,
        timeoutMs = 120_000,
        interactive = false,
        file = false,
        workingDirectory,
      } = {},
    ) {
      if (closed) throw new Error('Windows 执行环境会话已关闭');
      const body = withUtf8Console(script);
      const inline = encodePowerShell(body);
      const needsFile =
        driver.requiresScriptFile === true ||
        file ||
        interactive ||
        inline.length > POWERSHELL_INLINE_LIMIT;
      let result;
      if (interactive && driver.interactive) {
        const staged = await stageScript(body);
        result = await driver.interactive.run({
          executable,
          scriptGuestPath: staged.guestPath,
          scratch: staged.staging,
          workingDirectory,
          timeoutMs,
          echo,
        });
      } else {
        const prelude = workingDirectory
          ? `Set-Location -LiteralPath ${powerShellQuote(workingDirectory)}\n`
          : '';
        const finalBody = prelude ? withUtf8Console(`${prelude}${script}`) : body;
        const args = needsFile
          ? filePowerShellArgs((await stageScript(finalBody)).guestPath)
          : inlinePowerShellArgs(finalBody);
        result = await driver.runPowerShell({ executable, args, echo, timeoutMs });
      }
      return { ...result, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim() };
    },

    /**
     * The script has been placed in the temporary storage area. The caller needs to use the script file name when they own it.
     * The timeout cleanup for the installer probe is executed by matching the process with probe-<id>.ps1.
     */
    async powershellFile(
      guestScriptPath,
      {
        executable = POWERSHELL_EXECUTABLE,
        echo = false,
        timeoutMs = 120_000,
        interactive = false,
        workingDirectory,
      } = {},
    ) {
      if (closed) throw new Error('Windows 执行环境会话已关闭');
      const result =
        interactive && driver.interactive
          ? await driver.interactive.run({
              executable,
              scriptGuestPath: guestScriptPath,
              scratch: scratchStaging(),
              workingDirectory,
              timeoutMs,
              echo,
            })
          : await driver.runPowerShell({
              executable,
              args: filePowerShellArgs(guestScriptPath),
              echo,
              timeoutMs,
            });
      return { ...result, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim() };
    },

    /** Test-driven execution: Non-zero exit, timeout, or absence of expected markers will result in an error. */
    async run(script, { marker = null, label = 'PowerShell', ...options } = {}) {
      const result = await session.powershell(script, options);
      if (result.timedOut || result.status !== 0) {
        throw new Error(`${label} 失败（${describeResult(result)}）`);
      }
      if (marker && !result.stdout.includes(marker)) {
        throw new Error(`${label} 没有返回成功标记 ${marker}：${result.output}`);
      }
      return result;
    },

    createStaging(prefix) {
      if (closed) throw new Error('Windows 执行环境会话已关闭');
      return driver.createStaging(prefix);
    },

    async facts() {
      const result = await probeGuest(() =>
        session.run(hostFactsScript(), {
          label: '执行机事实探针',
          timeoutMs: 60_000,
        }),
      );
      return parseHostFacts(result.stdout);
    },

    /** Interaction Session Availability: Indicates that the user is logged in to the console and the screen is not locked; both conditions drive the same criteria. */
    async assertInteractiveSession(facts = null) {
      const verdict = judgeInteractiveSession(facts ?? (await session.facts()));
      if (!verdict.available) {
        throw new Error(`${host.label} 没有可用的交互会话：${verdict.reason}`);
      }
      return verdict;
    },

    /** Temporary storage area bidirectional round-trip: host write → push → executor rewrite → pull back comparison; both types of drives follow the same criteria. */
    async assertStagingRoundTrip() {
      const staging = session.createStaging('df-windows-host-roundtrip');
      try {
        const nonce = randomUUID();
        writeFileSync(staging.hostPath('ping.txt'), nonce, 'utf8');
        await staging.push();
        await session.run(
          [
            `$ping = (Get-Content -LiteralPath ${powerShellQuote(staging.guestPath('ping.txt'))} -Raw).Trim()`,
            `Set-Content -LiteralPath ${powerShellQuote(staging.guestPath('pong.txt'))} -Value ($ping + ':pong') -NoNewline -Encoding ascii`,
            `Write-Output '${ROUNDTRIP_MARKER}'`,
          ].join('\n'),
          { marker: ROUNDTRIP_MARKER, label: '暂存区往返', timeoutMs: 60_000 },
        );
        const local = path.join(staging.hostRoot, 'pong.pulled.txt');
        await staging.pull('pong.txt', local);
        const pulled = readFileSync(local, 'utf8').trim();
        if (pulled !== `${nonce}:pong`) {
          throw new Error(`暂存区往返内容不一致：期望 ${nonce}:pong，实际 ${pulled}`);
        }
        return { nonce };
      } finally {
        await staging.remove();
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      try {
        if (scratch) await scratch.remove();
      } finally {
        await driver.restore(plan);
      }
    },
  };
  return session;
}

/** Enter the execution environment and return to the session; the caller must call close() to restore the state and reclaim the temporary storage area. */
export async function openWindowsHost({
  declarationPath,
  driverOptions,
  host = null,
  readyTimeoutMs = 120_000,
} = {}) {
  const resolved = host ?? resolveWindowsHost({ declarationPath, driverOptions });
  const plan = await resolved.driver.enter({ readyTimeoutMs });
  return createWindowsHostSession(resolved, { plan });
}

export async function withWindowsHost(options, work) {
  const session = await openWindowsHost(options);
  try {
    return await work(session);
  } finally {
    await session.close();
  }
}

/**
 * Similar to preflight, this is a type of readiness check mechanism. It involves interactions with local tools, accessing various resources, handling necessary operations, and managing temporary storage areas. Interactive sessions are also available as an option.
 * Return report object; throw error if any check fails.
 */
export async function windowsHostDoctor({
  declarationPath,
  driverOptions,
  host = null,
  interactive = false,
  readyTimeoutMs = 60_000,
} = {}) {
  const resolved = host ?? resolveWindowsHost({ declarationPath, driverOptions });
  const probe = resolved.driver.probe();
  const session = await openWindowsHost({ host: resolved, readyTimeoutMs });
  try {
    const facts = await session.facts();
    const roundTrip = await session.assertStagingRoundTrip();
    const interactiveVerdict = judgeInteractiveSession(facts);
    if (interactive && !interactiveVerdict.available) {
      throw new Error(`${resolved.label} 没有可用的交互会话：${interactiveVerdict.reason}`);
    }
    return {
      kind: resolved.kind,
      label: resolved.label,
      probe,
      facts,
      roundTrip,
      interactive: interactiveVerdict,
    };
  } finally {
    await session.close();
  }
}

export function describeWindowsHost(report) {
  const { facts } = report;
  return (
    `${report.label}（${facts.computerName}，${facts.architecture}，PowerShell ${facts.powerShellVersion}，` +
    `交互会话：${report.interactive.available ? '可用' : `不可用——${report.interactive.reason}`}）`
  );
}

// Retry only the guest transport error on idempotent probes or isolated builds, never interactive actions.
export async function probeGuest(
  probe,
  wait = () => new Promise((resolve) => setTimeout(resolve, 2000)),
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await probe();
    } catch (error) {
      if (
        attempt >= 3 ||
        !/exit=255\s+PrlJob_(?:Wait|GetRetCode|GetResult): Invalid argument/u.test(error.message)
      )
        throw error;
      console.warn('[windows-host] Guest transport unavailable, retrying', attempt);
      await wait();
    }
  }
}
