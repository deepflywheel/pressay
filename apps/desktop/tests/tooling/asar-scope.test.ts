import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import {
  asarScopeViolations,
  assertAsarScope,
  assertPackagedAsarScope,
  readAsarEntries,
} from '../../scripts/asar-scope.mjs';

const appRoot = path.resolve('.');
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

type Node = { files: Record<string, Node> } | { size: number; offset?: string; unpacked?: boolean };

/** Archive with only the header index in asar format: Door Access Read-Only Header. */
function writeAsar(paths: Record<string, number | { size: number; unpacked: true }>): string {
  const root: { files: Record<string, Node> } = { files: {} };
  for (const [entryPath, spec] of Object.entries(paths)) {
    const parts = entryPath.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part] as { files: Record<string, Node> };
    }
    node.files[parts.at(-1)!] = typeof spec === 'number' ? { size: spec, offset: '0' } : spec;
  }
  const json = Buffer.from(JSON.stringify(root));
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(json.length + 8, 4);
  header.writeUInt32LE(json.length + 4, 8);
  header.writeUInt32LE(json.length, 12);
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-asar-scope-'));
  temporaryDirectories.push(directory);
  const file = path.join(directory, 'app.asar');
  writeFileSync(file, Buffer.concat([header, json]));
  return file;
}

const darwinPackage = {
  'package.json': 1,
  'dist/main/index.js': 100,
  'dist/renderer/index.html': 10,
  'node_modules/zod/index.js': 10,
  'node_modules/koffi/index.js': 10,
  'node_modules/koffi/package.json': 1,
  'node_modules/koffi/build/koffi/darwin_arm64/koffi.node': { size: 4, unpacked: true as const },
  'node_modules/koffi/build/koffi/darwin_x64/koffi.node': { size: 4, unpacked: true as const },
};

describe('app.asar 范围门禁', () => {
  it('读取头部索引，含 unpacked 项', () => {
    const entries = readAsarEntries(writeAsar(darwinPackage));

    expect(entries).toContainEqual({
      path: 'node_modules/koffi/build/koffi/darwin_x64/koffi.node',
      size: 4,
      unpacked: true,
    });
    expect(entries).toContainEqual({ path: 'dist/main/index.js', size: 100, unpacked: false });
  });

  it('只含 dist、package.json 与目标平台依赖时放行', () => {
    expect(() => assertAsarScope(writeAsar(darwinPackage), 'darwin')).not.toThrow();
  });

  it('拦截 1.3.1 那样混入的工程目录，并按体积汇总', () => {
    const asar = writeAsar({
      ...darwinPackage,
      'native/windows-helper/build/win-x64/pressay-windows-helper.exe': 161_700_000,
      'native/windows-helper/build/win-arm64/pressay-windows-helper.exe': 174_800_000,
      'dist-e2e/main/index.js': 1,
      'src/main/index.ts': 1,
      'e2e/__screenshots__/a.png': 1,
    });

    expect(() => assertAsarScope(asar, 'darwin')).toThrow(
      /越界：5 项，合计 336\.5 MB[\s\S]*native\/windows-helper/u,
    );
  });

  it('拦截开发资源、source map、Koffi 源码与非目标平台模块', () => {
    const reasons = asarScopeViolations(
      [
        { path: 'dist/assets/appIconDev.png', size: 1, unpacked: false },
        { path: 'dist/main/index.js.map', size: 1, unpacked: false },
        { path: 'node_modules/koffi/src/koffi/src/ffi.cc', size: 1, unpacked: true },
        {
          path: 'node_modules/koffi/vendor/node-api-headers/include/node_api.h',
          size: 1,
          unpacked: true,
        },
        { path: 'node_modules/koffi/build/koffi/linux_x64/koffi.node', size: 1, unpacked: true },
        { path: 'node_modules/koffi/build/koffi/win32_x64/koffi.node', size: 1, unpacked: true },
        ...Object.keys(darwinPackage).map((entryPath) => ({
          path: entryPath,
          size: 1,
          unpacked: false,
        })),
      ],
      'darwin',
    ).map((item) => item.path);

    expect(reasons).toEqual([
      'dist/assets/appIconDev.png',
      'dist/main/index.js.map',
      'node_modules/koffi/src/koffi/src/ffi.cc',
      'node_modules/koffi/vendor/node-api-headers/include/node_api.h',
      'node_modules/koffi/build/koffi/linux_x64/koffi.node',
      'node_modules/koffi/build/koffi/win32_x64/koffi.node',
    ]);
  });

  it('缺少主进程入口或目标平台 Koffi 模块时失败', () => {
    const missing = asarScopeViolations(
      [
        { path: 'package.json', size: 1, unpacked: false },
        { path: 'node_modules/koffi/build/koffi/win32_x64/koffi.node', size: 1, unpacked: true },
      ],
      'win32',
    ).map((item) => item.path);

    expect(missing).toEqual([
      'dist/main/index.js',
      'node_modules/koffi/build/koffi/win32_arm64/koffi.node',
    ]);
  });

  it('afterPack 按打包器给出的 resources 目录定位 app.asar', () => {
    const asar = writeAsar({
      'package.json': 1,
      'dist/main/index.js': 1,
      'node_modules/koffi/build/koffi/win32_x64/koffi.node': 1,
      'node_modules/koffi/build/koffi/win32_arm64/koffi.node': 1,
      'tests/fixture.ts': 1,
    });
    const getResourcesDir = vi.fn(() => path.dirname(asar));
    const context = {
      appOutDir: '/out/win-unpacked',
      electronPlatformName: 'win32',
      packager: { getResourcesDir },
    };

    expect(() => assertPackagedAsarScope(context)).toThrow('tests/fixture.ts');
    expect(getResourcesDir).toHaveBeenCalledWith('/out/win-unpacked');
    mkdirSync(path.join(path.dirname(asar), 'empty'));
    getResourcesDir.mockReturnValue(path.join(path.dirname(asar), 'empty'));

    expect(() => assertPackagedAsarScope(context)).toThrow('缺少 app.asar');
  });

  it('白名单完整写在各平台 files，不设顶层 files', () => {
    // When top-level files coexist with platform files that only contain excluded items, electron-builder will inject `**/*` into the entire project directory.
    const config = parse(readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8'));

    expect(config.files).toBeUndefined();
    expect(config.afterPack).toBe('scripts/after-pack.mjs');
    for (const platform of ['mac', 'win']) {
      expect(config[platform].files).toEqual(
        expect.arrayContaining([
          'package.json',
          '!node_modules/koffi/{src,vendor,doc}/**/*',
          {
            from: '../../artifacts/desktop/dist',
            to: 'dist',
            filter: ['**/*', '!assets/appIconDev.png', '!assets/appIconE2E.png', '!**/*.map'],
          },
        ]),
      );
    }
    const shared = (files: unknown[]) =>
      files.filter(
        (pattern) =>
          typeof pattern !== 'string' || !pattern.startsWith('!node_modules/koffi/build/'),
      );

    expect(shared(config.mac.files)).toEqual(shared(config.win.files));
  });
});
