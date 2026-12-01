import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  cleanMacPackageOutput,
  macPackageArtifacts,
  macPackageRoot,
} from '../../../scripts/mac-package/mac-package-output.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('macOS package 输出', () => {
  it('产物名与 electron-builder 配置一致，预发布版本不会匹配到同核心版本的正式包', () => {
    const config = parse(readFileSync('electron-builder.yml', 'utf8')) as {
      dmg: { artifactName: string };
    };

    expect(config.dmg.artifactName.replace('${version}', '1.1.0')).toBe(
      macPackageArtifacts('1.1.0').dmg,
    );
    expect(macPackageArtifacts('1.1.0')).toMatchObject({
      dmg: 'Pressay-1.1.0.dmg',
      zip: 'Pressay-1.1.0-universal-mac.zip',
      feed: 'latest-mac.yml',
    });
    expect(macPackageArtifacts('1.1.0-beta.1').dmg).toBe('Pressay-1.1.0-beta.1.dmg');
  });

  it('产物根就是本产品 artifacts 下 electron-builder 的输出目录，收尾与发布从同一处取件', () => {
    const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
    }).trim();

    expect(macPackageRoot).toBe(path.join(gitRoot, 'artifacts/desktop/package'));
  });

  it('打包前清掉同版本 macOS 产物与 feed，保留 Windows 产物与其他版本', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pressay-mac-output-'));
    directories.push(root);
    const touch = (name: string) => {
      const file = path.join(root, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'x');
      return file;
    };
    const removed = [
      'Pressay-1.1.0.dmg',
      'Pressay-1.1.0.dmg.blockmap',
      'Pressay-1.1.0-universal-mac.zip',
      'Pressay-1.1.0-universal-mac.zip.blockmap',
      'latest-mac.yml',
      'mac-universal/Pressay.app/Contents/Info.plist',
    ].map(touch);
    const kept = ['Pressay-1.1.0-beta.1.dmg', 'Pressay-1.1.0-windows.exe', 'latest.yml'].map(touch);

    cleanMacPackageOutput({ packageRoot: root, version: '1.1.0' });

    for (const file of removed) expect(existsSync(file), file).toBe(false);
    for (const file of kept) expect(existsSync(file), file).toBe(true);

    expect(() =>
      cleanMacPackageOutput({ packageRoot: path.parse(root).root, version: '1.1.0' }),
    ).toThrow('文件系统根');
  });
});
