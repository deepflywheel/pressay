#!/usr/bin/env node
/**
 * Manual entry point for the Windows execution environment (root command pressay:ops:windows-host).
 *
 *   doctor [--interactive]                       A readiness check that is same origin as preflight
 *   exec [--interactive] [--cwd <remote_directory>] [--timeout <seconds>] [--file <local.ps1>] [--] <PowerShell...>
 *   push <local path> <remote path>                 Copy to any path on the executor via the temporary storage area
 *   pull <remote_path> <local_path>              Copy from any path on the executor back to the host
 *
 * Share the validation check's driver and session, with no separate connection or decision logic here.
 */
import { copyFileSync, cpSync, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  describeWindowsHost,
  resolveWindowsHost,
  windowsHostDoctor,
  withWindowsHost,
} from './channel.mjs';
import { SHELL_NEUTRAL_WINDOWS_PATH } from './declaration.mjs';
import { powerShellQuote } from './powershell.mjs';

const scriptPath = fileURLToPath(import.meta.url);

export function parseCliArguments(argv) {
  // pnpm will directly pass `--` in `pnpm run <script> -- <args>` to the script, and `--` at the command location serves only as a separator.
  const [command, ...rest] = argv[0] === '--' ? argv.slice(1) : argv;
  const options = { interactive: false, cwd: null, timeoutSeconds: null, file: null };
  const positional = [];
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--') {
      positional.push(...rest.slice(index + 1));
      break;
    }
    if (argument === '--interactive') {
      options.interactive = true;
    } else if (argument === '--cwd' || argument === '--timeout' || argument === '--file') {
      const value = rest[index + 1];
      if (value === undefined) throw new Error(`${argument} 需要一个值`);
      index += 1;
      if (argument === '--cwd') options.cwd = value;
      else if (argument === '--file') options.file = value;
      else {
        options.timeoutSeconds = Number(value);
        if (!Number.isFinite(options.timeoutSeconds) || options.timeoutSeconds <= 0) {
          throw new Error(`--timeout 必须是正数秒：${value}`);
        }
      }
    } else if (argument.startsWith('--')) {
      throw new Error(`未知选项：${argument}`);
    } else {
      positional.push(argument);
    }
  }
  return { command: command ?? null, options, positional };
}

function assertGuestPath(value, label) {
  if (!SHELL_NEUTRAL_WINDOWS_PATH.test(value)) {
    throw new Error(
      `${label} 必须是只含 ASCII 字母、数字、_、-、. 与反斜杠的 Windows 绝对路径：${value}`,
    );
  }
  return value;
}

function usage() {
  return [
    '用法：',
    '  pressay:ops:windows-host -- doctor [--interactive]',
    '  pressay:ops:windows-host -- exec [--interactive] [--cwd <远程目录>] [--timeout <秒>] [--file <本地 .ps1>] [--] <PowerShell...>',
    '  pressay:ops:windows-host -- push <本地路径> <远程路径>',
    '  pressay:ops:windows-host -- pull <远程路径> <本地路径>',
  ].join('\n');
}

async function doctor(options) {
  const report = await windowsHostDoctor({ interactive: options.interactive });
  process.stdout.write(`[windows-host] ${describeWindowsHost(report)}\n`);
  process.stdout.write(`[windows-host] 暂存区往返通过（${report.roundTrip.nonce}）。\n`);
  return 0;
}

async function exec(options, positional) {
  let script;
  if (options.file) {
    script = readFileSync(options.file, 'utf8').replace(/^﻿/u, '');
  } else if (positional.length > 0) {
    script = positional.join(' ');
  } else {
    throw new Error('exec 需要 PowerShell 脚本：位置参数或 --file');
  }
  const host = resolveWindowsHost();
  const workingDirectory = options.cwd ?? host.declaration.repoRoot ?? undefined;
  if (workingDirectory) assertGuestPath(workingDirectory, '工作目录');
  return withWindowsHost({ host }, async (session) => {
    const result = await session.powershell(script, {
      echo: true,
      interactive: options.interactive,
      workingDirectory,
      timeoutMs: (options.timeoutSeconds ?? 600) * 1000,
      file: Boolean(options.file),
    });
    if (result.timedOut) {
      process.stderr.write('[windows-host] 命令超时\n');
      return 124;
    }
    return result.status ?? 1;
  });
}

async function push(positional) {
  const [local, remote] = positional;
  if (!local || !remote) throw new Error('push 需要 <本地路径> <远程路径>');
  assertGuestPath(remote, '远程路径');
  if (!existsSync(local)) throw new Error(`本地路径不存在：${local}`);
  return withWindowsHost({}, async (session) => {
    const staging = session.createStaging('df-windows-host-push');
    try {
      const name = path.basename(local);
      if (statSync(local).isDirectory()) {
        cpSync(local, staging.hostPath(name), { recursive: true });
      } else {
        copyFileSync(local, staging.hostPath(name));
      }
      await staging.push();
      await session.run(
        [
          `$parent = Split-Path -Parent ${powerShellQuote(remote)}`,
          'if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }',
          `Copy-Item -LiteralPath ${powerShellQuote(staging.guestPath(name))} -Destination ${powerShellQuote(remote)} -Recurse -Force`,
          "Write-Output 'DF_WINDOWS_HOST_PUSHED'",
        ].join('\n'),
        { marker: 'DF_WINDOWS_HOST_PUSHED', label: `push ${remote}` },
      );
      process.stdout.write(`[windows-host] 已推送 ${local} → ${remote}\n`);
      return 0;
    } finally {
      await staging.remove();
    }
  });
}

async function pull(positional) {
  const [remote, local] = positional;
  if (!remote || !local) throw new Error('pull 需要 <远程路径> <本地路径>');
  assertGuestPath(remote, '远程路径');
  return withWindowsHost({}, async (session) => {
    const staging = session.createStaging('df-windows-host-pull');
    try {
      await staging.prepare();
      await session.run(
        [
          `Copy-Item -LiteralPath ${powerShellQuote(remote)} -Destination ${powerShellQuote(staging.guestPath('payload'))} -Recurse -Force`,
          "Write-Output 'DF_WINDOWS_HOST_COPIED'",
        ].join('\n'),
        { marker: 'DF_WINDOWS_HOST_COPIED', label: `pull ${remote}` },
      );
      await staging.pull('payload', path.resolve(local));
      process.stdout.write(`[windows-host] 已拉回 ${remote} → ${local}\n`);
      return 0;
    } finally {
      await staging.remove();
    }
  });
}

export async function main(argv) {
  const { command, options, positional } = parseCliArguments(argv);
  switch (command) {
    case 'doctor':
      return doctor(options);
    case 'exec':
      return exec(options, positional);
    case 'push':
      return push(positional);
    case 'pull':
      return pull(positional);
    default:
      throw new Error(`${command ? `未知命令：${command}\n` : ''}${usage()}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `[windows-host] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
