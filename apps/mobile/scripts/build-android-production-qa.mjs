#!/usr/bin/env node

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { androidQaApk as apk } from './mobile-artifacts.mjs';
import { spawnSync } from 'node:child_process';

import { androidEnv, androidProjectRoot as mobileRoot } from './android-toolchain.mjs';

const windows = process.platform === 'win32';
const androidRoot = path.join(mobileRoot, 'android');
const install = process.argv.slice(2).includes('--install');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? mobileRoot,
    env: options.env ?? process.env,
    encoding: options.capture ? 'utf8' : undefined,
    stdio: options.capture ? 'pipe' : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = options.capture ? `\n${result.stdout ?? ''}${result.stderr ?? ''}` : '';
    throw new Error(`${command} 失败（退出码 ${result.status}）${detail}`);
  }
  return options.capture ? `${result.stdout ?? ''}${result.stderr ?? ''}` : '';
}

// Validate the exact APK used by instrumentation without another Gradle build.
export function checkProductionQa({ androidSdk, env }) {
  const aapt = windows ? 'aapt.exe' : 'aapt';
  const signer = path.join('lib', 'apksigner.jar');

  const buildToolsRoot = path.join(androidSdk, 'build-tools');
  const buildTools = readdirSync(buildToolsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
  const toolDirectory = buildTools
    .map((version) => path.join(buildToolsRoot, version))
    .find(
      (directory) =>
        existsSync(path.join(directory, aapt)) && existsSync(path.join(directory, signer)),
    );
  if (!toolDirectory) throw new Error('找不到同时包含 aapt 与 apksigner 的 Android Build Tools。');

  if (!existsSync(apk)) throw new Error(`构建成功但未找到 APK：${apk}`);

  const badging = run(path.join(toolDirectory, aapt), ['dump', 'badging', apk], {
    capture: true,
    env,
  });
  if (!badging.includes("package: name='com.deepflywheel.pressay.qa'")) {
    throw new Error('productionQa APK 未使用隔离包名 com.deepflywheel.pressay.qa。');
  }
  // The display name is the same as the official version, separated by the package name and debug certificate; the name of any language must not be changed by resources.
  const labels = [...badging.matchAll(/^application-label(?:-[\w-]+)?:'([^']*)'/gmu)].map(
    (match) => match[1],
  );
  if (labels.length === 0 || labels.some((label) => label !== 'Pressay')) {
    throw new Error(
      `productionQa APK 的显示名必须在所有语言下都是 Pressay：${[...new Set(labels)].join(', ')}`,
    );
  }

  const signature = run(
    path.join(env.JAVA_HOME, 'bin', windows ? 'java.exe' : 'java'),
    ['-jar', path.join(toolDirectory, signer), 'verify', '--verbose', '--print-certs', apk],
    { capture: true, env },
  );
  if (!signature.includes('Verified using v2 scheme (APK Signature Scheme v2): true')) {
    throw new Error('productionQa APK 缺少有效的 APK Signature Scheme v2 签名。');
  }

  console.log(`\n已验证隔离生产 QA APK：${apk}`);
}
if (import.meta.main) {
  const { androidSdk, env } = androidEnv();
  run(
    windows ? 'cmd.exe' : path.join(androidRoot, 'gradlew'),
    [...(windows ? ['/d', '/c', 'gradlew.bat'] : []), 'assembleProductionQa'],
    { cwd: androidRoot, env },
  );
  checkProductionQa({ androidSdk, env });
  if (install) {
    const adb = path.join(
      androidSdk,
      'platform-tools',
      process.platform === 'win32' ? 'adb.exe' : 'adb',
    );
    run(adb, ['install', '-r', apk], { env });
    run(
      adb,
      [
        'shell',
        'am',
        'start',
        '-W',
        '-n',
        'com.deepflywheel.pressay.qa/com.deepflywheel.pressay.MainActivity',
      ],
      { env },
    );
    console.log('已安装并启动 Pressay QA；它与开发包和商店包并存。');
  }
}
