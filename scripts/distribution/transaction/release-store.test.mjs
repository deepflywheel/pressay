import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  RELEASE_STORE_DEFAULTS,
  createReleaseStore,
  hexToBase64,
  releaseStoreConfig,
  sha256Hex,
  siteStoreFor,
} from './release-store.mjs';

const config = {
  bucket: 'b',
  lockBucket: 'locks',
  region: 'us-west-2',
  distributionId: 'E1',
  publicOrigin: 'https://pressay.ai',
};
const releaseBuckets = {
  bucket: 'fixture-releases',
  siteBucket: 'fixture-site',
  lockBucket: 'fixture-locks',
};
const kvsArn =
  'arn:aws:cloudfront::123456789012:key-value-store/0a1b2c3d-1111-2222-3333-444455556666';

/** Record each AWS call; return preset results by command name without interacting with AWS. */
function fakeCli(results = {}) {
  const calls = [];
  const exec = (args) => {
    calls.push(args);
    const result = results[`${args[0]} ${args[1]}`];
    return typeof result === 'function'
      ? result(args)
      : (result ?? { status: 0, stdout: Buffer.from('{}'), stderr: '' });
  };
  return { calls, store: createReleaseStore(config, exec) };
}
const flag = (args, name) => args[args.indexOf(name) + 1];

test('桶名来自部署目标；分发与 KVS 缺失时在副作用前失败', () => {
  const resolved = releaseStoreConfig({
    target: { releaseStore: releaseBuckets },
    releaseStore: { distributionId: 'E1', kvsArn },
  });
  assert.deepEqual(resolved, {
    ...RELEASE_STORE_DEFAULTS,
    ...releaseBuckets,
    distributionId: 'E1',
    kvsArn,
  });
  assert.equal(resolved.bucket, 'fixture-releases');
  assert.equal(resolved.siteBucket, 'fixture-site');
  assert.equal(resolved.lockBucket, 'fixture-locks');
  assert.equal(
    releaseStoreConfig({
      releaseStore: {
        ...releaseBuckets,
        distributionId: 'E1',
        kvsArn,
        publicOrigin: 'https://d1.cloudfront.net',
      },
    }).publicOrigin,
    'https://d1.cloudfront.net',
  );
  // Distribution and KVS are parsed upon the first read (creation of storage, writing to KVS), and null values fail before any write operation.
  assert.throws(
    () => releaseStoreConfig({ releaseStore: { ...releaseBuckets, kvsArn } }).distributionId,
    /distributionId/,
  );
  assert.throws(() => releaseStoreConfig(undefined), /releaseStore.bucket/u);
  assert.equal(
    releaseStoreConfig({ releaseStore: { ...releaseBuckets, distributionId: 'E1', kvsArn } })
      .publicOrigin,
    'https://pressay.ai',
  );
  // The stack output is retrieved when the edge stack is registered, not hard-coded; the experiment directs the public network verification to the distribution domain name.
  const outputs = {
    'fixture-pressay-edge-test': [{ OutputKey: 'SiteDistributionId', OutputValue: 'E9' }],
    'fixture-pressay-edge-store-test': [{ OutputKey: 'KvsArn', OutputValue: kvsArn }],
  };
  const reads = [];
  const exec = (args) => {
    reads.push(args);
    return {
      status: 0,
      stdout: Buffer.from(JSON.stringify({ Stacks: [{ Outputs: outputs[args[3]] }] })),
      stderr: '',
    };
  };
  const target = {
    releaseStore: releaseBuckets,
    edge: { region: 'us-east-1', stack: 'fixture-pressay-edge-test' },
    edgeStore: { region: 'us-east-1', stack: 'fixture-pressay-edge-store-test' },
  };
  const fromStack = releaseStoreConfig(
    { target },
    { exec, env: { DF_PRESSAY_PUBLIC_ORIGIN: 'https://d9.cloudfront.net' } },
  );
  assert.equal(reads.length, 0);
  assert.equal(fromStack.publicOrigin, 'https://d9.cloudfront.net');
  assert.equal(fromStack.distributionId, 'E9');
  assert.equal(fromStack.kvsArn, kvsArn);
  assert.deepEqual(
    reads.map((args) => args[3]),
    ['fixture-pressay-edge-test', 'fixture-pressay-edge-store-test'],
  );
  const { calls, store } = fakeCli();
  store.lock('locks/releases/macos.activation', 'h\n');
  assert.equal(flag(calls[0], '--bucket'), 'locks');
  assert.equal(flag(calls[0], '--if-none-match'), '*');
  assert.equal(flag(siteCalls(), '--bucket'), 'fixture-site');
});

function siteCalls() {
  const calls = [];
  siteStoreFor(
    releaseStoreConfig({
      target: { releaseStore: releaseBuckets },
      releaseStore: { distributionId: 'E1', kvsArn },
    }),
    (args) => {
      calls.push(args);
      return { status: 0, stdout: Buffer.from('{}'), stderr: '' };
    },
  ).remove('sites/web/r/x');
  return calls[0];
}

test('不可覆盖写入带 If-None-Match 与 SHA-256 校验，元数据逐项传入并固定区域', () => {
  const { calls, store } = fakeCli();
  const digest = sha256Hex(Buffer.from('x'));
  store.put('releases/a/1/x.dmg', {
    body: 'x',
    headers: {
      contentType: 'application/x-apple-diskimage',
      cacheControl: 'immutable',
      contentDisposition: 'attachment',
    },
    onlyIfAbsent: true,
  });
  const args = calls[0];
  assert.deepEqual(args.slice(0, 2), ['s3api', 'put-object']);
  assert.equal(flag(args, '--if-none-match'), '*');
  assert.equal(flag(args, '--checksum-sha256'), hexToBase64(digest));
  assert.equal(flag(args, '--metadata'), `sha256=${digest}`);
  assert.equal(flag(args, '--content-disposition'), 'attachment');
  assert.equal(flag(args, '--region'), 'us-west-2');
  store.put('releases/a/latest.yml', {
    body: 'y',
    headers: { contentType: 'text/yaml', cacheControl: 'public, max-age=60' },
  });
  assert.equal(calls[1].includes('--if-none-match'), false);
  assert.equal(calls[1].includes('--content-disposition'), false);
});

test('读取保留原始字节；不存在读作 null；条件写入冲突报明确错误', () => {
  const { store } = fakeCli({
    's3 cp': (args) =>
      args[2].endsWith('missing')
        ? {
            status: 1,
            stdout: Buffer.alloc(0),
            stderr: 'An error occurred (404) when calling the HeadObject operation',
          }
        : { status: 0, stdout: Buffer.from('version: 1\n'), stderr: '' },
    's3api put-object': () => ({
      status: 254,
      stdout: Buffer.alloc(0),
      stderr: 'An error occurred (PreconditionFailed) when calling the PutObject operation',
    }),
    's3api head-object': () => ({
      status: 254,
      stdout: Buffer.alloc(0),
      stderr: 'An error occurred (404) when calling the HeadObject operation: Not Found',
    }),
  });
  assert.equal(String(store.read('releases/a/latest.yml')), 'version: 1\n');
  assert.equal(store.read('releases/a/missing'), null);
  assert.equal(store.head('releases/a/x'), null);
  assert.throws(
    () =>
      store.put('k', {
        body: 'x',
        headers: { contentType: 't', cacheControl: 'c' },
        onlyIfAbsent: true,
      }),
    /条件写入被拒绝/,
  );
});

test('摘要校验同时要求元数据与 S3 自算摘要；其他失败不吞掉', () => {
  const digest = sha256Hex(Buffer.from('x'));
  const meta = {
    ETag: '"e"',
    Metadata: { sha256: digest },
    ChecksumSHA256: hexToBase64(digest),
    ContentType: 'text/yaml',
  };
  const { store } = fakeCli({
    's3api head-object': () => ({
      status: 0,
      stdout: Buffer.from(JSON.stringify(meta)),
      stderr: '',
    }),
  });
  assert.equal(store.verify('k', digest).contentType, 'text/yaml');
  assert.throws(() => store.verify('k', sha256Hex(Buffer.from('y'))), /摘要不匹配/);
  const forged = fakeCli({
    's3api head-object': () => ({
      status: 0,
      stdout: Buffer.from(JSON.stringify({ ...meta, ChecksumSHA256: 'AAAA' })),
      stderr: '',
    }),
  });
  assert.throws(() => forged.store.verify('k', digest), /摘要不匹配/);
  const denied = fakeCli({
    's3api head-object': () => ({
      status: 254,
      stdout: Buffer.alloc(0),
      stderr: 'An error occurred (403) when calling the HeadObject operation: Forbidden',
    }),
  });
  assert.throws(() => denied.store.head('k'), /head-object 失败/);
});

test('复制按目标键重写元数据；失效后等待完成', () => {
  const { calls, store } = fakeCli({
    'cloudfront create-invalidation': () => ({
      status: 0,
      stdout: Buffer.from('{"Invalidation":{"Id":"I1"}}'),
      stderr: '',
    }),
  });
  store.copy('releases/a/1/x.dmg', 'downloads/Pressay-latest.dmg', {
    sha256: 'ab',
    headers: { contentType: 'application/octet-stream', cacheControl: 'public, max-age=300' },
  });
  assert.equal(flag(calls[0], '--copy-source'), 'b/releases/a/1/x.dmg');
  assert.equal(flag(calls[0], '--metadata-directive'), 'REPLACE');
  store.invalidate(['/downloads/Pressay-latest.dmg', '/releases/a/latest.yml']);
  assert.deepEqual(
    calls[1].slice(calls[1].indexOf('--paths') + 1, calls[1].indexOf('--paths') + 3),
    ['/downloads/Pressay-latest.dmg', '/releases/a/latest.yml'],
  );
  assert.deepEqual(calls[2].slice(0, 3), ['cloudfront', 'wait', 'invalidation-completed']);
  assert.equal(flag(calls[2], '--id'), 'I1');
});

test('前缀列出一次取全部对象的 ETag 与大小，去掉 ETag 引号；空前缀读作空集合', () => {
  const contents = {
    Contents: [
      { Key: 'sites/web/r/index.html', ETag: '"0cc175b9c0f1b6a831c399e269772661"', Size: 1 },
      { Key: 'sites/web/r/a.js', ETag: '"abc-2"', Size: 9 },
    ],
  };
  const { calls, store } = fakeCli({
    's3api list-objects-v2': () => ({
      status: 0,
      stdout: Buffer.from(JSON.stringify(contents)),
      stderr: '',
    }),
  });
  const listed = store.list('sites/web/r/');
  assert.deepEqual(
    [...listed],
    [
      ['sites/web/r/index.html', { etag: '0cc175b9c0f1b6a831c399e269772661', size: 1 }],
      ['sites/web/r/a.js', { etag: 'abc-2', size: 9 }],
    ],
  );
  assert.equal(calls.length, 1);
  assert.equal(flag(calls[0], '--prefix'), 'sites/web/r/');
  assert.equal(calls[0].includes('--max-keys'), false, '不限条数，CLI 自动翻页');
  assert.equal(
    fakeCli({
      's3api list-objects-v2': () => ({ status: 0, stdout: Buffer.from(''), stderr: '' }),
    }).store.list('x/').size,
    0,
  );
  assert.equal(fakeCli().store.list('x/').size, 0);
});
