import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import {
  copyElectronAppBundle,
  configureShellActivation,
} from '../../../scripts/dev/prepare-electron-shell.mjs';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Electron 运行壳复制', () => {
  it.runIf(process.platform === 'darwin')(
    'E2E 壳在启动前声明后台身份，Dev 壳保持普通应用身份',
    () => {
      const directory = mkdtempSync(path.join(tmpdir(), 'pressay-electron-activation-'));
      temporaryDirectories.push(directory);
      const plist = path.join(directory, 'Info.plist');
      writeFileSync(
        plist,
        '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>',
      );
      const read = () =>
        JSON.parse(
          execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], {
            encoding: 'utf8',
          }),
        );
      const original = readFileSync(plist, 'utf8');
      configureShellActivation(plist, 'development');

      expect(readFileSync(plist, 'utf8')).toBe(original);
      configureShellActivation(plist, 'e2e');

      expect(read().LSUIElement).toBe(true);
    },
  );

  it('逐字保留 framework 相对符号链接，使客机换挂载点后仍可解析', () => {
    const fixture = mkdtempSync(path.join(tmpdir(), 'pressay-electron-shell-'));
    temporaryDirectories.push(fixture);
    const source = path.join(fixture, 'Electron.app');
    const target = path.join(fixture, 'Pressay E2E.app');
    const framework = path.join(source, 'Contents', 'Frameworks', 'Electron.framework');

    mkdirSync(path.join(framework, 'Versions', 'A'), { recursive: true });
    writeFileSync(path.join(framework, 'Versions', 'A', 'Electron'), 'binary');
    symlinkSync('A', path.join(framework, 'Versions', 'Current'));
    symlinkSync('Versions/Current/Electron', path.join(framework, 'Electron'));

    copyElectronAppBundle(source, target);
    rmSync(source, { recursive: true, force: true });

    const copiedFramework = path.join(target, 'Contents', 'Frameworks', 'Electron.framework');

    expect(readlinkSync(path.join(copiedFramework, 'Versions', 'Current'))).toBe('A');
    expect(readlinkSync(path.join(copiedFramework, 'Electron'))).toBe(
      path.join('Versions', 'Current', 'Electron'),
    );
    expect(readFileSync(path.join(copiedFramework, 'Electron'), 'utf8')).toBe('binary');
  });
});
