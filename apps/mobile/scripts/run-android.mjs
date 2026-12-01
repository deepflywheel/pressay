#!/usr/bin/env node

import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { androidEnv, androidProjectRoot as projectRoot } from './android-toolchain.mjs';

const forwardedArgs = process.argv.slice(2);
if (forwardedArgs[0] === '--') forwardedArgs.shift();

const cli = path.join(projectRoot, 'node_modules', 'react-native', 'cli.js');
const { androidSdk, env } = androidEnv();
const adb = path.join(androidSdk, 'platform-tools', 'adb');

// Debug API follows Metro host: On the real device, it uses localhost. First, the development service port must be mapped back to the development machine's loopback.
// Otherwise, the first requests after the App starts will have been sent. The mapping of Metro ports and the installation and startup of each device are handled by the React Native CLI.
const devices = spawnSync(adb, ['devices'], { encoding: 'utf8', env })
  .stdout.split('\n')
  .slice(1)
  .map((line) => line.trim().split(/\s+/))
  .filter(([serial, state]) => serial && state === 'device')
  .map(([serial]) => serial);
for (const serial of devices) {
  const reverse = spawnSync(adb, ['-s', serial, 'reverse', 'tcp:10040', 'tcp:10040'], {
    encoding: 'utf8',
    env,
  });
  if (reverse.status !== 0)
    throw new Error(`${serial} 映射开发服务端口失败：${reverse.stderr.trim()}`);
}

const result = spawnSync(process.execPath, [cli, 'run-android', ...forwardedArgs], {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
