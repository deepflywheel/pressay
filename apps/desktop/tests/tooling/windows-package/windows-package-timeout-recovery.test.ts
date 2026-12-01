import { describe, expect, it } from 'vitest';

import {
  windowsPackageProbeOwnership,
  windowsPackageTimeoutRecoveryScript,
} from '../../../scripts/windows-package/windows-package-timeout-recovery.mjs';

const PROBE_ID = '0123456789abcdef0123456789abcdef';

describe('Windows package probe 超时 ownership 恢复', () => {
  it('只收尸本轮 work/PID，不用通配符删除其他 probe', () => {
    expect(windowsPackageProbeOwnership(PROBE_ID)).toEqual({
      workDirectoryName: `pressay-package-probe-${PROBE_ID}`,
      progressLogName: `pressay-package-probe-progress-${PROBE_ID}.log`,
    });
    const script = windowsPackageTimeoutRecoveryScript({ probeId: PROBE_ID, pid: '4242' });

    expect(script).toContain(`$work = Join-Path $env:TEMP 'pressay-package-probe-${PROBE_ID}'`);
    expect(script).toContain('& taskkill.exe /PID 4242 /T /F');
    expect(script).not.toContain("-Filter 'pressay-package-probe-*'");
    expect(script).not.toContain('Get-ChildItem $env:TEMP');
  });

  it('有备份就先恢复 APPDATA/协议，只在恢复成功后删本轮 work', () => {
    const script = windowsPackageTimeoutRecoveryScript({ probeId: PROBE_ID, pid: null });
    const restoreProductData = script.indexOf(
      'Move-Item -LiteralPath $productDataBackup -Destination $productData -Force',
    );
    const restoreProtocol = script.indexOf('& reg.exe import $protocolBackup');
    const markSucceeded = script.indexOf('$cleanupSucceeded = $true');
    const removeWork = script.indexOf('Remove-Item -LiteralPath $work -Recurse');

    expect(restoreProductData).toBeGreaterThan(0);
    expect(restoreProtocol).toBeGreaterThan(restoreProductData);
    expect(markSucceeded).toBeGreaterThan(restoreProtocol);
    expect(removeWork).toBeGreaterThan(markSucceeded);
    expect(script).toContain(
      "if (-not (Test-Path -LiteralPath $productData)) { throw 'preexisting_product_data_lost' }",
    );
    expect(script).toContain(
      "if (-not (Test-Path -LiteralPath $protocolBackup)) { throw 'protocol_registry_backup_lost' }",
    );
  });

  it('拒绝可以逃出 ownership 名称的 probe id/PID', () => {
    expect(() => windowsPackageProbeOwnership('../other-probe')).toThrow('probe id');
    expect(() =>
      windowsPackageTimeoutRecoveryScript({ probeId: PROBE_ID, pid: '1; Remove-Item' }),
    ).toThrow('PID');
  });
});
