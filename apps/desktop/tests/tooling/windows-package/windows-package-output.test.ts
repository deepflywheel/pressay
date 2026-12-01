import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  assertPortableWindowsPayloadArchive,
  cleanWindowsPackageOutput,
  prepareSignedWindowsPackageBuild,
  type WindowsPackageOutputOptions,
} from '../../../scripts/windows-package/windows-package-output.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Windows package 输出清理', () => {
  it('删除同版本缓存与证据，但保留输出根的无关文件', () => {
    const fixture = createFixture();

    cleanWindowsPackageOutput(fixture.options);

    for (const target of fixture.targets) expect(existsSync(target), target).toBe(false);

    expect(readFileSync(fixture.sentinel, 'utf8')).toBe('keep');
  });

  it('签名 preflight 抛错前已先使旧 installer/manifest/cache 失效', () => {
    const fixture = createFixture();
    let observedCleanOutput = false;

    expect(() =>
      prepareSignedWindowsPackageBuild(fixture.options, () => {
        observedCleanOutput = fixture.targets.every((target) => !existsSync(target));
        throw new Error('preflight unavailable');
      }),
    ).toThrow('preflight unavailable');

    expect(observedCleanOutput).toBe(true);
    expect(readFileSync(fixture.sentinel, 'utf8')).toBe('keep');
  });

  it('拒绝会在 Windows 上伪装 PE 的 macOS AppleDouble 元数据', () => {
    expect(() =>
      assertPortableWindowsPayloadArchive([
        'win-unpacked/Pressay.exe',
        'win-unpacked/._d3dcompiler_47.dll',
      ]),
    ).toThrow('macOS 元数据文件');
    expect(() =>
      assertPortableWindowsPayloadArchive([
        'win-unpacked/Pressay.exe',
        'win-unpacked/resources/app.asar',
      ]),
    ).not.toThrow();
  });
});

function createFixture(): {
  options: WindowsPackageOutputOptions;
  targets: string[];
  sentinel: string;
} {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-windows-output-'));
  temporaryDirectories.push(root);
  const installer = path.join(root, 'Pressay.exe');
  const manifest = path.join(root, 'Pressay.build.json');
  const extra = path.join(root, 'Pressay-x64-payload.zip');
  const targets = [
    path.join(root, '.cache'),
    path.join(root, 'win-unpacked'),
    path.join(root, 'win-arm64-unpacked'),
    installer,
    `${installer}.blockmap`,
    `${installer}.sha256`,
    manifest,
    extra,
  ];
  for (const target of targets) {
    if (path.extname(target)) {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, 'stale');
    } else {
      mkdirSync(target, { recursive: true });
      writeFileSync(path.join(target, 'stale'), 'stale');
    }
  }
  const sentinel = path.join(root, 'unrelated-release.txt');
  writeFileSync(sentinel, 'keep');
  return {
    options: {
      packageRoot: root,
      installer,
      manifest,
      extraArtifacts: [extra],
    },
    targets,
    sentinel,
  };
}
