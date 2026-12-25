import type { Stats } from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/Users/ignored' } }));

const { prewarmPreparedMacUpdate } = await import('../../src/main/updates/mac-update-readiness.js');

const HOME = path.resolve('/Users/update-test');
const IDENTIFIER = 'ai.pressay.desktop';
const SHIPIT = path.join(HOME, 'Library', 'Caches', `${IDENTIFIER}.ShipIt`);
const BUNDLE = path.join(SHIPIT, 'Pressay.app');

const accessMock = vi.fn<(filePath: string) => Promise<void>>();
const lstatMock = vi.fn<(filePath: string) => Promise<Stats>>();
const realpathMock = vi.fn<(filePath: string) => Promise<string>>();
const runMock = vi.fn<(command: string, args: string[], timeout?: number) => Promise<string>>();
const dependencies = {
  access: accessMock,
  homeDirectory: () => HOME,
  lstat: lstatMock,
  realpath: realpathMock,
  run: runMock,
};

const stableDirectory = {
  dev: 1,
  ino: 2,
  isDirectory: () => true,
  isSymbolicLink: () => false,
} as unknown as Stats;

beforeEach(() => {
  vi.clearAllMocks();
  accessMock.mockResolvedValue(undefined);
  lstatMock.mockResolvedValue(stableDirectory);
  realpathMock.mockImplementation(async (filePath) => filePath);
  runMock.mockImplementation(async (command) =>
    command === '/usr/bin/plutil' ? pathToFileURL(BUNDLE).href : 'scan succeeded',
  );
});

describe('macOS staged update Gatekeeper readiness', () => {
  it('gktool 不存在时明确使用 Squirrel 自身签名验证，不读取任何 staged 路径', async () => {
    accessMock.mockRejectedValueOnce(new Error('ENOENT'));

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).resolves.toBe('unsupported');
    expect(accessMock).toHaveBeenCalledOnce();
    expect(accessMock).toHaveBeenCalledWith('/usr/bin/gktool');
    expect(runMock).not.toHaveBeenCalled();
  });

  it('只扫描 ShipIt 目录内且带 Info.plist 的 app bundle，并使用两分钟硬超时', async () => {
    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).resolves.toBe('scanned');

    expect(runMock).toHaveBeenNthCalledWith(1, '/usr/bin/plutil', [
      '-extract',
      'updateBundleURL',
      'raw',
      '--',
      path.join(SHIPIT, 'ShipItState.plist'),
    ]);
    expect(accessMock).toHaveBeenNthCalledWith(2, path.join(BUNDLE, 'Contents', 'Info.plist'));
    expect(runMock).toHaveBeenNthCalledWith(2, '/usr/bin/gktool', ['scan', BUNDLE], 120_000);
  });

  it.each([
    ['ShipIt 外路径', path.join(HOME, 'Downloads', 'Pressay.app')],
    ['非 app 产物', path.join(SHIPIT, 'Pressay.pkg')],
  ])('%s 在 Gatekeeper 执行前被拒绝', async (_name, stagedPath) => {
    runMock.mockResolvedValueOnce(pathToFileURL(stagedPath).href);

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).rejects.toThrow(
      'outside its ShipIt directory',
    );
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(accessMock).toHaveBeenCalledTimes(1);
  });

  it('拒绝非 file URL，不能把远端地址解释成 staged bundle', async () => {
    runMock.mockResolvedValueOnce('https://pressay.invalid/Pressay.app');

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).rejects.toThrow();
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it('拒绝 ShipIt 内指向目录外的 staged app 符号链接', async () => {
    const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'pressay-update-readiness-'));
    const temporaryHome = path.join(temporaryRoot, 'home');
    const temporaryShipIt = path.join(temporaryHome, 'Library', 'Caches', `${IDENTIFIER}.ShipIt`);
    const outsideBundle = path.join(temporaryRoot, 'outside', 'Pressay.app');
    const stagedLink = path.join(temporaryShipIt, 'Pressay.app');
    mkdirSync(path.join(outsideBundle, 'Contents'), { recursive: true });
    mkdirSync(temporaryShipIt, { recursive: true });
    symlinkSync(outsideBundle, stagedLink, 'dir');
    const actualRun = vi.fn(async (command: string) =>
      command === '/usr/bin/plutil' ? pathToFileURL(stagedLink).href : 'scan succeeded',
    );

    try {
      await expect(
        prewarmPreparedMacUpdate(IDENTIFIER, {
          access: async () => undefined,
          homeDirectory: () => temporaryHome,
          lstat,
          realpath,
          run: actualRun,
        }),
      ).rejects.toThrow('symbolic link');
      expect(actualRun).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });

  it('Gatekeeper 扫描期间 bundle 身份改变时 fail closed', async () => {
    realpathMock
      .mockResolvedValueOnce(HOME)
      .mockResolvedValueOnce(SHIPIT)
      .mockResolvedValueOnce(BUNDLE)
      .mockResolvedValueOnce(`${BUNDLE}.swapped`);

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).rejects.toThrow(
      'changed during Gatekeeper scan',
    );
    expect(runMock).toHaveBeenNthCalledWith(2, '/usr/bin/gktool', ['scan', BUNDLE], 120_000);
  });

  it('ShipIt plist、bundle 完整性或 Gatekeeper 任一步失败都会显式拒绝', async () => {
    runMock.mockRejectedValueOnce(new Error('invalid plist'));

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).rejects.toThrow(
      'invalid plist',
    );

    runMock.mockImplementationOnce(async () => pathToFileURL(BUNDLE).href);
    accessMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('missing Info.plist'));

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).rejects.toThrow(
      'missing Info.plist',
    );

    accessMock.mockResolvedValue(undefined);
    runMock
      .mockImplementationOnce(async () => pathToFileURL(BUNDLE).href)
      .mockRejectedValueOnce(new Error('Gatekeeper rejected'));

    await expect(prewarmPreparedMacUpdate(IDENTIFIER, dependencies)).rejects.toThrow(
      'Gatekeeper rejected',
    );
  });
});
