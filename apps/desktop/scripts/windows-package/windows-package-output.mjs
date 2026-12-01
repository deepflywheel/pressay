import { rmSync } from 'node:fs';
import path from 'node:path';

/**
 * Cleaning up electron-builder will potentially reuse or be used as current evidence for Windows output.
 * Other release files and diagnostic documents within the root directory are not part of this build and should not be deleted entirely.
 */
export function cleanWindowsPackageOutput({
  packageRoot,
  installer,
  manifest,
  extraArtifacts = [],
}) {
  const root = path.resolve(packageRoot);
  if (root === path.parse(root).root) throw new Error('Windows package 输出根不得是文件系统根');
  const targets = [
    path.join(root, '.cache'),
    path.join(root, 'win-unpacked'),
    path.join(root, 'win-arm64-unpacked'),
    installer,
    `${installer}.blockmap`,
    `${installer}.sha256`,
    manifest,
    ...extraArtifacts,
  ].map((target) => assertChild(root, target));

  for (const target of new Set(targets)) {
    rmSync(target, { recursive: true, force: true });
  }
}

/** Production packaging requires first invalidating old evidence, followed by executing potentially error-prone certificate prechecks. */
export function prepareSignedWindowsPackageBuild(options, resolveSigningCertificate) {
  cleanWindowsPackageOutput(options);
  return resolveSigningCertificate();
}

export function assertPortableWindowsPayloadArchive(entries) {
  const metadataEntry = entries.find((entry) =>
    entry.split('/').some((segment) => segment === '__MACOSX' || segment.startsWith('._')),
  );
  if (metadataEntry) {
    throw new Error(`Windows x64 payload 包含 macOS 元数据文件：${metadataEntry}`);
  }
}

function assertChild(root, target) {
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Windows package 清理目标必须是输出根内的具体路径：${resolved}`);
  }
  return resolved;
}
