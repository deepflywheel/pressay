#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { androidGradleOutputs, mobileArtifacts } from '../mobile-artifacts.mjs';
import { assertDistributionVersion } from '../../../../scripts/distribution/distribution-version.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PRESSAY_ANDROID_RELEASE_CERT_SHA256, resolveAndroidSigning } from './android-signing.mjs';
import { androidEnv } from '../android-toolchain.mjs';
import { runLocalizationReleaseGate } from '../localization/localization-release-gate.mjs';

/**
 * Android Website APK: This application is built, signed with a release key, and the certificates and version are verified.
 * Write another version of the publication APK, SHA-256 file, and latest-android.yml. Uploading and activation are solely the responsibility of the publishing transaction (scripts/distribution/publish-release.mjs).
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const androidPackageName = 'com.deepflywheel.pressay';
export const androidReleaseDir = path.join(mobileArtifacts, 'android-release');
export const androidFeed = 'latest-android.yml';
export const androidApkName = (version) => `Pressay-${version}.apk`;

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const sha512 = (file) => createHash('sha512').update(readFileSync(file)).digest('base64');

export function readAndroidVersion(
  gradle = readFileSync(path.join(appRoot, 'android/app/build.gradle'), 'utf8'),
) {
  const versionCode = Number(/versionCode\s+(\d+)/u.exec(gradle)?.[1]);
  const versionName = /versionName\s+"([^"]+)"/u.exec(gradle)?.[1];
  if (!Number.isInteger(versionCode) || versionCode < 1 || !versionName)
    throw new Error('无法从 build.gradle 读取 versionName 与 versionCode');
  return { versionName: assertDistributionVersion(versionName), versionCode };
}

/** The signer must be exactly one and must be a registered release certificate; the package name and version are subject to the APK itself, and the build script is not trusted. */
export function assertAndroidApk({ certificates, badging }, { versionName, versionCode }) {
  const signers = [
    ...certificates.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gmu),
  ];
  if (signers.length !== 1 || signers[0][1] !== PRESSAY_ANDROID_RELEASE_CERT_SHA256) {
    throw new Error('APK 签名者不是登记的 Pressay release key');
  }
  const found = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/mu.exec(
    badging,
  );
  if (
    !found ||
    found[1] !== androidPackageName ||
    Number(found[2]) !== versionCode ||
    found[3] !== versionName
  ) {
    throw new Error(`APK 包名或版本不符：${found ? found.slice(1).join(' ') : '无法读取'}`);
  }
}

export const androidApkAbis = ['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'];

/** Read the central directory of the APK's zip file, returning the name of each entry and the compression method (0 for storage, 8 for deflate); the APK is much smaller than 4 GB, so zip64 is not processed. */
export function readZipEntries(zip) {
  const floor = Math.max(0, zip.length - 22 - 0xffff);
  let end = zip.length - 22;
  while (end >= floor && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < floor) throw new Error('APK 不是有效的 zip：找不到中央目录结尾');
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff)
    throw new Error('APK 使用了 zip64，超出官网 APK 的预期');
  const entries = [];
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('APK 中央目录损坏');
    const nameLength = zip.readUInt16LE(offset + 28);
    entries.push({
      method: zip.readUInt16LE(offset + 10),
      name: zip.toString('utf8', offset + 46, offset + 46 + nameLength),
    });
    offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
  return entries;
}

/**
 * Native library scope of the official APK: All four ABIs have their own main process entry, libappmodules.so.
 * And each .so file is compressed using deflate. Missing the ABI would prevent the corresponding device from installing the application; uncompressed files would double the download size.
 */
export function assertAndroidApkNativeLibraries(entries) {
  const libraries = entries.filter((entry) => entry.name.startsWith('lib/'));
  const abis = [...new Set(libraries.map((entry) => entry.name.split('/')[1]))].sort();
  if (abis.join(',') !== [...androidApkAbis].sort().join(','))
    throw new Error(`APK 原生库 ABI 不符：${abis.join(', ') || '无'}`);
  for (const abi of androidApkAbis) {
    if (!libraries.some((entry) => entry.name === `lib/${abi}/libappmodules.so`))
      throw new Error(`APK 缺少 lib/${abi}/libappmodules.so`);
  }
  const stored = libraries.filter((entry) => entry.name.endsWith('.so') && entry.method !== 8);
  if (stored.length)
    throw new Error(
      `官网 APK 原生库未压缩：${stored
        .slice(0, 3)
        .map((entry) => entry.name)
        .join(', ')} 等 ${stored.length} 个`,
    );
}

/**
 * AAB Same Criteria: Only one and must be a registered release certificate; `keytool -printcert -jarfile`
 * The package name, version, and targetSdk are based on the package list read by bundletool.
 */
export function assertAndroidBundle(
  { certificates, manifest },
  { versionName, versionCode, targetSdk },
) {
  const signers = [...certificates.matchAll(/^\s*SHA256: ([0-9A-F:]+)$/gmu)];
  if (
    signers.length !== 1 ||
    signers[0][1].replaceAll(':', '').toLowerCase() !== PRESSAY_ANDROID_RELEASE_CERT_SHA256
  ) {
    throw new Error('AAB 签名者不是登记的 Pressay release key');
  }
  const attribute = (name) => new RegExp(`${name}="([^"]+)"`, 'u').exec(manifest)?.[1];
  const found = {
    packageName: attribute('package'),
    versionCode: Number(attribute('android:versionCode')),
    versionName: attribute('android:versionName'),
    targetSdk: Number(attribute('android:targetSdkVersion')),
  };
  if (
    found.packageName !== androidPackageName ||
    found.versionCode !== versionCode ||
    found.versionName !== versionName ||
    found.targetSdk !== targetSdk
  ) {
    throw new Error(`AAB 包名、版本或 targetSdk 不符：${JSON.stringify(found)}`);
  }
}

/** latest-android.yml contains only flat fields; the release transaction is read line by line, and no YAML dependencies are introduced here. */
export function parseAndroidFeed(text) {
  const fields = Object.fromEntries(
    [...text.matchAll(/^(\w+): (.+)$/gmu)].map(([, key, value]) => [key, value.trim()]),
  );
  return { ...fields, versionCode: Number(fields.versionCode), size: Number(fields.size) };
}

function writeAndroidFeed(dir, { version, versionCode, apk }) {
  const file = path.join(dir, apk);
  const lines = [
    `version: ${version}`,
    `versionCode: ${versionCode}`,
    `path: ${apk}`,
    `sha512: ${sha512(file)}`,
    `size: ${statSync(file).size}`,
    `releaseDate: '${new Date().toISOString()}'`,
  ];
  writeFileSync(path.join(dir, androidFeed), `${lines.join('\n')}\n`);
}

export function validateAndroidFeed(dir, version) {
  const apk = androidApkName(version);
  const checksum = `${apk}.sha256`;
  const names = [apk, checksum, androidFeed];
  for (const name of names)
    if (!existsSync(path.join(dir, name))) throw new Error(`缺少 Android 发布件：${name}`);
  const feed = parseAndroidFeed(readFileSync(path.join(dir, androidFeed), 'utf8'));
  const file = path.join(dir, apk);
  if (
    feed.version !== version ||
    feed.path !== apk ||
    feed.sha512 !== sha512(file) ||
    feed.size !== statSync(file).size ||
    !Number.isInteger(feed.versionCode) ||
    feed.versionCode < 1
  ) {
    throw new Error('Android 更新清单版本、APK 或摘要不匹配');
  }
  if (readFileSync(path.join(dir, checksum), 'utf8').trim() !== `${sha256(file)}  ${apk}`)
    throw new Error('APK SHA-256 校验文件不匹配');
  return {
    installer: apk,
    payload: apk,
    versionCode: feed.versionCode,
    files: names.map((name) => ({
      name,
      sha256: sha256(path.join(dir, name)),
      size: statSync(path.join(dir, name)).size,
    })),
  };
}

function buildToolsVersion() {
  const version = /buildToolsVersion\s*=\s*"([^"]+)"/u.exec(
    readFileSync(path.join(appRoot, 'android/build.gradle'), 'utf8'),
  )?.[1];
  if (!version) throw new Error('无法从 android/build.gradle 读取 buildToolsVersion');
  return version;
}

function runAndroidTool(file, args, env) {
  if (process.platform === 'win32' && path.basename(file) === 'apksigner')
    return execFileSync(
      path.join(env.JAVA_HOME, 'bin/java.exe'),
      ['-jar', path.join(path.dirname(file), 'lib/apksigner.jar'), ...args],
      { encoding: 'utf8', env },
    );
  return execFileSync(file, args, { encoding: 'utf8', env });
}

/**
 * Actual-artifact acceptance of a prepared website APK: the feed, checksum file and APK agree, and
 * the APK itself carries the registered release signer, package name and the feed's version. Reads
 * the files only; it never rebuilds or re-signs. `tools` overrides the Build Tools for tests.
 * @param {string} dir
 * @param {string} version
 * @param {{ tools?: string | null, exec?: (file: string, args: string[], env: NodeJS.ProcessEnv) => string }} [options]
 */
export function verifyAndroidReleaseArtifacts(
  dir,
  version,
  { tools = null, exec = runAndroidTool } = {},
) {
  const artifacts = validateAndroidFeed(dir, version);
  let env = process.env;
  let toolDirectory = tools;
  if (!toolDirectory) {
    const resolved = androidEnv();
    env = resolved.env;
    toolDirectory = path.join(resolved.androidSdk, 'build-tools', buildToolsVersion());
  }
  const apk = path.join(dir, artifacts.installer);
  assertAndroidApk(
    {
      certificates: exec(
        path.join(toolDirectory, 'apksigner'),
        ['verify', '--print-certs', apk],
        env,
      ),
      badging: exec(path.join(toolDirectory, 'aapt2'), ['dump', 'badging', apk], env),
    },
    { versionName: version, versionCode: artifacts.versionCode },
  );
  return artifacts;
}

export function buildAndroidRelease({ outputDir = androidReleaseDir } = {}) {
  runLocalizationReleaseGate(appRoot);
  const signing = resolveAndroidSigning();
  const { androidSdk, env } = androidEnv();
  const { versionName, versionCode } = readAndroidVersion();
  const apk = androidApkName(versionName);
  mkdirSync(outputDir, { recursive: true });
  // First, invalidate the old components of the same version: If the build fails during the process, no APK or manifest that can be used as the current iteration of the product will be left behind.
  for (const name of [apk, `${apk}.sha256`, androidFeed])
    rmSync(path.join(outputDir, name), { force: true });
  const windows = process.platform === 'win32';
  execFileSync(
    windows ? 'cmd.exe' : './gradlew',
    [
      ...(windows ? ['/d', '/c', 'gradlew.bat'] : []),
      'assembleRelease',
      '-PpressayDistributionChannel=website',
    ],
    {
      cwd: path.join(appRoot, 'android'),
      env: { ...env, ...signing },
      stdio: 'inherit',
    },
  );
  const built = path.join(androidGradleOutputs, 'apk/release/app-release.apk');
  const tools = path.join(androidSdk, 'build-tools', buildToolsVersion());
  assertAndroidApk(
    {
      certificates: runAndroidTool(
        path.join(tools, 'apksigner'),
        ['verify', '--print-certs', built],
        env,
      ),
      badging: execFileSync(path.join(tools, 'aapt2'), ['dump', 'badging', built], {
        encoding: 'utf8',
        env,
      }),
    },
    { versionName, versionCode },
  );
  assertAndroidApkNativeLibraries(readZipEntries(readFileSync(built)));
  copyFileSync(built, path.join(outputDir, apk));
  writeFileSync(
    path.join(outputDir, `${apk}.sha256`),
    `${sha256(path.join(outputDir, apk))}  ${apk}\n`,
  );
  writeAndroidFeed(outputDir, { version: versionName, versionCode, apk });
  return validateAndroidFeed(outputDir, versionName);
}

export const androidPlayDir = path.join(mobileArtifacts, 'play-release');
export const androidBundleName = (version, versionCode) => `Pressay-${version}-${versionCode}.aab`;

function readTargetSdk() {
  const targetSdk = Number(
    /targetSdkVersion\s*=\s*(\d+)/u.exec(
      readFileSync(path.join(appRoot, 'android/build.gradle'), 'utf8'),
    )?.[1],
  );
  if (!Number.isInteger(targetSdk))
    throw new Error('无法从 android/build.gradle 读取 targetSdkVersion');
  return targetSdk;
}

/**
 * Google Play AAB: Same Release build configuration and release key as the website APK.
 * Verify the signature, package name, version, and targetSdk, then write the AAB and SHA-256 digest. `google-play.mjs upload` sends it to Play.
 */
export function buildAndroidBundle({ outputDir = androidPlayDir } = {}) {
  runLocalizationReleaseGate(appRoot);
  const signing = resolveAndroidSigning();
  const { env } = androidEnv();
  const { versionName, versionCode } = readAndroidVersion();
  const targetSdk = readTargetSdk();
  const bundle = androidBundleName(versionName, versionCode);
  mkdirSync(outputDir, { recursive: true });
  for (const name of [bundle, `${bundle}.sha256`])
    rmSync(path.join(outputDir, name), { force: true });
  const gradle = (args) =>
    execFileSync('./gradlew', args, {
      cwd: path.join(appRoot, 'android'),
      env: { ...env, ...signing },
      encoding: 'utf8',
    });
  gradle(['bundleRelease', '-PpressayDistributionChannel=play']);
  const built = path.join(androidGradleOutputs, 'bundle/release/app-release.aab');
  const classpath = gradle(['-q', ':app:printBundletoolClasspath']).trim().split('\n').at(-1);
  const java = path.join(env.JAVA_HOME, 'bin');
  assertAndroidBundle(
    {
      certificates: execFileSync(path.join(java, 'keytool'), ['-printcert', '-jarfile', built], {
        encoding: 'utf8',
        env,
      }),
      manifest: execFileSync(
        path.join(java, 'java'),
        [
          '-cp',
          classpath,
          'com.android.tools.build.bundletool.BundleToolMain',
          'dump',
          'manifest',
          '--bundle',
          built,
        ],
        { encoding: 'utf8', env },
      ),
    },
    { versionName, versionCode, targetSdk },
  );
  copyFileSync(built, path.join(outputDir, bundle));
  writeFileSync(
    path.join(outputDir, `${bundle}.sha256`),
    `${sha256(path.join(outputDir, bundle))}  ${bundle}\n`,
  );
  return { bundle: path.join(outputDir, bundle), versionName, versionCode, targetSdk };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const command = process.argv[2];
  if (!['apk', 'bundle'].includes(command) || process.argv.length !== 3)
    throw new Error('用法：release-android.mjs apk|bundle');
  if (command === 'apk') {
    const artifacts = buildAndroidRelease();
    process.stdout.write(
      `已构建并核对 ${artifacts.installer}（versionCode ${artifacts.versionCode}）\n`,
    );
  } else {
    const artifact = buildAndroidBundle();
    process.stdout.write(
      `已构建并核对 ${artifact.bundle}（${artifact.versionName} / ${artifact.versionCode}，targetSdk ${artifact.targetSdk}）\n`,
    );
  }
}
