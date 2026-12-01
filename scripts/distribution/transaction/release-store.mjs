// S3 storage for installation packages and update sources: replaces the desktop-releases directory and SSH read/write on the original host.
//
// Use the standard AWS credential chain. Bucket names come from the supplied deployment target.
// CloudFront distribution and KeyValueStore can only be provided by the `releaseStore` of the registration.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const NOT_FOUND = /\((?:404|NoSuchKey)\)|Not Found|does not exist/;
const PRECONDITION = /\((?:412|PreconditionFailed|409|ConditionalRequestConflict)\)/;

export const hexToBase64 = (hex) => Buffer.from(hex, 'hex').toString('base64');
export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function awsCli(args, { timeout = 3_600_000 } = {}) {
  const result = spawnSync('aws', args, {
    encoding: 'buffer',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, AWS_PAGER: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.error ? -1 : result.status,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: String(result.stderr ?? result.error?.message ?? ''),
  };
}

/** Consistent with the default values registered in placements; fields explicitly specified in registration take precedence. */
export const RELEASE_STORE_DEFAULTS = {
  region: 'us-west-2',
  publicOrigin: 'https://pressay.ai',
};

/** The distribution takes the output from the edge stack, and the KVS takes the output from the edge-store stack (the registration only records the stack name). It is parsed once and reused. */
const edgeOutputs = new Map();
export function edgeStackOutputs({ region, stack }, exec = awsCli) {
  const key = `${region}/${stack}`;
  if (!edgeOutputs.has(key)) {
    const result = exec([
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      stack,
      '--region',
      region,
      '--output',
      'json',
    ]);
    if (result.status !== 0) throw new Error(`无法读取 edge 栈输出：${key}`);
    const outputs = JSON.parse(String(result.stdout)).Stacks?.[0]?.Outputs ?? [];
    edgeOutputs.set(key, Object.fromEntries(outputs.map((o) => [o.OutputKey, o.OutputValue])));
  }
  return edgeOutputs.get(key);
}

/**
 * Fails before any side effects occur if any item is missing. Explicitly releaseStore the field first; otherwise, distribute from KVS, taking the output from the edge and edge-store stacks.
 * The drill transaction is directed through DF_PRESSAY_PUBLIC_ORIGIN to verify the public network, without using the official domain name.
 */
export function releaseStoreConfig(registration, { exec = awsCli, env = process.env } = {}) {
  const store = {
    ...RELEASE_STORE_DEFAULTS,
    ...registration?.target?.releaseStore,
    ...registration?.releaseStore,
  };
  if (env.DF_PRESSAY_PUBLIC_ORIGIN) store.publicOrigin = env.DF_PRESSAY_PUBLIC_ORIGIN;
  for (const field of ['bucket', 'siteBucket', 'lockBucket', 'region', 'publicOrigin']) {
    if (!store[field]) throw new Error(`Pressay registration 缺少 releaseStore.${field}`);
  }
  // Distribution and KVS are parsed only when a storage surface is created or KVS is written to: calls with only public network addresses are not processed; failures due to missing values still occur before the first write operation.
  for (const [field, stack, output] of [
    ['distributionId', 'edge', 'SiteDistributionId'],
    ['kvsArn', 'edgeStore', 'KvsArn'],
  ]) {
    if (store[field]) continue;
    let value;
    Object.defineProperty(store, field, {
      enumerable: true,
      get() {
        value ??= registration?.target?.[stack]
          ? edgeStackOutputs(registration.target[stack], exec)[output]
          : undefined;
        if (!value) throw new Error(`Pressay registration 缺少 releaseStore.${field}`);
        return value;
      },
    });
  }
  return store;
}

/** The website and Admin use the site bucket, while the lock and release items use the deployment bucket and release item bucket, respectively. All three share the distribution area. */
export const siteStoreFor = (config, exec = awsCli) =>
  createReleaseStore({ ...config, bucket: config.siteBucket }, exec);

export function createReleaseStore({ bucket, lockBucket, region, distributionId }, exec = awsCli) {
  const call = (args, { allowMissing = false } = {}) => {
    const result = exec([...args, '--region', region]);
    if (result.status === 0) return result.stdout;
    if (allowMissing && NOT_FOUND.test(result.stderr)) return null;
    if (PRECONDITION.test(result.stderr))
      throw new Error(`S3 条件写入被拒绝：${args[1]} ${args.at(args.indexOf('--key') + 1)}`);
    throw new Error(`aws ${args.slice(0, 2).join(' ')} 失败（${result.status}）`);
  };
  const json = (buffer) => (buffer === null ? null : JSON.parse(String(buffer)));
  const headerArgs = (headers) => [
    '--content-type',
    headers.contentType,
    '--cache-control',
    headers.cacheControl,
    ...(headers.contentDisposition ? ['--content-disposition', headers.contentDisposition] : []),
  ];
  const store = {
    bucket,
    head(key) {
      const meta = json(
        call(
          [
            's3api',
            'head-object',
            '--bucket',
            bucket,
            '--key',
            key,
            '--checksum-mode',
            'ENABLED',
            '--output',
            'json',
          ],
          { allowMissing: true },
        ),
      );
      return (
        meta && {
          etag: meta.ETag,
          sha256: meta.Metadata?.sha256 ?? null,
          checksumSha256: meta.ChecksumSHA256 ?? null,
          contentType: meta.ContentType,
          cacheControl: meta.CacheControl,
          contentDisposition: meta.ContentDisposition,
          size: meta.ContentLength,
        }
      );
    },
    /** Raw bytes; no trimming, otherwise the feed summary will not match the preparation one. */
    read(key) {
      return call(['s3', 'cp', `s3://${bucket}/${key}`, '-', '--only-show-errors'], {
        allowMissing: true,
      });
    },
    /**
     * Keys, ETags, and sizes of all objects under the prefix: Use list-objects-v2 (CLI auto-pagination) instead of individually head-object.
     * Return Map(key → {etag, size}), remove quotes from etag.
     */
    list(prefix) {
      const body = call([
        's3api',
        'list-objects-v2',
        '--bucket',
        bucket,
        '--prefix',
        prefix,
        '--output',
        'json',
      ]);
      const text = String(body ?? '').trim();
      const contents = text ? (JSON.parse(text).Contents ?? []) : [];
      return new Map(
        contents.map((item) => [
          item.Key,
          { etag: String(item.ETag ?? '').replaceAll('"', ''), size: Number(item.Size) },
        ]),
      );
    },
    any(prefix) {
      return (
        json(
          call([
            's3api',
            'list-objects-v2',
            '--bucket',
            bucket,
            '--prefix',
            prefix,
            '--max-keys',
            '1',
            '--output',
            'json',
          ]),
        ).KeyCount > 0
      );
    },
    /** Single upload and use S3 with SHA-256 verification for the body; onlyIfAbsent corresponds to the original "non-overwrite path". */
    put(key, { file, body, sha256, headers, onlyIfAbsent = false }) {
      let dir = null;
      try {
        if (body !== undefined) {
          dir = mkdtempSync(path.join(tmpdir(), 'pressay-store-'));
          file = path.join(dir, 'body');
          writeFileSync(file, body);
          sha256 ??= sha256Hex(Buffer.from(body));
        }
        call([
          's3api',
          'put-object',
          '--bucket',
          bucket,
          '--key',
          key,
          '--body',
          file,
          ...headerArgs(headers),
          '--metadata',
          `sha256=${sha256}`,
          '--checksum-algorithm',
          'SHA256',
          '--checksum-sha256',
          hexToBase64(sha256),
          ...(onlyIfAbsent ? ['--if-none-match', '*'] : []),
          '--output',
          'json',
        ]);
      } finally {
        if (dir) rmSync(dir, { recursive: true, force: true });
      }
    },
    /** Server copies and re-writes metadata by pressing the target key; S3 recalculates the SHA-256 for the replica. */
    copy(source, key, { sha256, headers }) {
      call([
        's3api',
        'copy-object',
        '--bucket',
        bucket,
        '--key',
        key,
        '--copy-source',
        `${bucket}/${source}`,
        '--metadata-directive',
        'REPLACE',
        ...headerArgs(headers),
        '--metadata',
        `sha256=${sha256}`,
        '--checksum-algorithm',
        'SHA256',
        '--output',
        'json',
      ]);
    },
    remove(key) {
      call(['s3api', 'delete-object', '--bucket', bucket, '--key', key, '--output', 'json']);
    },
    /** Mutual exclusion locks in the deployment bucket: not exposed through CloudFront; locks left after process interruption need to be manually confirmed before deletion. */
    lock(key, body) {
      if (!lockBucket) throw new Error('存放面未配置部署桶');
      createReleaseStore({ bucket: lockBucket, region, distributionId }, exec).put(key, {
        body,
        headers: { contentType: 'text/plain', cacheControl: 'no-store' },
        onlyIfAbsent: true,
      });
    },
    unlock(key) {
      createReleaseStore({ bucket: lockBucket, region, distributionId }, exec).remove(key);
    },
    /** The storage surface and public summary must be consistent: the summary recorded in the metadata must match the self-calculated summary of S3. */
    verify(key, sha256) {
      const meta = store.head(key);
      if (!meta || meta.sha256 !== sha256 || meta.checksumSha256 !== hexToBase64(sha256))
        throw new Error(`S3 对象摘要不匹配：${key}`);
      return meta;
    },
    /** Objects that undergo in-place modification (feed, stable download) will become invalid immediately after switching. Edge caches will be cleared and rechecked after completion. */
    invalidate(paths) {
      const created = json(
        call([
          'cloudfront',
          'create-invalidation',
          '--distribution-id',
          distributionId,
          '--paths',
          ...paths,
          '--output',
          'json',
        ]),
      );
      call([
        'cloudfront',
        'wait',
        'invalidation-completed',
        '--distribution-id',
        distributionId,
        '--id',
        created.Invalidation.Id,
      ]);
    },
  };
  return store;
}
