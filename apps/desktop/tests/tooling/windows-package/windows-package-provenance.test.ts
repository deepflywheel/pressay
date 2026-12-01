import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  assertWindowsPackageCandidate,
  assertWindowsReleaseReceipt,
  digestWindowsPackageFiles,
  windowsPackageInputRelativePaths,
  writeWindowsReleaseReceipt,
} from '../../../scripts/windows-package/windows-package-provenance.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Windows package 来源与客机映射', () => {
  it('任一打包脚本内容变化都会改变来源摘要', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-package-input-'));
    temporaryDirectories.push(directory);
    const application = path.join(directory, 'dist.js');
    const packagingScript = path.join(directory, 'package.mjs');
    writeFileSync(application, 'application-v1');
    writeFileSync(packagingScript, 'packaging-v1');
    const before = digestWindowsPackageFiles([application, packagingScript], directory);

    writeFileSync(packagingScript, 'packaging-v2');

    expect(digestWindowsPackageFiles([application, packagingScript], directory)).not.toBe(before);
  });

  it('超时恢复与 checksum runtime 都是实际 provenance 输入', () => {
    const inputs = windowsPackageInputRelativePaths('production');

    expect(inputs).toEqual(
      expect.arrayContaining([
        'scripts/windows-package/windows-package-timeout-recovery.mjs',
        'scripts/windows-package/windows-installer-checksum.mjs',
        'scripts/windows-package/write-win-installer-sha256.mjs',
        'scripts/windows-package/windows-update-feed-server.mjs',
        'scripts/windows-package/windows-signtool.mjs',
        '../../scripts/toolchain/scripts/windows-host',
      ]),
    );

    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-package-runtime-input-'));
    temporaryDirectories.push(directory);
    const probe = path.join(directory, 'run-windows-package-probe.mjs');
    const recovery = path.join(directory, 'windows-package-timeout-recovery.mjs');
    writeFileSync(probe, "import './windows-package-timeout-recovery.mjs';");
    writeFileSync(recovery, 'recovery-v1');
    const before = digestWindowsPackageFiles([probe, recovery], directory);
    writeFileSync(recovery, 'recovery-v2');

    expect(digestWindowsPackageFiles([probe, recovery], directory)).not.toBe(before);
  });

  it('离线候选把相邻版本 installer、metadata 与 blockmap 一起绑定', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pressay-windows-update-proof-'));
    temporaryDirectories.push(root);
    const installer = fixtureFile(root, 'old.exe', 'old-installer');
    const x64PayloadArchive = fixtureFile(root, 'x64.zip', 'x64-payload');
    const updateInstaller = fixtureFile(root, 'new.exe', 'new-installer');
    const updateMetadata = fixtureFile(root, 'latest.yml', 'version: 1.0.1');
    const updateBlockmap = fixtureFile(root, 'new.exe.blockmap', 'blockmap');
    const manifestPath = path.join(root, 'manifest.json');
    const proof = (file: string) => {
      const bytes = readFileSync(file);
      return { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength };
    };
    const oldProof = proof(installer);
    const x64Proof = proof(x64PayloadArchive);
    const updateInstallerProof = proof(updateInstaller);
    const updateMetadataProof = proof(updateMetadata);
    const updateBlockmapProof = proof(updateBlockmap);
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        version: '1.0.0',
        signingMode: 'offline-test',
        certificateThumbprint: 'A'.repeat(40),
        certificateSubjectName: 'Pressay Offline Test Signing fixture',
        inputSha256: 'current',
        installerSha256: oldProof.sha256,
        installerBytes: oldProof.bytes,
        x64PayloadSha256: x64Proof.sha256,
        x64PayloadBytes: x64Proof.bytes,
        updateVersion: '1.0.1',
        updateInstallerSha256: updateInstallerProof.sha256,
        updateInstallerBytes: updateInstallerProof.bytes,
        updateMetadataSha256: updateMetadataProof.sha256,
        updateMetadataBytes: updateMetadataProof.bytes,
        updateBlockmapSha256: updateBlockmapProof.sha256,
        updateBlockmapBytes: updateBlockmapProof.bytes,
      }),
    );
    const options = {
      mode: 'offline-test' as const,
      installer,
      manifestPath,
      version: '1.0.0',
      currentInputSha256: () => 'current',
      x64PayloadArchive,
      updateCandidate: {
        version: '1.0.1',
        installer: updateInstaller,
        metadata: updateMetadata,
        blockmap: updateBlockmap,
      },
    };

    expect(() => assertWindowsPackageCandidate(options)).not.toThrow();
    writeFileSync(updateMetadata, 'tampered');

    expect(() => assertWindowsPackageCandidate(options)).toThrow('update metadata 已被替换或篡改');
  });

  it('正式构建的执行机脚本与共同构建步骤都是来源输入', () => {
    expect(windowsPackageInputRelativePaths('production')).toEqual(
      expect.arrayContaining([
        'scripts/windows-package/windows-release-build.mjs',
        'scripts/windows-package/windows-native-steps.mjs',
        'scripts/windows-package/package-windows.mjs',
      ]),
    );
    expect(windowsPackageInputRelativePaths('offline-test')).toEqual(
      expect.arrayContaining(['scripts/windows-package/windows-native-steps.mjs']),
    );
    expect(windowsPackageInputRelativePaths('offline-test')).not.toContain(
      'scripts/windows-package/windows-release-build.mjs',
    );
  });
});

describe('Windows 正式产物取回回执', () => {
  const head = 'a'.repeat(40);

  function pulledRelease() {
    const root = mkdtempSync(path.join(tmpdir(), 'pressay-windows-release-receipt-'));
    temporaryDirectories.push(root);
    const installer = path.join(root, 'Pressay-9.9.9-windows.exe');
    const manifestPath = path.join(root, 'Pressay-9.9.9-windows.build.json');
    const metadata = path.join(root, 'latest.yml');
    const files = [
      installer,
      `${installer}.blockmap`,
      `${installer}.sha256`,
      metadata,
      manifestPath,
    ];
    writeFileSync(installer, 'signed-installer');
    writeFileSync(`${installer}.blockmap`, 'blockmap');
    writeFileSync(`${installer}.sha256`, 'checksum');
    writeFileSync(metadata, 'version: 9.9.9');
    const manifest = {
      schemaVersion: 4,
      version: '9.9.9',
      signingMode: 'production',
      inputSha256: 'b'.repeat(64),
      installerSha256: createHash('sha256').update('signed-installer').digest('hex'),
      installerBytes: 'signed-installer'.length,
      generatedAt: '2026-10-14T00:00:00.000Z',
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const receipt = path.join(root, 'Pressay-9.9.9-windows.receipt.json');
    writeWindowsReleaseReceipt({ head, manifest, files, receipt });
    const assert = (overrides: { head?: string } = {}) =>
      assertWindowsReleaseReceipt({
        head,
        version: '9.9.9',
        receipt,
        manifestPath,
        installer,
        files,
        ...overrides,
      });
    return { installer, metadata, manifestPath, files, receipt, manifest, assert };
  }

  it('取回件与执行机判定的清单一致且属于候选 HEAD 时通过', () => {
    const release = pulledRelease();

    expect(release.assert()).toEqual(release.manifest);
  });

  it('其他候选 HEAD 的取回件被拒绝', () => {
    const release = pulledRelease();

    expect(() => release.assert({ head: 'c'.repeat(40) })).toThrow('不属于候选');
  });

  it('取回后被替换的发布件被拒绝', () => {
    const release = pulledRelease();
    writeFileSync(release.metadata, 'version: 9.9.8');

    expect(() => release.assert()).toThrow('latest.yml 在取回后被替换或篡改');
  });

  it('与清单不一致的安装器被拒绝', () => {
    const release = pulledRelease();
    writeFileSync(release.installer, 'tampered-installer');

    expect(() => release.assert()).toThrow('取回的 Windows 安装器与执行机来源清单不一致');
  });

  it('离线测试签名的清单不能冒充正式构建', () => {
    const release = pulledRelease();
    const offline = { ...release.manifest, signingMode: 'offline-test' };
    writeFileSync(release.manifestPath, `${JSON.stringify(offline, null, 2)}\n`);
    writeWindowsReleaseReceipt({
      head,
      manifest: offline,
      files: release.files,
      receipt: release.receipt,
    });

    expect(() => release.assert()).toThrow('不是本版本的正式签名构建');
  });

  it('清单在取回后被改写时被拒绝', () => {
    const release = pulledRelease();
    writeFileSync(
      release.manifestPath,
      `${JSON.stringify({ ...release.manifest, inputSha256: 'd'.repeat(64) }, null, 2)}\n`,
    );

    expect(() => release.assert()).toThrow('与执行机判定时不一致');
  });
});

function fixtureFile(root: string, name: string, contents: string): string {
  const file = path.join(root, name);
  writeFileSync(file, contents);
  return file;
}
