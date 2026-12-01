import assert from 'node:assert/strict';
import test from 'node:test';
import { selectIOSSimulatorTarget } from '../../scripts/toolchain/scripts/platform-testing/ios-simulator.mjs';
import { probeIosSimulator } from '../../scripts/toolchain/scripts/agent-delivery/platform-routing.mjs';
const pro = { identifier: 'pro', name: 'iPhone 17 Pro' };
const duo = { identifier: 'duo', name: 'iPhone Duo' };
const runtimes = [
  { identifier: 'runtime.iOS-27', version: '27.1', isAvailable: true, supportedDeviceTypes: [duo] },
  { identifier: 'runtime.iOS-26', version: '26.5', isAvailable: true, supportedDeviceTypes: [pro] },
];
test('各产品显式设备偏好选出兼容组合，预检与 runner 同源', () => {
  const run = (command) =>
    command === '/usr/bin/which'
      ? { status: 0, stdout: 'xcodebuild' }
      : { status: 0, stdout: JSON.stringify({ runtimes }) };
  for (const requirements of [{}, { preferPro: true }, { deviceTypeIdentifier: 'duo' }]) {
    const selected = selectIOSSimulatorTarget(runtimes, requirements);
    const probe = probeIosSimulator(run, requirements);
    assert.equal(probe.available, true);
    assert.deepEqual({ runtime: probe.runtime, deviceType: probe.deviceType }, selected);
  }
  assert.equal(selectIOSSimulatorTarget(runtimes).deviceType.identifier, 'duo');
  assert.equal(
    selectIOSSimulatorTarget(runtimes, { preferPro: true }).deviceType.identifier,
    'pro',
  );
});
test('不存在兼容设备时拒绝，不把最新 runtime 和另一 runtime 的机型拼接', () => {
  assert.throws(() => selectIOSSimulatorTarget(runtimes, { deviceTypeName: 'iPhone missing' }));
  assert.throws(() => selectIOSSimulatorTarget([{ ...runtimes[0], supportedDeviceTypes: [] }]));
});
