import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  codecArchiveDirectory,
  prepareCodecArchives,
  windowsCodecToolchain,
} from '../../../scripts/native-build/recording-codec-toolchain.mjs';

const directories: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function sourceFixture(status = 200, interruptFirst = false) {
  const body = Buffer.from('Pressay codec archive fixture');
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(status, { 'content-length': body.length });
    if (interruptFirst && requests === 1) {
      response.write(body.subarray(0, Math.floor(body.length / 2)));
      setImmediate(() => response.destroy());
      return;
    }
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture 没有派生端口');
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-codec-archive-'));
  directories.push(directory);
  // The loopback port will be reused, and the TMPDIR for product acceptance may also be located within the repository.
  const cacheParent = path.join(homedir(), '.cache/deepflywheel/source-cache-tests');
  mkdirSync(cacheParent, { recursive: true });
  const cacheRoot = mkdtempSync(path.join(cacheParent, 'desktop-codec-'));
  directories.push(cacheRoot);
  const sources = {
    opus: {
      url: `http://127.0.0.1:${address.port}/opus.tar.gz`,
      sha256: createHash('sha256').update(body).digest('hex'),
    },
  };
  return {
    directory,
    body,
    sources,
    requests: () => requests,
    prepare: (destination = directory) =>
      prepareCodecArchives(sources, destination, { root: cacheRoot }),
  };
}

describe('编码库源码下载使用真实 curl 并保留固定哈希', () => {
  it('清洁检出删除编译输出后仍复用已验哈希的源归档', async () => {
    const fixture = await sourceFixture();
    execFileSync('git', ['init', '--quiet', fixture.directory]);
    const archives = codecArchiveDirectory(fixture.directory);
    const output = path.join(fixture.directory, 'native', 'recording-codec', 'build');
    mkdirSync(output, { recursive: true });
    writeFileSync(path.join(output, 'old.dll'), 'old compiled output');
    await fixture.prepare(archives);
    execFileSync('git', ['clean', '-ffdxq', '-e', 'node_modules'], { cwd: fixture.directory });

    expect(existsSync(output)).toBe(false);

    await fixture.prepare(archives);

    expect(fixture.requests()).toBe(1);
    expect(readFileSync(path.join(archives, 'opus.tar.gz'))).toEqual(fixture.body);
  });

  it('替换损坏缓存，验证完整内容后才发布，下一次复用正确归档', async () => {
    const fixture = await sourceFixture();
    const archive = path.join(fixture.directory, 'opus.tar.gz');
    writeFileSync(archive, 'corrupted');
    await fixture.prepare();

    expect(readFileSync(archive)).toEqual(fixture.body);

    await fixture.prepare();

    expect(fixture.requests()).toBe(1);
    expect(readdirSync(fixture.directory)).toEqual(['opus.tar.gz']);
  });

  it('下载内容不符合预期哈希时拒绝发布并清理半成品', async () => {
    const fixture = await sourceFixture();
    fixture.sources.opus.sha256 = createHash('sha256').update('different archive').digest('hex');

    await expect(fixture.prepare()).rejects.toThrow('SHA-256');
    expect(readdirSync(fixture.directory)).toEqual([]);
  });

  it('传输中途断连后重试，清除前次残片后只发布完整归档', async () => {
    const fixture = await sourceFixture(200, true);
    await fixture.prepare();

    expect(fixture.requests()).toBe(2);
    expect(readFileSync(path.join(fixture.directory, 'opus.tar.gz'))).toEqual(fixture.body);
    expect(readdirSync(fixture.directory)).toEqual(['opus.tar.gz']);
  });

  it('HTTP 下载失败时不留下可被构建误用的归档', async () => {
    const fixture = await sourceFixture(404);

    await expect(fixture.prepare()).rejects.toThrow(/404/u);
    expect(readdirSync(fixture.directory)).toEqual([]);
  });
});

describe('Windows 编码库显式选择支持平台参数的 Visual Studio', () => {
  it('普通 PATH 没有 cmake 时，从含空格的同一 VS 实例定位 CMake 与匹配生成器', () => {
    const queries: { command: string; args: string[] }[] = [];
    const installationPath = 'D:\\Visual Studio\\Build Tools';
    const cmake = path.win32.join(
      installationPath,
      'Common7',
      'IDE',
      'CommonExtensions',
      'Microsoft',
      'CMake',
      'CMake',
      'bin',
      'cmake.exe',
    );
    const execute = (command: string, args: string[]) => {
      queries.push({ command, args });
      if (command === 'cmake')
        throw Object.assign(new Error('cmake 不在 PATH'), { code: 'ENOENT' });
      return args.includes('json')
        ? JSON.stringify([{ installationVersion: '18.10.12201.205', installationPath }])
        : JSON.stringify({
            generators: [
              { name: 'Ninja', platformSupport: false },
              { name: 'Visual Studio 18 unsupported', platformSupport: false },
              { name: 'Visual Studio 17 2022', platformSupport: true },
              { name: 'Visual Studio 18 2026', platformSupport: true },
            ],
          });
    };

    expect(windowsCodecToolchain({ execute, environment: {} })).toEqual({
      cmake,
      generator: 'Visual Studio 18 2026',
      installationPath,
    });
    expect(queries[0]?.args).toEqual(
      expect.arrayContaining([
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
        'Microsoft.VisualStudio.Component.VC.CMake.Project',
      ]),
    );
    expect(queries[1]).toEqual({ command: cmake, args: ['-E', 'capabilities'] });
  });

  it.each([
    '',
    '[]',
    JSON.stringify([{ installationVersion: '18.10.0', installationPath: 'relative' }]),
  ])('没有完整 Visual Studio 组件与安装路径时在下载与编译之前失败：%s', (result) => {
    expect(() => windowsCodecToolchain({ execute: () => result, environment: {} })).toThrow(
      'x64 与 ARM64',
    );
  });

  it('随附 CMake 丢失时显性失败，不回退 PATH 上的另一套 CMake', () => {
    const execute = (_command: string, args: string[]) => {
      if (args.includes('json'))
        return JSON.stringify([
          { installationVersion: '18.10.0', installationPath: 'C:\\BuildTools' },
        ]);
      throw Object.assign(new Error('随附 CMake 缺失'), { code: 'ENOENT' });
    };

    expect(() => windowsCodecToolchain({ execute, environment: {} })).toThrow('随附 CMake 缺失');
  });

  it('CMake 只有 Ninja 或其他版本的生成器时不把平台参数交给它们', () => {
    const execute = (_command: string, args: string[]) =>
      args.includes('json')
        ? JSON.stringify([{ installationVersion: '18.10.0', installationPath: 'C:\\BuildTools' }])
        : JSON.stringify({ generators: [{ name: 'Ninja', platformSupport: false }] });

    expect(() => windowsCodecToolchain({ execute, environment: {} })).toThrow('Visual Studio 18');
  });
});
