import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  WINDOWS_INTERFERING_SECURITY_PROCESSES,
  WINDOWS_PROCESS_STOP_TIMEOUT_SECONDS,
  windowsProcessWaitPowerShell,
} from '../../../scripts/windows-package/windows-process-wait.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('Windows 安装器探针等待进程退出', () => {
  it('等待时长覆盖杀软驱动实测的 25 秒延迟退出，且四处等待都不再写死 15 秒', () => {
    expect(WINDOWS_PROCESS_STOP_TIMEOUT_SECONDS).toBeGreaterThanOrEqual(30);
    const probe = readFileSync(
      path.join(appRoot, 'scripts/windows-package/run-windows-package-probe.mjs'),
      'utf8',
    );
    expect(probe).toContain('${windowsProcessWaitPowerShell()}');
    expect(probe).not.toMatch(/Wait-ProcessesStopped\s+\d/u);
    expect(probe.match(/Wait-ProcessesStopped '/gu)).toHaveLength(4);
    expect(windowsProcessWaitPowerShell()).toContain(
      `$pressayStopTimeoutSeconds = ${String(WINDOWS_PROCESS_STOP_TIMEOUT_SECONDS)}`,
    );
  });

  it('超时报错一行内给出残留进程、句柄持有者、退出状态和在跑的杀软', () => {
    const script = windowsProcessWaitPowerShell();
    const timeout = script.split('\n').find((line) => line.includes('throw "timeout:'));
    expect(timeout).toBeDefined();
    for (const field of ['after=', 'live=', 'handles=', 'last=', 'security=']) {
      expect(timeout).toContain(field);
    }
    // Each lingering process carries its handle holders; a failure to look is reported as unknown.
    expect(script).toContain("' holders=' + (Get-PressayHandleHolders $_.ProcessId)");
    expect(script).toContain("return ('unknown:' + $_.Exception.Message)");
    for (const name of ['HipsDaemon', 'usysdiag']) {
      expect(WINDOWS_INTERFERING_SECURITY_PROCESSES).toContain(name);
      expect(script).toContain(`'${name}'`);
    }
  });

  it('枚举本身出错时原样上报，不被误报成超时', () => {
    const script = windowsProcessWaitPowerShell();
    expect(script).toContain('if ($_.Exception.Message -ne "timeout:$Label")');
    expect(script).toContain(
      'throw "process_enumeration_failed:$($Label):$($_.Exception.Message)"',
    );
  });

  it('句柄持有者查询按系统句柄表 x64 条目布局读取，排除自身与目标进程', () => {
    const script = windowsProcessWaitPowerShell();
    expect(script).toContain('NtQuerySystemInformation(64, buffer, length, out returned)');
    expect(script).toContain('holder != self && holder != targetProcessId');
    // The here-string terminator must start a line, or PowerShell fails to parse the whole probe.
    expect(script).toMatch(/\n'@\n/u);
  });
});
