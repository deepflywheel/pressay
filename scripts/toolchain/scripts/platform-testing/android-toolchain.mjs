import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Android toolchain positioning.
 *
 * These comments are originally copied separately in run-android / build-android-production-qa / test-android.
 * Three candidate paths will eventually diverge—some will have JDK 21 added, while others will not, resulting in the same behavior on the same machine.
 * Can run QA builds, but cannot run unit tests, with the error message stating that the JDK is not found.
 *
 * If the positioning fails, an explicit error will be thrown, without any silent degradation: If the toolchain cannot be obtained, nothing can be obtained.
 * Let the caller decide whether to fail or skip, rather than making a decision on its behalf.
 */

function firstExisting(candidates) {
  return candidates.find((candidate) => candidate && existsSync(candidate));
}

function javaMajor(javaHome) {
  if (
    !javaHome ||
    !existsSync(path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'))
  ) {
    return undefined;
  }
  try {
    const release = readFileSync(path.join(javaHome, 'release'), 'utf8');
    return Number(/^JAVA_VERSION="(\d+)/mu.exec(release)?.[1]);
  } catch {
    return undefined;
  }
}

/** Select the JDK major version supported by the product declaration from the candidate directory. */
export function selectSupportedJavaHome(candidates, supportedMajors) {
  if (!Array.isArray(supportedMajors) || !supportedMajors.length)
    throw new Error('产品必须声明支持的 JDK 主版本');
  return candidates.find((candidate) => supportedMajors.includes(javaMajor(candidate)));
}

/** Android SDK root directory; an error is thrown if not found. */
export function resolveAndroidSdk(environment = process.env) {
  const sdk = firstExisting([
    environment.ANDROID_SDK_ROOT,
    environment.ANDROID_HOME,
    path.join(homedir(), 'Library', 'Android', 'sdk'),
  ]);
  if (!sdk) {
    throw new Error('找不到 Android SDK；请安装 Android Studio 或设置 ANDROID_SDK_ROOT。');
  }
  return sdk;
}

/** Supported JDK Home; throw an error if not found. */
export function resolveJavaHome(supportedMajors, environment = process.env) {
  const javaHome = selectSupportedJavaHome(
    [
      environment.JAVA_HOME,
      ...supportedMajors.flatMap((major) => [
        `/opt/homebrew/opt/openjdk@${major}/libexec/openjdk.jdk/Contents/Home`,
        `/usr/local/opt/openjdk@${major}/libexec/openjdk.jdk/Contents/Home`,
      ]),
    ],
    supportedMajors,
  );
  if (!javaHome) {
    throw new Error('找不到产品要求的 JDK；请安装支持版本或设置 JAVA_HOME。');
  }
  return javaHome;
}

/** The sub-process environment after injecting the SDK/JDK; the PATH includes platform-tools, emulator, and java. */
export function androidEnv({ supportedJavaMajors, environment = process.env } = {}) {
  const androidSdk = resolveAndroidSdk(environment);
  const javaHome = resolveJavaHome(supportedJavaMajors, environment);
  const executablePaths = [
    path.join(androidSdk, 'platform-tools'),
    path.join(androidSdk, 'emulator'),
    path.join(javaHome, 'bin'),
  ];
  return {
    androidSdk,
    javaHome,
    env: {
      ...environment,
      ANDROID_HOME: androidSdk,
      ANDROID_SDK_ROOT: androidSdk,
      JAVA_HOME: javaHome,
      PATH: [...executablePaths, environment.PATH ?? ''].join(path.delimiter),
    },
  };
}
