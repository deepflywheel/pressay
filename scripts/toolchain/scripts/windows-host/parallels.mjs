import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import {
  filePowerShellArgs,
  inlinePowerShellArgs,
  powerShellFileSource,
  powerShellQuote,
  windowsJoin,
  withUtf8Console,
} from './powershell.mjs';
import { runCommand, sleep } from './run.mjs';

/**
 * Parallels Desktop Driver: The native guest machine is executed through `prlctl exec --current-user`, naturally in the logged-in user session;
 * The temporary storage area is located in product artifacts, accessible via UNC sharing on the host's Home.
 *
 * This is the only place in the repository where `prlctl` and `\\Mac\Home` are allowed to appear (the verification rules).
 */
export const PARALLELS_SHARED_HOME = '\\\\Mac\\Home';

/** Derive the entry and exit actions of this round from `prlctl status`. */
export function windowsGuestPowerPlan(statusOutput) {
  const state = /\b(running|stopped|suspended|paused)\b/u.exec(statusOutput)?.[1];
  if (!state) {
    throw new Error(`无法判定 Windows 客机电源状态：${statusOutput.trim()}`);
  }
  if (state === 'paused') {
    throw new Error('Windows 客机处于 paused：不接管该状态，请先手工 resume 或 stop');
  }
  if (state === 'stopped') return { state, enter: 'start', restore: 'stop' };
  if (state === 'suspended') return { state, enter: 'resume', restore: 'suspend' };
  return { state, enter: null, restore: null };
}

export function parallelsExecArgs(vm, executable, powershellArgs) {
  return ['exec', vm, '--current-user', executable, ...powershellArgs];
}

/** The path mapping within the host's Home is a UNC path that is visible to the client; paths outside of Home are not visible to the client. */
export function parallelsSharedPath(hostPath, homeDirectory = homedir()) {
  const relative = path.relative(homeDirectory, hostPath);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Parallels 共享路径必须位于用户 Home：${hostPath}`);
  }
  return `${PARALLELS_SHARED_HOME}\\${relative.split(path.sep).join('\\')}`;
}

/** `prlctl list --all --info --json` The list contains the names of aircraft with Windows as the operating system; the OS field is a mechanical criterion, not guessed based on names. */
export function parallelsWindowsGuestNames(output) {
  let inventory;
  try {
    inventory = JSON.parse(output);
  } catch (error) {
    throw new Error('prlctl list 没有返回有效 JSON', { cause: error });
  }
  if (!Array.isArray(inventory)) throw new Error('prlctl list 返回值不是客机清单');
  return inventory
    .filter((vm) =>
      String(vm?.OS ?? vm?.os ?? '')
        .toLowerCase()
        .startsWith('win'),
    )
    .map((vm) => vm?.Name ?? vm?.name)
    .filter((name) => typeof name === 'string' && name !== '');
}

/**
 * Mechanical detection without a declared file: No prlctl found in PATH, meaning "No Parallels"; prlctl exists but the inventory command fails
 * The execution environment failed, not a lack of it; only one Windows host was listed in the inventory, so it was selected. Multiple hosts must be specified in the declaration.
 */
export function discoverParallelsWindowsGuest({ run = spawnSync, which = '/usr/bin/which' } = {}) {
  const found = run(which, ['prlctl'], { encoding: 'utf8' });
  if (found.error) throw found.error;
  if (found.status !== 0) return null;
  const listed = run('prlctl', ['list', '--all', '--info', '--json'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (listed.error) throw listed.error;
  if (listed.status !== 0) {
    throw new Error(
      `prlctl list 失败（exit=${String(listed.status)}）：${(listed.stderr || listed.stdout || '').trim()}`,
    );
  }
  const names = parallelsWindowsGuestNames(listed.stdout);
  if (names.length === 0) return null;
  if (names.length > 1) {
    throw new Error(
      `本机 Parallels 有多台 Windows 客机（${names.join('、')}），必须在声明文件里用 vm 指定一台`,
    );
  }
  return Object.freeze({ kind: 'parallels', vm: names[0], discovered: true });
}

export function createParallelsDriver(
  declaration,
  { run = spawnSync, exec = runCommand, homeDirectory = homedir(), which = '/usr/bin/which' } = {},
) {
  const { vm } = declaration;
  const label = `Parallels 客机「${vm}」`;
  const stagingParent = path.resolve(
    import.meta.dirname,
    '../../../../artifacts/commands/windows-host/staging',
  );

  function status() {
    const result = run('prlctl', ['status', vm], { encoding: 'utf8', timeout: 20_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `Windows 客机不存在或 prlctl 不可用：${vm}\n${result.stderr || result.stdout || ''}`.trim(),
      );
    }
    return result.stdout;
  }

  async function runPowerShell({ executable, args, echo = false, timeoutMs = 120_000 }) {
    const cache = path.resolve(import.meta.dirname, '../../../../node_modules/.cache/windows-host');
    const directories = {
      TEMP: path.resolve(import.meta.dirname, '../../../../artifacts/commands/windows-host/tmp'),
      DOTNET_CLI_HOME: path.join(cache, 'dotnet'),
      NUGET_PLUGINS_CACHE_PATH: path.join(cache, 'nuget-plugins'),
      DOTNET_BUNDLE_EXTRACT_BASE_DIR: path.join(cache, 'bundles'),
    };
    const setup = [
      "if (!$env:NUGET_PACKAGES) { $env:NUGET_PACKAGES = Join-Path $env:USERPROFILE '.nuget\\packages' }",
      "if (!$env:NUGET_HTTP_CACHE_PATH) { $env:NUGET_HTTP_CACHE_PATH = Join-Path $env:LOCALAPPDATA 'NuGet\\v3-cache' }",
      "if (!$env:NUGET_SCRATCH) { $env:NUGET_SCRATCH = Join-Path ([IO.Path]::GetTempPath()) 'NuGetScratch' }",
      `$env:RestoreConfigFile = ${powerShellQuote(parallelsSharedPath(path.resolve(import.meta.dirname, '../../../development/cache/NuGet.Config'), homeDirectory))}`,
    ];
    for (const [name, hostPath] of Object.entries(directories)) {
      mkdirSync(hostPath, { recursive: true });
      setup.push(`$env:${name} = ${powerShellQuote(parallelsSharedPath(hostPath, homeDirectory))}`);
      setup.push(`[IO.Directory]::CreateDirectory($env:${name}) | Out-Null`);
    }
    const launch = withUtf8Console(
      [
        ...setup,
        '$env:TMP = $env:TEMP',
        `$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'`,
        `$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'`,
        `$env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = 'true'`,
        `& ${powerShellQuote(executable)} @(${args.map(powerShellQuote).join(', ')})`,
        'exit $LASTEXITCODE',
      ].join('\n'),
    );
    mkdirSync(stagingParent, { recursive: true });
    const bootstrap = mkdtempSync(path.join(stagingParent, 'rpc-'));
    const launcher = path.join(bootstrap, 'launch.ps1');
    try {
      writeFileSync(launcher, powerShellFileSource(launch), 'utf8');
      return await exec(
        'prlctl',
        parallelsExecArgs(
          vm,
          executable,
          filePowerShellArgs(parallelsSharedPath(launcher, homeDirectory)),
        ),
        { echo, timeoutMs },
      );
    } finally {
      rmSync(bootstrap, { recursive: true, force: true });
    }
  }

  async function waitReady(timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await runPowerShell({
        executable: 'powershell.exe',
        args: inlinePowerShellArgs(withUtf8Console("Write-Output 'DF_WINDOWS_HOST_READY'")),
        timeoutMs: 20_000,
      });
      if (last.status === 0 && last.stdout.includes('DF_WINDOWS_HOST_READY')) return;
      await sleep(2_000);
    }
    throw new Error(
      `Windows 客机没有在 ${String(Math.round(timeoutMs / 1000))} 秒内进入可执行状态：${vm}` +
        `${last ? `\n${last.stderr || last.stdout}` : ''}`.trimEnd(),
    );
  }

  async function waitForPowerState(state, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    const expected = new RegExp(`\\b${state}\\b`, 'u');
    while (Date.now() < deadline) {
      const result = run('prlctl', ['status', vm], { encoding: 'utf8', timeout: 10_000 });
      if (result.status === 0 && expected.test(result.stdout)) return;
      await sleep(1_000);
    }
    throw new Error(`Windows 客机没有在 120 秒内回到 ${state}：${vm}`);
  }

  async function restorePower(power) {
    if (!power?.restore) return;
    const args = power.restore === 'stop' ? ['stop', vm, '--acpi'] : ['suspend', vm];
    run('prlctl', args, { encoding: 'utf8', stdio: 'inherit', timeout: 300_000 });
    await waitForPowerState(power.state);
  }

  return Object.freeze({
    kind: 'parallels',
    // The long inline commands of prlctl can be suspended before execution; session scripts use verified shared temporary files uniformly.
    requiresScriptFile: true,
    label,
    declaration,
    interactive: null,

    /** Local tool vs. guest machine existence: No guest machine is started. */
    probe() {
      const found = run(which, ['prlctl'], { encoding: 'utf8' });
      if (found.error) throw found.error;
      if (found.status !== 0)
        throw new Error('PATH 上没有 prlctl，本机声明了 Parallels 客机却没有 Parallels Desktop');
      const power = windowsGuestPowerPlan(status());
      return { powerState: power.state };
    },

    async enter({ readyTimeoutMs = 120_000 } = {}) {
      const power = windowsGuestPowerPlan(status());
      if (power.enter) {
        const entered = run('prlctl', [power.enter, vm], { stdio: 'inherit' });
        if (entered.status !== 0) throw new Error(`Windows 客机 ${power.enter} 失败：${vm}`);
      }
      try {
        await waitReady(readyTimeoutMs);
        return power;
      } catch (error) {
        try {
          await restorePower(power);
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Windows 准备与状态还原均失败');
        }
        throw error;
      }
    },

    /**
     * Restore the current power state. The restoration action either writes the memory to disk or performs an ACPI shutdown. The time taken depends on the size of the memory in the guest machine.
     * The criterion is the final power state of the passenger aircraft, not how quickly prlctl returns.
     */
    async restore(power) {
      await restorePower(power);
    },

    waitReady,
    runPowerShell,

    createStaging(prefix) {
      mkdirSync(stagingParent, { recursive: true });
      const hostRoot = mkdtempSync(path.join(stagingParent, `${prefix}-`));
      const guestRoot = parallelsSharedPath(hostRoot, homeDirectory);
      return Object.freeze({
        hostRoot,
        guestRoot,
        guestPath: (relative) => windowsJoin(guestRoot, relative),
        hostPath: (relative) =>
          path.join(
            hostRoot,
            ...String(relative)
              .split(/[\\/]+/u)
              .filter(Boolean),
          ),
        async prepare() {},
        async push() {},
        async pushFile() {},
        async pull(relative, destination) {
          const source = path.join(
            hostRoot,
            ...String(relative)
              .split(/[\\/]+/u)
              .filter(Boolean),
          );
          mkdirSync(path.dirname(destination), { recursive: true });
          if (statSync(source).isDirectory()) {
            cpSync(source, destination, { recursive: true, force: true });
          } else {
            copyFileSync(source, destination);
          }
        },
        async remove() {
          rmSync(hostRoot, { recursive: true, force: true });
        },
      });
    },
  });
}
