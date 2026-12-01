import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { writeCurrentWindowsInstallerChecksum } from '../../../scripts/windows-package/windows-installer-checksum.mjs';
import { assertWindowsPackageCandidate } from '../../../scripts/windows-package/windows-package-provenance.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Windows 权威 checksum 写入', () => {
  it('缺 manifest 时 fail-closed，不生成 checksum', () => {
    const fixture = createFixture(false);

    expect(() => writeChecksum(fixture)).toThrow('缺少');
    expect(existsSync(fixture.checksum)).toBe(false);
  });

  it('当前 input 与 manifest 来源不同时拒绝陈旧候选', () => {
    const fixture = createFixture(true);
    fixture.currentInputSha256 = 'current-input';

    expect(() => writeChecksum(fixture)).toThrow('来源摘要不匹配');
    expect(existsSync(fixture.checksum)).toBe(false);
  });

  it('manifest 之后安装器被篡改时拒绝写权威 checksum', () => {
    const fixture = createFixture(true);
    writeFileSync(fixture.installer, 'tampered-installer');

    expect(() => writeChecksum(fixture)).toThrow('被替换或篡改');
    expect(existsSync(fixture.checksum)).toBe(false);
  });

  it('当前 manifest/input/installer 一致时写入与安装器绑定的 checksum', () => {
    const fixture = createFixture(true);
    const checksum = writeChecksum(fixture);

    expect(readFileSync(fixture.checksum, 'utf8')).toBe(
      `${checksum}  ${path.basename(fixture.installer)}\n`,
    );
  });
});

interface Fixture {
  readonly installer: string;
  readonly manifest: string;
  readonly checksum: string;
  currentInputSha256: string;
}

function createFixture(withManifest: boolean): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-checksum-'));
  temporaryDirectories.push(root);
  const installer = path.join(root, 'Pressay-1.0.0-windows.exe');
  const manifest = path.join(root, 'Pressay-1.0.0-windows.build.json');
  const checksum = `${installer}.sha256`;
  const bytes = Buffer.from('current-installer');
  writeFileSync(installer, bytes);
  if (withManifest) {
    writeFileSync(
      manifest,
      JSON.stringify({
        schemaVersion: 4,
        version: '1.0.0',
        signingMode: 'production',
        inputSha256: 'manifest-input',
        installerSha256: createHash('sha256').update(bytes).digest('hex'),
        installerBytes: bytes.byteLength,
      }),
    );
  }
  return { installer, manifest, checksum, currentInputSha256: 'manifest-input' };
}

function writeChecksum(fixture: Fixture): string {
  return writeCurrentWindowsInstallerChecksum({
    installer: fixture.installer,
    checksumPath: fixture.checksum,
    assertPackage: () =>
      assertWindowsPackageCandidate({
        mode: 'production',
        installer: fixture.installer,
        manifestPath: fixture.manifest,
        version: '1.0.0',
        currentInputSha256: () => fixture.currentInputSha256,
      }),
  });
}
