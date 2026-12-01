import { macSigningIdentity } from '../../../../scripts/toolchain/scripts/store-release/signing-inputs.mjs';
import { desktopArtifactsRelative } from '../desktop-artifacts.mjs';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

import { nextUpdateVersion } from '../update-version.mjs';

export const macUpdateAppRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const macUpdateGitRoot = path.resolve(macUpdateAppRoot, '../../..');
export const macUpdateSmokeRoot = path.join(macUpdateGitRoot, 'artifacts/desktop/update-smoke');
export const macUpdateManifestPath = path.join(macUpdateSmokeRoot, 'build-manifest.json');
const packageVersion = JSON.parse(
  readFileSync(path.join(macUpdateAppRoot, 'package.json'), 'utf8'),
).version;

export const MAC_UPDATE_INPUT_ROOTS = Object.freeze([
  `${desktopArtifactsRelative}/dist`,
  'scripts/desktop-artifacts.mjs',
  'scripts/desktop-artifacts-path.mjs',
  `${desktopArtifactsRelative}/native/mac-helper/pressay-mac-helper`,
  `${desktopArtifactsRelative}/native/mac-panel/pressay-panel-activation.node`,
  `${desktopArtifactsRelative}/native/recording-codec/macos/licenses`,
  'native/recording-codec/CMakeLists.txt',
  'native/recording-codec/sources.json',
  `${desktopArtifactsRelative}/native/recording-codec/macos/libpressay-opusenc.dylib`,
  'scripts/native-build/build-recording-codec.mjs',
  'scripts/native-build/recording-codec-toolchain.mjs',
  'scripts/after-pack.mjs',
  'scripts/windows-package/after-pack-windows.mjs',
  'scripts/asar-scope.mjs',
  'package.json',
  'scripts/update-version.mjs',
  'scripts/verify-package-version.mjs',
  'electron-builder.yml',
  'electron-builder.update-smoke.mjs',
  'build-resources/icon.icns',
  'build-resources/dmg-background.png',
  'build-resources/dmg-background@2x.png',
  '../../scripts/artwork/generate-dmg-artwork.mjs',
  'public/artwork/backdrop.webp',
  '../../theme/discord.css',
  '../../scripts/artwork/discord-colors.generated.ts',
  'src/shared/discord-colors.generated.ts',
  'src/renderer/shared/discord-first-paint.generated.css',
  'src/renderer/shared/discord-overlay.generated.css',
  'build-resources/entitlements.mac.plist',
  'scripts/mac-package/before-pack-macos.mjs',
  'scripts/mac-package/mac-update-provenance.mjs',
  'scripts/mac-package/mac-update-smoke-config.mjs',
  'scripts/mac-package/package-mac-update-smoke.mjs',
  'scripts/mac-package/mac-update-builds.mjs',
  'scripts/mac-package/mac-update-input.mjs',
  'scripts/verify-package-version.mjs',
  'scripts/build-timing.mjs',
  'scripts/mac-package/run-mac-update-smoke.mjs',
  'e2e/mac-packaged-update.smoke.spec.ts',
  'playwright.update-smoke.config.ts',
  '../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs',
  '../../scripts/development/cache/electron-cache.mjs',
  '../../scripts/development/cache/gradle-download-cache.mjs',
  '../../scripts/development/cache/native-dependency-cache.mjs',
  '../../scripts/development/cache/native-source-cache.mjs',
  '../../scripts/development/cache/bundler-download-cache.mjs',
  '../../scripts/development/cache/NuGet.Config',
  '../../pnpm-lock.yaml',
  '../../pnpm-workspace.yaml',
  '../../.npmrc',
  '../../package.json',
  '../../scripts/toolchain/scripts/library-build.mjs',
  '../../scripts/toolchain/scripts',
  '../../.nvmrc',
]);

const FEED_URL = 'http://127.0.0.1:48219';

export function currentMacUpdateInputDigest() {
  const files = MAC_UPDATE_INPUT_ROOTS.flatMap((relative) =>
    collectFiles(path.resolve(macUpdateAppRoot, relative)),
  );
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(path.relative(macUpdateGitRoot, file));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function macUpdateFileProof(file) {
  const relative = path.relative(macUpdateSmokeRoot, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`macOS update artifact 必须位于输出根：${file}`);
  }
  if (!existsSync(file) || !lstatSync(file).isFile()) {
    throw new Error(`macOS update artifact 不存在或不是文件：${file}`);
  }
  return {
    path: relative,
    sha256: sha256File(file),
    bytes: statSync(file).size,
  };
}

export function writeMacUpdateManifest(artifacts) {
  assertArtifactLanes(artifacts);
  const manifest = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    sourceInputSha256: currentMacUpdateInputDigest(),
    signingIdentity: macSigningIdentity(),
    feedUrl: FEED_URL,
    artifacts,
  };
  writeFileSync(macUpdateManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function assertCurrentMacUpdatePackage() {
  if (!existsSync(macUpdateManifestPath)) {
    throw new Error(`缺少 macOS update 来源清单：${macUpdateManifestPath}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(macUpdateManifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`macOS update 来源清单无效：${String(error)}`);
  }
  if (
    manifest.schemaVersion !== 2 ||
    manifest.signingIdentity !== macSigningIdentity() ||
    manifest.feedUrl !== FEED_URL ||
    !Array.isArray(manifest.artifacts)
  ) {
    throw new Error('macOS update 来源清单 schema 或签名配置不匹配');
  }
  assertArtifactLanes(manifest.artifacts);
  if (manifest.sourceInputSha256 !== currentMacUpdateInputDigest()) {
    throw new Error('拒绝陈旧 macOS update 候选：当前源码与来源摘要不匹配');
  }
  for (const artifact of manifest.artifacts) {
    for (const proof of [
      artifact.zip,
      artifact.metadata,
      ...(artifact.dmg ? [artifact.dmg] : []),
    ]) {
      const file = path.resolve(macUpdateSmokeRoot, proof.path);
      const relative = path.relative(macUpdateSmokeRoot, file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`macOS update artifact 路径逃出输出根：${proof.path}`);
      }
      if (
        !existsSync(file) ||
        !lstatSync(file).isFile() ||
        statSync(file).size !== proof.bytes ||
        sha256File(file) !== proof.sha256
      ) {
        throw new Error(`macOS update artifact 已被替换或篡改：${proof.path}`);
      }
    }
  }
  return manifest;
}

function assertArtifactLanes(artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length !== 2) {
    throw new Error('macOS update 必须恰有 old/new 两条 artifact lane');
  }
  const lanes = artifacts.map(({ lane }) => lane).sort();
  if (lanes[0] !== 'new' || lanes[1] !== 'old') {
    throw new Error('macOS update artifact lane 必须精确等于 old/new');
  }
  const old = artifacts.find(({ lane }) => lane === 'old');
  const fresh = artifacts.find(({ lane }) => lane === 'new');
  if (!old?.dmg || fresh?.dmg) {
    throw new Error('macOS update 只允许 old lane 携带首次安装 DMG');
  }
  if (old.version !== packageVersion || fresh.version !== nextUpdateVersion(packageVersion)) {
    throw new Error('macOS update 必须绑定 package 当前版本与相邻升级版本');
  }
  for (const artifact of artifacts) {
    if (!semver.valid(artifact.version)) {
      throw new Error(`macOS update artifact 版本无效：${String(artifact.version)}`);
    }
    for (const proof of [
      artifact.zip,
      artifact.metadata,
      ...(artifact.dmg ? [artifact.dmg] : []),
    ]) {
      if (
        !proof ||
        typeof proof.path !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(proof.sha256 ?? '') ||
        !Number.isSafeInteger(proof.bytes) ||
        proof.bytes <= 0
      )
        throw new Error('macOS update artifact proof 无效');
    }
  }
}

function collectFiles(target) {
  if (!existsSync(target)) throw new Error(`macOS update 输入缺失：${target}`);
  const metadata = lstatSync(target);
  if (metadata.isSymbolicLink()) throw new Error(`macOS update 输入不允许符号链接：${target}`);
  if (metadata.isFile()) return [target];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) =>
    collectFiles(path.join(target, entry.name)),
  );
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
