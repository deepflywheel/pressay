import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  sourceCacheRoot,
  prepareSourceArchives,
  prepareGitSource,
} from '../../scripts/development/cache/native-source-cache.mjs';

function fixture(t) {
  const parent = path.join(os.homedir(), '.cache/deepflywheel/source-cache-tests');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=DF Test', '-c', 'user.email=cache-test@df.test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

test('归档跨私有目录与并发调用复用，工作文件独立且清理不影响共享缓存', async (t) => {
  const root = fixture(t),
    shared = path.join(root, 'shared'),
    body = Buffer.from('source archive');
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const sources = {
    library: {
      url: `http://127.0.0.1:${server.address().port}/source.tar.gz`,
      sha256: createHash('sha256').update(body).digest('hex'),
    },
  };
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const directories = ['first', 'second', 'third'].map((name) => path.join(root, 'private', name));
  const results = await Promise.all(
    directories.map((dir) => prepareSourceArchives(sources, dir, { root: shared })),
  );
  assert.equal(requests, 1);
  fs.writeFileSync(results[0].library, 'private change');
  assert.deepEqual(fs.readFileSync(results[1].library), body);
  fs.rmSync(path.join(root, 'private'), { recursive: true });
  await prepareSourceArchives(sources, directories[0], { root: shared });
  assert.equal(requests, 1);
});
test('校验旧归档后导入；错误哈希不发布完整缓存', async (t) => {
  const root = fixture(t),
    old = path.join(root, 'old'),
    body = Buffer.from('legacy');
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'source.tar.gz'), body);
  const sources = {
    library: {
      url: 'http://127.0.0.1:1/source.tar.gz',
      sha256: createHash('sha256').update(body).digest('hex'),
    },
  };
  const result = await prepareSourceArchives(sources, path.join(root, 'private', 'first'), {
    root: path.join(root, 'shared'),
    legacyDirectories: [old],
  });
  assert.deepEqual(fs.readFileSync(result.library), body);
  const server = createServer((_req, res) => res.end('wrong'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  sources.library.url = `http://127.0.0.1:${server.address().port}/bad.tar.gz`;
  await assert.rejects(
    prepareSourceArchives(sources, path.join(root, 'private', 'second'), {
      root: path.join(root, 'shared'),
    }),
    /SHA-256/u,
  );
});
test('Git 与 submodule 通过真实对象缓存离线重建，两份工作副本修改互不影响', async (t) => {
  const root = fixture(t),
    origin = path.join(root, 'origin'),
    sub = path.join(root, 'child');
  for (const dir of [origin, sub]) {
    fs.mkdirSync(dir);
    git(dir, 'init');
    fs.writeFileSync(path.join(dir, 'source.txt'), 'upstream');
    git(dir, 'add', '.');
    git(dir, 'commit', '-m', 'fixture');
  }
  git(origin, '-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'deps/child');
  git(origin, 'commit', '-am', 'submodule');
  const source = { url: origin, commit: git(origin, 'rev-parse', 'HEAD') },
    shared = path.join(root, 'shared'),
    first = path.join(root, 'private', 'first'),
    second = path.join(root, 'private', 'second');
  fs.renameSync(sub, sub + '.offline');
  await prepareGitSource(source, first, { root: shared, legacyDirectory: origin });
  fs.renameSync(origin, origin + '.offline');
  await prepareGitSource(source, second, { root: shared });
  assert.equal(fs.readFileSync(path.join(second, 'deps/child/source.txt'), 'utf8'), 'upstream');
  fs.writeFileSync(path.join(first, 'source.txt'), 'patch');
  fs.writeFileSync(path.join(first, 'deps/child/source.txt'), 'child patch');
  assert.equal(fs.readFileSync(path.join(second, 'source.txt'), 'utf8'), 'upstream');
  assert.equal(fs.readFileSync(path.join(second, 'deps/child/source.txt'), 'utf8'), 'upstream');
  assert.equal(fs.existsSync(path.join(second, '.git/objects/info/alternates')), false);
  fs.rmSync(first, { recursive: true });
  await prepareGitSource(source, first, { root: shared });
  assert.equal(fs.readFileSync(path.join(first, 'source.txt'), 'utf8'), 'upstream');
});
test('拒绝仓库内共享根及移动版本引用', async (t) => {
  assert.throws(
    () =>
      sourceCacheRoot({
        DF_SOURCE_DOWNLOAD_CACHE_ROOT: path.resolve(import.meta.dirname, '../../scripts/cache'),
      }),
    /仓库外/u,
  );
  const root = fixture(t);
  await assert.rejects(
    prepareGitSource(
      { url: 'https://example.test/repo', commit: 'main' },
      path.join(root, 'private', 'first'),
      { root: path.join(root, 'shared') },
    ),
    /完整 commit/u,
  );
});

test('独立进程共享下载锁，按来源和哈希隔离同名资源', async (t) => {
  const root = fixture(t),
    body = Buffer.from('parallel archive');
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const manifest = path.join(root, 'sources.json'),
    url = `http://127.0.0.1:${server.address().port}/archive.tar.gz`;
  fs.writeFileSync(
    manifest,
    JSON.stringify({ source: { url, sha256: createHash('sha256').update(body).digest('hex') } }),
  );
  const execute = promisify(execFile),
    shared = path.join(root, 'shared'),
    module = new URL('../../scripts/development/cache/native-source-cache.mjs', import.meta.url);
  const { fileURLToPath } = await import('node:url');
  await Promise.all(
    ['first', 'second', 'third'].map((name) =>
      execute(
        process.execPath,
        [fileURLToPath(module), 'archives', manifest, path.join(root, 'private', name)],
        { env: { ...process.env, DF_SOURCE_DOWNLOAD_CACHE_ROOT: shared } },
      ),
    ),
  );
  assert.equal(requests, 1);
  await prepareSourceArchives(
    {
      source: {
        url: url + '?mirror=other',
        sha256: createHash('sha256').update(body).digest('hex'),
      },
    },
    path.join(root, 'private', 'fourth'),
    { root: shared },
  );
  assert.equal(requests, 2);
});

test('中断归档按 Range 续传，死进程锁可回收，损坏命中重新获取', async (t) => {
  const root = fixture(t),
    shared = path.join(root, 'shared'),
    body = Buffer.from('resumable source archive');
  let requests = 0;
  const ranges = [];
  const server = createServer((req, res) => {
    requests++;
    ranges.push(req.headers.range);
    const start = req.headers.range ? Number(req.headers.range.match(/bytes=(\d+)-/u)[1]) : 0;
    if (start) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${body.length - 1}/${body.length}`);
    }
    res.end(body.subarray(start));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const source = {
    url: `http://127.0.0.1:${server.address().port}/source.tar.gz`,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  const key = createHash('sha256').update(`${source.url}\n${source.sha256}`).digest('hex'),
    archive = path.join(shared, 'archives', key, 'source.tar.gz');
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive + '.partial', body.subarray(0, 5));
  const lock = path.join(shared, 'locks', `archive-${key}.lock`);
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, '2147483647-dead'), '');
  const result = await prepareSourceArchives({ source }, path.join(root, 'private', 'first'), {
    root: shared,
  });
  assert.deepEqual(fs.readFileSync(result.source), body);
  assert.equal(ranges[0], 'bytes=5-');
  fs.writeFileSync(archive, 'corrupted');
  await prepareSourceArchives({ source }, path.join(root, 'private', 'second'), { root: shared });
  assert.equal(requests, 2);
  assert.deepEqual(fs.readFileSync(archive), body);
});

test('完整下载后退出的残片经校验可离线发布，不发起无效续传', async (t) => {
  const root = fixture(t),
    shared = path.join(root, 'shared'),
    body = Buffer.from('completed download');
  const source = {
    url: 'http://127.0.0.1:1/complete.tar.gz',
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  const key = createHash('sha256').update(`${source.url}\n${source.sha256}`).digest('hex'),
    archive = path.join(shared, 'archives', key, 'complete.tar.gz');
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive + '.partial', body);
  const result = await prepareSourceArchives({ source }, path.join(root, 'private', 'first'), {
    root: shared,
    curl: '/usr/bin/false',
  });
  assert.deepEqual(fs.readFileSync(result.source), body);
  assert.equal(fs.existsSync(archive + '.partial'), false);
});
