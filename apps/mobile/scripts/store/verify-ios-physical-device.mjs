#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

if (process.platform !== 'darwin') {
  throw new Error('iOS 真机门禁只能在 macOS + Xcode 上执行。');
}

const scratch = mkdtempSync(path.join(tmpdir(), 'pressay-ios-device-'));
const outputPath = path.join(scratch, 'devices.json');
try {
  const result = spawnSync(
    'xcrun',
    ['devicectl', 'list', 'devices', '--timeout', '30', '--json-output', outputPath],
    { encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `读取 iOS 真机失败：${result.stderr || result.stdout || `退出码 ${result.status}`}`,
    );
  }

  const report = JSON.parse(readFileSync(outputPath, 'utf8'));
  const devices = (report.result?.devices ?? []).filter(
    (device) => String(device.hardwareProperties?.platform ?? '').toLowerCase() === 'ios',
  );
  const readyDevices = devices.filter((device) => {
    const pairing = String(device.connectionProperties?.pairingState ?? '').toLowerCase();
    const developerMode = String(device.deviceProperties?.developerModeStatus ?? '').toLowerCase();
    return pairing === 'paired' && developerMode === 'enabled';
  });
  if (readyDevices.length === 0) {
    throw new Error(
      '没有已配对且开启开发者模式的 iPhone。Simulator 不能替代真机；请连接完成本候选版本验收的 iPhone 后重试。',
    );
  }

  for (const device of readyDevices) {
    process.stdout.write(
      `iOS 真机门禁：${device.deviceProperties?.name ?? 'iPhone'} · iOS ${device.deviceProperties?.osVersionNumber ?? '未知'} · ${device.hardwareProperties?.udid ?? '未知 UDID'}\n`,
    );
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
