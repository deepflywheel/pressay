#!/usr/bin/env node

import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import { androidEnv, androidProjectRoot as projectRoot } from './android-toolchain.mjs';
import { launchPlan, verifyForeground } from './android-launch.mjs';

const forwardedArgs = process.argv.slice(2);
if (forwardedArgs[0] === '--') forwardedArgs.shift();

const plan = launchPlan(forwardedArgs);
const cli = path.join(projectRoot, 'node_modules', 'react-native', 'cli.js');
const { androidSdk, env } = androidEnv();
const adb = path.join(androidSdk, 'platform-tools', 'adb');

// Debug API follows Metro host: On the real device, it uses localhost. First, the development service port must be mapped back to the development machine's loopback.
// Otherwise, the first requests after the App starts will have been sent. The mapping of Metro ports and the installation and startup of each device are handled by the React Native CLI.
const connectedDevices = () =>
  execFileSync(adb, ['devices'], { encoding: 'utf8', env })
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => serial);
const devices = plan.device ? [plan.device] : connectedDevices();
for (const serial of devices) {
  const reverse = spawnSync(adb, ['-s', serial, 'reverse', 'tcp:10040', 'tcp:10040'], {
    encoding: 'utf8',
    env,
  });
  if (reverse.status !== 0)
    throw new Error(`${serial} 映射开发服务端口失败：${reverse.stderr.trim()}`);
}

const result = spawnSync(process.execPath, [cli, 'run-android', ...plan.args], {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
});

if (result.error) throw result.error;
if (result.status !== 0 || forwardedArgs.includes('--help') || forwardedArgs.includes('-h'))
  process.exit(result.status ?? 1);

// CLI 可能自动启动模拟器。am start 返回时，旧 Activity 也可能还在前台。
const targets = devices.length ? devices : connectedDevices();
if (!targets.length) throw new Error('没有可核验的 Android 设备');
for (const serial of targets) {
  await verifyForeground(serial, plan.id, () =>
    execFileSync(adb, ['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], {
      encoding: 'utf8',
      env,
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
  console.log(`${serial} 前台包名已确认：${plan.id}`);
}
