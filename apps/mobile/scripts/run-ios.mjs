#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureLibrime } from './ensure-librime.mjs';
import { mobileArtifacts } from './mobile-artifacts.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
ensureLibrime('ios');
const simulatorName = process.env.PRESSAY_IOS_SIMULATOR?.trim() || 'iPhone 16 Pro';

function output(message) {
  process.stdout.write(`${message}\n`);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: projectRoot, stdio: 'inherit', ...options });
}

function simulatorDevices() {
  const raw = execFileSync('xcrun', ['simctl', 'list', '--json', 'devices', 'available'], {
    cwd: projectRoot,
    encoding: 'utf8',
  });
  const runtimes = JSON.parse(raw).devices;
  return Object.entries(runtimes).flatMap(([runtime, devices]) =>
    devices.map((device) => ({ ...device, runtime })),
  );
}

function selectSimulator() {
  const candidates = simulatorDevices()
    .filter((device) => device.name === simulatorName && device.isAvailable !== false)
    .sort((left, right) => {
      if (left.state === 'Booted' && right.state !== 'Booted') return -1;
      if (right.state === 'Booted' && left.state !== 'Booted') return 1;
      return right.runtime.localeCompare(left.runtime, undefined, { numeric: true });
    });
  if (candidates.length === 0) {
    throw new Error(`没有找到可用的 ${simulatorName}。可通过 PRESSAY_IOS_SIMULATOR 指定其他名称。`);
  }
  return candidates[0];
}

function waitForSimulatorApp() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const result = spawnSync('pgrep', ['-x', 'Simulator'], { stdio: 'ignore' });
    if (result.status === 0) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  throw new Error('Simulator.app 未能启动');
}

const simulator = selectSimulator();
output(`使用 ${simulator.name} (${simulator.udid})`);

if (simulator.state !== 'Booted') {
  output('启动 iOS Simulator 设备…');
  run('xcrun', ['simctl', 'boot', simulator.udid]);
} else {
  output('iOS Simulator 设备已经启动，跳过重复 boot。');
}

run('xcrun', ['simctl', 'bootstatus', simulator.udid, '-b']);
run('open', ['-a', 'Simulator']);
waitForSimulatorApp();

const cli = path.join(projectRoot, 'node_modules', 'react-native', 'cli.js');
const forwardedArgs = process.argv.slice(2);
if (forwardedArgs[0] === '--') forwardedArgs.shift();
const result = spawnSync(
  process.execPath,
  [
    cli,
    'run-ios',
    '--udid',
    simulator.udid,
    '--buildFolder',
    path.join(mobileArtifacts, 'ios-development'),
    ...forwardedArgs,
  ],
  {
    cwd: projectRoot,
    stdio: 'inherit',
  },
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
