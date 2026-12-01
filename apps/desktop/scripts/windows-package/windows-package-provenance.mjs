import { desktopArtifactsRelative } from '../desktop-artifacts.mjs';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

import { nextUpdateVersion } from '../update-version.mjs';

export const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const packageRoot = path.resolve(appRoot, '../../artifacts/desktop/package');
export const packageVersion = JSON.parse(
  readFileSync(path.join(appRoot, 'package.json'), 'utf8'),
).version;
export const windowsInstaller = path.join(packageRoot, `Pressay-${packageVersion}-windows.exe`);
export const windowsPackageManifest = path.join(
  packageRoot,
  `Pressay-${packageVersion}-windows.build.json`,
);
export const windowsUpdateMetadata = path.join(packageRoot, 'latest.yml');
export const windowsReleaseReceipt = path.join(
  packageRoot,
  `Pressay-${packageVersion}-windows.receipt.json`,
);
/** All officially released files, including the execution machine return and host upload; the source list is included for the host to verify and retrieve the files. */
export const windowsReleaseFiles = [
  windowsInstaller,
  `${windowsInstaller}.blockmap`,
  `${windowsInstaller}.sha256`,
  windowsUpdateMetadata,
  windowsPackageManifest,
];
export const windowsTestPackageRoot = path.resolve(appRoot, '../../artifacts/desktop/package-test');
export const windowsTestInstaller = path.join(
  windowsTestPackageRoot,
  `Pressay-${packageVersion}-windows-test.exe`,
);
export const windowsTestPackageManifest = path.join(
  windowsTestPackageRoot,
  `Pressay-${packageVersion}-windows-test.build.json`,
);
export const windowsTestX64PayloadArchive = path.join(
  windowsTestPackageRoot,
  `Pressay-${packageVersion}-windows-test-x64-payload.zip`,
);
export const windowsTestUpdateVersion = nextUpdateVersion(packageVersion);
export const windowsTestUpdateRoot = path.join(windowsTestPackageRoot, 'update-new');
export const windowsTestUpdateInstaller = path.join(
  windowsTestUpdateRoot,
  `Pressay-${windowsTestUpdateVersion}-windows-test.exe`,
);
export const windowsTestUpdateMetadata = path.join(windowsTestUpdateRoot, 'latest.yml');
export const windowsTestUpdateBlockmap = `${windowsTestUpdateInstaller}.blockmap`;

/** Source coverage is only used for read-only verification of historical evidence and cannot be used for preparation or installation of upgrades. */
export function windowsTestPreparationArguments(argv, currentHead) {
  const phase = argv.length === 0 ? 'all' : argv[0] === '--phase' ? argv[1] : null;
  if (!['all', 'prepare', 'check', 'verify'].includes(phase) || ![0, 2, 4].includes(argv.length)) {
    throw new Error('仅接受 --phase all|prepare|check|verify；check 可追加 --head <来源 SHA>');
  }
  const sourceHead = argv.length === 4 ? argv[3] : currentHead;
  if (argv.length === 4 && (phase !== 'check' || argv[2] !== '--head'))
    throw new Error('仅只读 check 接受来源 HEAD');
  if (!/^[0-9a-f]{40}$/u.test(sourceHead)) throw new Error('准备来源必须为完整 HEAD SHA');
  return { phase, head: sourceHead };
}

const commonInputRoots = [
  'src',
  `${desktopArtifactsRelative}/dist`,
  'scripts/desktop-artifacts.mjs',
  'scripts/desktop-artifacts-path.mjs',
  'native/windows-helper',
  `${desktopArtifactsRelative}/native/windows-helper/win-x64/pressay-windows-helper.exe`,
  `${desktopArtifactsRelative}/native/windows-helper/win-arm64/pressay-windows-helper.exe`,
  `${desktopArtifactsRelative}/native/recording-codec/win-x64/licenses`,
  `${desktopArtifactsRelative}/native/recording-codec/win-arm64/licenses`,
  'native/recording-codec/CMakeLists.txt',
  'native/recording-codec/sources.json',
  `${desktopArtifactsRelative}/native/recording-codec/win-x64/pressay-opusenc.dll`,
  `${desktopArtifactsRelative}/native/recording-codec/win-arm64/pressay-opusenc.dll`,
  'package.json',
  'scripts/update-version.mjs',
  'scripts/verify-package-version.mjs',
  'electron-builder.yml',
  'build-resources/icon.ico',
  'build-resources/installer.nsh',
  'tsconfig.json',
  'vite.config.ts',
  'scripts/mac-package/before-pack-macos.mjs',
  'scripts/after-pack.mjs',
  'scripts/windows-package/after-pack-windows.mjs',
  'scripts/asar-scope.mjs',
  'scripts/native-build/build-native-helper.mjs',
  'scripts/native-build/build-recording-codec.mjs',
  'scripts/native-build/recording-codec-toolchain.mjs',
  'scripts/windows-package/run-windows-package-probe.mjs',
  'scripts/verify-production-profile-artifact.mjs',
  'scripts/windows-package/write-win-installer-sha256.mjs',
  'scripts/windows-package/windows-installer-checksum.mjs',
  'scripts/windows-package/windows-package-output.mjs',
  'scripts/windows-package/windows-package-provenance.mjs',
  'scripts/windows-package/windows-package-timeout-recovery.mjs',
  'scripts/windows-package/windows-update-feed-server.mjs',
  'scripts/windows-package/windows-test-certificate.mjs',
  'scripts/windows-package/windows-signtool.mjs',
  'scripts/windows-package/windows-native-steps.mjs',
  'scripts/build-timing.mjs',
  '../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs',
  // The Windows Execution Environment Driver determines the signature, verification, and how the probe runs on which machine. It is an input for the packaging link.
  '../../scripts/toolchain/scripts/windows-host',
  '../../scripts/toolchain/scripts/library-build.mjs',
  '../../scripts/toolchain/scripts',
  '../../.nvmrc',
  '../../pnpm-lock.yaml',
  '../../pnpm-workspace.yaml',
  '../../scripts/development/cache/electron-cache.mjs',
  '../../scripts/development/cache/gradle-download-cache.mjs',
  '../../scripts/development/cache/native-dependency-cache.mjs',
  '../../scripts/development/cache/native-source-cache.mjs',
  '../../scripts/development/cache/bundler-download-cache.mjs',
  '../../scripts/development/cache/NuGet.Config',
  '../../.npmrc',
  '../../package.json',
];
const productionInputRoots = [
  'scripts/windows-package/package-windows.mjs',
  'scripts/windows-package/sign-windows.mjs',
  'scripts/windows-package/verify-windows-signatures.mjs',
  'scripts/windows-package/windows-release-build.mjs',
  'scripts/windows-package/windows-signing-preflight.mjs',
];
const testInputRoots = [
  'electron-builder.windows-test.mjs',
  '../../scripts/distribution/packaging/package-windows-test.mjs',
  'scripts/windows-package/sign-windows-test.mjs',
  'scripts/windows-package/windows-native-build.mjs',
];
const ignoredSegments = new Set(['bin', 'obj']);

/**
 * The installer version is intentionally not treated as provenance. During development the
 * version remains stable while source changes repeatedly, so accepting a same-named artifact
 * would make the Windows VM gate capable of validating an older build.
 */
export function currentWindowsPackageInputDigest(mode = 'production') {
  const files = windowsPackageInputRelativePaths(mode).flatMap((relative) =>
    collectFiles(path.resolve(appRoot, relative)),
  );
  return digestWindowsPackageFiles(files, appRoot);
}

export function windowsPackageInputRelativePaths(mode = 'production') {
  const modeInputs = mode === 'offline-test' ? testInputRoots : productionInputRoots;
  return [...commonInputRoots, ...modeInputs];
}

export function digestWindowsPackageFiles(files, relativeTo) {
  const digest = createHash('sha256');
  for (const file of [...files].sort()) {
    digest.update(path.relative(relativeTo, file));
    digest.update('\0');
    digest.update(readFileSync(file));
    digest.update('\0');
  }
  return digest.digest('hex');
}

export function writeWindowsPackageManifest() {
  return writeManifest(windowsInstaller, windowsPackageManifest, 'production');
}

export function writeWindowsTestPackageManifest(certificateThumbprint, certificateSubjectName) {
  return writeManifest(
    windowsTestInstaller,
    windowsTestPackageManifest,
    'offline-test',
    certificateThumbprint,
    certificateSubjectName,
    windowsTestX64PayloadArchive,
    {
      version: windowsTestUpdateVersion,
      installer: windowsTestUpdateInstaller,
      metadata: windowsTestUpdateMetadata,
      blockmap: windowsTestUpdateBlockmap,
    },
  );
}

function writeManifest(
  installer,
  manifestPath,
  signingMode,
  certificateThumbprint,
  certificateSubjectName,
  x64PayloadArchive,
  updateCandidate,
) {
  if (!existsSync(installer))
    throw new Error(`无法记录 Windows 构建来源，安装器不存在：${installer}`);
  if (x64PayloadArchive && !existsSync(x64PayloadArchive)) {
    throw new Error(`无法记录 Windows x64 payload 来源，归档不存在：${x64PayloadArchive}`);
  }
  for (const file of updateCandidate
    ? [updateCandidate.installer, updateCandidate.metadata, updateCandidate.blockmap]
    : []) {
    if (!existsSync(file)) throw new Error(`无法记录 Windows update 来源，产物不存在：${file}`);
  }
  const manifest = {
    schemaVersion: 4,
    version: packageVersion,
    signingMode,
    ...(certificateThumbprint ? { certificateThumbprint } : {}),
    ...(certificateSubjectName ? { certificateSubjectName } : {}),
    inputSha256: currentWindowsPackageInputDigest(signingMode),
    installerSha256: sha256File(installer),
    installerBytes: statSync(installer).size,
    ...(x64PayloadArchive
      ? {
          x64PayloadSha256: sha256File(x64PayloadArchive),
          x64PayloadBytes: statSync(x64PayloadArchive).size,
        }
      : {}),
    ...(updateCandidate
      ? {
          updateVersion: updateCandidate.version,
          updateInstallerSha256: sha256File(updateCandidate.installer),
          updateInstallerBytes: statSync(updateCandidate.installer).size,
          updateMetadataSha256: sha256File(updateCandidate.metadata),
          updateMetadataBytes: statSync(updateCandidate.metadata).size,
          updateBlockmapSha256: sha256File(updateCandidate.blockmap),
          updateBlockmapBytes: statSync(updateCandidate.blockmap).size,
        }
      : {}),
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

export function assertCurrentWindowsPackage(mode = 'production') {
  const isTest = mode === 'offline-test';
  const installer = isTest ? windowsTestInstaller : windowsInstaller;
  const manifestPath = isTest ? windowsTestPackageManifest : windowsPackageManifest;
  return assertWindowsPackageCandidate({
    mode,
    installer,
    manifestPath,
    version: packageVersion,
    currentInputSha256: () => currentWindowsPackageInputDigest(mode),
    ...(isTest ? { x64PayloadArchive: windowsTestX64PayloadArchive } : {}),
    ...(isTest
      ? {
          updateCandidate: {
            version: windowsTestUpdateVersion,
            installer: windowsTestUpdateInstaller,
            metadata: windowsTestUpdateMetadata,
            blockmap: windowsTestUpdateBlockmap,
          },
        }
      : {}),
  });
}

/** Pure file boundary: The CLI and the counterexample share the same fail-closed judgment, without relying on testing to guess the behavior from the source code. */
export function assertWindowsPackageCandidate({
  mode,
  installer,
  manifestPath,
  version,
  currentInputSha256,
  x64PayloadArchive,
  updateCandidate,
}) {
  const isTest = mode === 'offline-test';
  if (!existsSync(installer)) throw new Error(`缺少 Windows 安装器：${installer}`);
  if (!existsSync(manifestPath)) {
    throw new Error(`拒绝来源不明或陈旧的 Windows 安装器：缺少 ${manifestPath}；请先重新构建`);
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Windows 构建来源清单无效：${String(error)}`);
  }
  if (
    manifest.schemaVersion !== 4 ||
    manifest.version !== version ||
    manifest.signingMode !== mode
  ) {
    throw new Error('Windows 构建来源清单的版本或 schema 不匹配');
  }
  const inputSha256 = currentInputSha256();
  if (manifest.inputSha256 !== inputSha256) {
    throw new Error('拒绝陈旧 Windows 安装器：当前源码/构建输出与安装器来源摘要不匹配');
  }
  const installerSha256 = sha256File(installer);
  if (
    manifest.installerSha256 !== installerSha256 ||
    manifest.installerBytes !== statSync(installer).size
  ) {
    throw new Error('Windows 安装器已被替换或篡改，与构建来源清单不匹配');
  }
  if (isTest) {
    if (
      !/^[A-F0-9]{40}$/u.test(manifest.certificateThumbprint ?? '') ||
      !/^Pressay Offline Test Signing [a-zA-Z0-9]+$/u.test(manifest.certificateSubjectName ?? '')
    ) {
      throw new Error('Windows 离线测试证书 ownership 清单无效');
    }
    if (!x64PayloadArchive || !existsSync(x64PayloadArchive)) {
      throw new Error('缺少与当前 Universal NSIS 同次构建的 Windows x64 payload');
    }
    if (
      manifest.x64PayloadSha256 !== sha256File(x64PayloadArchive) ||
      manifest.x64PayloadBytes !== statSync(x64PayloadArchive).size
    ) {
      throw new Error('Windows x64 payload 已被替换或篡改，与构建来源清单不匹配');
    }
    if (
      !updateCandidate ||
      manifest.updateVersion !== updateCandidate.version ||
      !semver.valid(manifest.updateVersion)
    ) {
      throw new Error('Windows 相邻版本 update 来源清单无效');
    }
    for (const [label, file, expectedSha256, expectedBytes] of [
      [
        'installer',
        updateCandidate.installer,
        manifest.updateInstallerSha256,
        manifest.updateInstallerBytes,
      ],
      [
        'metadata',
        updateCandidate.metadata,
        manifest.updateMetadataSha256,
        manifest.updateMetadataBytes,
      ],
      [
        'blockmap',
        updateCandidate.blockmap,
        manifest.updateBlockmapSha256,
        manifest.updateBlockmapBytes,
      ],
    ]) {
      if (
        !existsSync(file) ||
        expectedSha256 !== sha256File(file) ||
        expectedBytes !== statSync(file).size
      ) {
        throw new Error(`Windows update ${label} 已被替换或篡改，与构建来源清单不匹配`);
      }
    }
  }
  return manifest;
}

/**
 * Host retrieves the execution machine output and records it: The source list is only determined by the execution machine based on the current source code.
 * The host does not recalculate the source summary (its dist and helper are not inputs to this product), only proving that the retrieved item is the determined one.
 * And from the candidate HEAD.
 */
export function writeWindowsReleaseReceipt({
  head,
  manifest,
  files = windowsReleaseFiles,
  receipt = windowsReleaseReceipt,
}) {
  if (!/^[0-9a-f]{40}$/u.test(head ?? ''))
    throw new Error(`Windows 取回回执的候选 HEAD 无效：${String(head)}`);
  const record = {
    schemaVersion: 1,
    head,
    manifest,
    files: files.map((file) => ({
      name: path.basename(file),
      sha256: sha256File(file),
      bytes: statSync(file).size,
    })),
    pulledAt: new Date().toISOString(),
  };
  writeFileSync(receipt, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return record;
}

export function assertWindowsReleaseReceipt({
  head,
  version = packageVersion,
  receipt = windowsReleaseReceipt,
  manifestPath = windowsPackageManifest,
  installer = windowsInstaller,
  files = windowsReleaseFiles,
}) {
  if (!existsSync(receipt))
    throw new Error(`缺少 Windows 取回回执：${receipt}；请重新运行 package:win`);
  const record = JSON.parse(readFileSync(receipt, 'utf8'));
  if (record.schemaVersion !== 1 || record.head !== head) {
    throw new Error(`Windows 取回回执不属于候选 ${String(head)}：${String(record.head)}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(record.manifest)) {
    throw new Error('取回的 Windows 来源清单与执行机判定时不一致');
  }
  if (
    manifest.schemaVersion !== 4 ||
    manifest.version !== version ||
    manifest.signingMode !== 'production'
  ) {
    throw new Error('取回的 Windows 来源清单不是本版本的正式签名构建');
  }
  if (
    manifest.installerSha256 !== sha256File(installer) ||
    manifest.installerBytes !== statSync(installer).size
  ) {
    throw new Error('取回的 Windows 安装器与执行机来源清单不一致');
  }
  const names = files.map((file) => path.basename(file));
  if (JSON.stringify(record.files?.map((file) => file.name)) !== JSON.stringify(names)) {
    throw new Error('Windows 取回回执没有穷尽正式发布件');
  }
  for (const [index, file] of files.entries()) {
    const expected = record.files[index];
    if (
      !existsSync(file) ||
      expected.sha256 !== sha256File(file) ||
      expected.bytes !== statSync(file).size
    ) {
      throw new Error(`Windows 发布件 ${expected.name} 在取回后被替换或篡改`);
    }
  }
  return manifest;
}

function collectFiles(target) {
  if (!existsSync(target)) throw new Error(`Windows package 输入缺失：${target}`);
  const metadata = lstatSync(target);
  if (metadata.isSymbolicLink()) {
    throw new Error(`Windows package 输入不允许符号链接：${target}`);
  }
  if (metadata.isFile()) return [target];
  const result = [];
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (ignoredSegments.has(entry.name)) continue;
    // Native build products are part of the package input and must be fingerprinted. Other
    // generated intermediate directories are excluded because electron-builder never consumes them.
    result.push(...collectFiles(path.join(target, entry.name)));
  }
  return result;
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
