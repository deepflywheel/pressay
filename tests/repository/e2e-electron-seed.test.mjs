import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  cacheArchive,
  installArchive,
  installedEvidence,
  lockedElectron,
} from '../../scripts/verification/e2e/electron-seed.mjs';

const pinned = lockedElectron();
const fixtureBody = Buffer.from('offline Electron archive');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'electron-seed-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const spec = { ...pinned, checksum: sha256(fixtureBody), directory: root };
  const cacheRoot = path.join(root, 'cache');
  return { root, spec, cacheRoot };
}

test('两次并行准备同一版 Electron 只下载一次，缓存损坏时重新获取并核对锁定的校验和', async (t) => {
  const { spec, cacheRoot } = fixture(t);
  let count = 0;
  const request = async (url) => {
    assert.equal(
      url,
      `https://github.com/electron/electron/releases/download/v${spec.version}/${spec.filename}`,
    );
    count++;
    return new Response(fixtureBody);
  };
  const prepare = () => cacheArchive(spec, { cacheRoot, request });
  const [first, second] = await Promise.all([prepare(), prepare()]);
  assert.equal(count, 1);
  assert.equal(first, second);
  assert.deepEqual(fs.readFileSync(first), fixtureBody);
  fs.writeFileSync(first, 'truncated');
  assert.equal(await prepare(), first);
  assert.equal(count, 2);
  assert.deepEqual(fs.readFileSync(first), fixtureBody);
});

test('Electron 响应中途断开再限流时遵从退避，第三次下载成功才发布完整归档', async (t) => {
  const { spec, cacheRoot } = fixture(t);
  const delays = [];
  let count = 0;
  const request = async () => {
    if (++count === 1)
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from('partial'));
            controller.error(new TypeError('terminated'));
          },
        }),
      );
    if (count === 2) return new Response('busy', { status: 429, headers: { 'retry-after': '5' } });
    return new Response(fixtureBody);
  };
  const file = await cacheArchive(spec, {
    cacheRoot,
    request,
    wait: async (delay) => delays.push(delay),
  });
  assert.equal(count, 3);
  assert.ok(delays[0] >= 1000);
  assert.equal(delays[1], 5000);
  assert.deepEqual(fs.readFileSync(file), fixtureBody);
});

test('Electron 暂态网络故障最多尝试三次，永久请求错误和校验失败只尝试一次且不发布', async (t) => {
  const { spec, cacheRoot } = fixture(t);
  for (const [status, expected] of [
    [503, 3],
    [403, 1],
    [200, 1],
  ]) {
    let attempts = 0;
    await assert.rejects(
      cacheArchive(spec, {
        cacheRoot,
        request: async () => {
          attempts++;
          return new Response('bad', { status });
        },
        wait: async () => {},
      }),
    );
    assert.equal(attempts, expected);
    assert.equal(
      fs.readdirSync(cacheRoot, { recursive: true }).some((file) => file.endsWith(spec.filename)),
      false,
    );
  }
});

test('客机只从校验通过的归档离线安装 Electron，传输损坏即使有缓存也拒绝执行', async (t) => {
  const { root, spec, cacheRoot } = fixture(t);
  const source = path.join(root, 'archive.zip');
  const output = path.join(root, 'installed');
  // The managed test directory can inherit the workspace's ES module scope.
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'commonjs' }));
  fs.writeFileSync(source, fixtureBody);
  fs.writeFileSync(
    path.join(root, 'install.js'),
    `
    if (process.permission.has('net')) throw Error('network');
    require('node:fs').writeFileSync(${JSON.stringify(output)},process.env.electron_config_cache);
  `,
  );
  await installArchive(spec, source, cacheRoot);
  assert.equal(fs.readFileSync(output, 'utf8'), cacheRoot);
  fs.unlinkSync(output);
  fs.writeFileSync(source, 'tampered');
  await assert.rejects(installArchive(spec, source, cacheRoot), /归档校验失败/u);
  assert.equal(fs.existsSync(output), false);
});

function installedFixture(t) {
  const { root, spec } = fixture(t);
  const directory = path.join(root, 'apps/desktop/node_modules/electron');
  const executable = 'Electron.app/Contents/MacOS/Electron';
  const file = path.join(directory, 'dist', executable);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'pnpm-lock.yaml'),
    JSON.stringify({
      importers: {
        'apps/desktop': { devDependencies: { electron: { version: spec.version + '(peer@1)' } } },
      },
    }),
  );
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version: spec.version }));
  fs.writeFileSync(
    path.join(directory, 'checksums.json'),
    JSON.stringify({ [spec.filename]: spec.checksum }),
  );
  const marker = path.join(root, 'download');
  fs.writeFileSync(
    path.join(directory, 'index.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started');`,
  );
  fs.writeFileSync(path.join(directory, 'dist/version'), spec.version);
  fs.writeFileSync(path.join(directory, 'path.txt'), executable);
  const bytes = Buffer.alloc(40);
  bytes.writeUInt32LE(0xfeedfacf);
  bytes.writeUInt32LE(0x0100000c, 4);
  fs.writeFileSync(file, bytes, { mode: 0o755 });
  return { root, directory, file, marker, bytes };
}

test('Electron 只读证明比对锁定版本、归档和可执行文件摘要，缺失时不触发下载入口', (t) => {
  const { root, directory, file, marker, bytes } = installedFixture(t);
  const spec = lockedElectron(root);
  const proof = installedEvidence(spec);
  assert.equal(proof, [spec.version, spec.checksum, sha256(bytes)].join(':'));
  fs.appendFileSync(file, 'changed');
  assert.notEqual(installedEvidence(spec), proof);
  fs.unlinkSync(file);
  assert.throws(() => installedEvidence(lockedElectron(root)), /ENOENT/u);
  fs.unlinkSync(path.join(directory, 'path.txt'));
  assert.throws(() => installedEvidence(lockedElectron(root)), /ENOENT/u);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(file), false);
});

test('Electron 只读证明拒绝错误架构、路径逃逸、安装版本与锁文件漂移', (t) => {
  const { root, directory, file, bytes } = installedFixture(t);
  const spec = lockedElectron(root);
  bytes.writeUInt32LE(0x01000007, 4);
  fs.writeFileSync(file, bytes);
  assert.throws(() => installedEvidence(spec), /arm64/u);
  fs.writeFileSync(path.join(directory, 'path.txt'), '../other');
  assert.throws(() => installedEvidence(spec), /路径或版本/u);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version: '0.0.0' }));
  assert.throws(() => lockedElectron(root), /锁文件/u);
});
