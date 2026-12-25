import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { sourcePattern } from '../../../tests/support/source-matching.ts';
import {
  assertPortsFree,
  devSmokeEnvironment,
  devSmokePorts,
  ensureSocketSafeTemporaryDirectory,
  resolveSocketDirectory,
  socketFits,
  waitReady,
} from './dev-smoke.mjs';
import { productRoot, readJSON } from './state.mjs';

const listen = () =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => resolve(server));
  });

test('dev 冒烟对 dev 栈的规范端口跑，官网、Admin 与服务端各自直连', () => {
  assert.deepEqual(devSmokePorts, { server: 10040, web: 10041, admin: 10042 });
  assert.deepEqual(devSmokeEnvironment(), {
    PROBE_TARGET: 'dev',
    PROBE_CLIENT_VERSION: readJSON(path.join(productRoot, 'apps/desktop/package.json')).version,
    PROBE_BASE_URL: 'http://127.0.0.1:10041',
    PROBE_ADMIN_URL: 'http://127.0.0.1:10042',
    PROBE_SOCKET_URL: 'http://127.0.0.1:10040',
  });
});

test('端口被占时拒绝起跑：正在运行的开发环境不是候选，不能拿来充当', async () => {
  const busy = await listen();
  const idle = await listen();
  const idlePort = idle.address().port;
  await new Promise((resolve) => idle.close(resolve));
  try {
    await assert.rejects(
      assertPortsFree({ server: busy.address().port, web: idlePort }),
      new RegExp(`server:${busy.address().port}`),
    );
    await assert.doesNotReject(assertPortsFree({ web: idlePort }));
  } finally {
    await new Promise((resolve) => busy.close(resolve));
  }
});

test('prepare 先跑 dev 冒烟，再做付费回归、构建与上传；之后的阶段要求同 HEAD 的 dev 冒烟', () => {
  const source = readFileSync(
    path.join(productRoot, 'scripts/distribution/transaction/run.mjs'),
    'utf8',
  );
  const prepare = source.slice(source.indexOf('async function prepareArtifacts'));
  const order = [
    'runDevSmoke(',
    'verifyFullRegression(',
    '.preflight()',
    'prepareClient(',
    "prepare('pressay', {skipVerify",
    'prepareWebsite(',
    'if (stageOnly) return;',
    'm.releaseAcceptance = releaseAcceptance(m)',
    "transition(file, m, 'artifacts_ready',",
  ];
  const positions = order.map((marker) => prepare.search(sourcePattern(marker)));
  assert.ok(
    positions.every((position) => position > 0),
    `prepare 缺少步骤：${order.filter((_, i) => positions[i] <= 0).join('、')}`,
  );
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
  );
  assert.ok(
    sourcePattern(
      "m.devSmoke?.head !== m.head) { throw new Error('缺少同 HEAD 的上传前 dev 冒烟')",
    ).test(source),
    '后续阶段必须要求同 HEAD 的 dev 冒烟',
  );
  assert.match(
    source,
    sourcePattern(
      "if (action === 'prepare') await prepareArtifacts(file, m, { stageOnly: values['stage-only'], waiveFullRegression: values['waive-full-regression'] ?? null });",
    ),
  );
});

test('生产冒烟的无前缀路径只接受 404 或 noindex 同页网关：回滚复验检查的旧官网与候选官网都成立', () => {
  const smoke = readFileSync(path.join(productRoot, 'apps/server/scripts/prod-smoke.mts'), 'utf8');
  assert.match(smoke, /legacyPricing\.status === 404 \|\| unprefixedGateway/);
  assert.match(smoke, /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(smoke, /expect\(legacyPricing\.status === 404,/);
});

test('临时目录超过 unix socket 路径上限时换成短路径，未超限时保持原样', () => {
  const deep = `/Users/someone/checkout-worktrees/a-deliberately-long-branch-name-for-socket-path-test/artifacts/commands/verify/tmp`;
  assert.equal(socketFits(deep), false);
  const windows = { TMPDIR: deep };
  const unexpected = () => assert.fail('Windows 不应创建 Unix 目录');
  assert.equal(resolveSocketDirectory(windows, unexpected, 'win32'), deep);
  assert.deepEqual(windows, { TMPDIR: deep });
  if (process.platform === 'win32') {
    assert.equal(ensureSocketSafeTemporaryDirectory(windows, unexpected), deep);
  }
  const env = { TMPDIR: deep, TMP: deep, TEMP: deep };
  assert.equal(
    resolveSocketDirectory(env, () => '/private/tmp/pressay-release-abc123', 'darwin'),
    '/private/tmp/pressay-release-abc123',
  );
  for (const key of ['TMPDIR', 'TMP', 'TEMP', 'PRESSAY_SOCKET_SAFE_TMPDIR'])
    assert.equal(env[key], '/private/tmp/pressay-release-abc123');
  const short = { TMPDIR: '/private/tmp/short' };
  assert.equal(
    resolveSocketDirectory(
      short,
      () => {
        throw new Error('不应新建');
      },
      'darwin',
    ),
    '/private/tmp/short',
  );
  assert.throws(
    () => resolveSocketDirectory({ TMPDIR: deep }, () => deep, 'darwin'),
    /仍超过 unix socket 路径上限/u,
  );
});

test('开发冒烟只给服务端发送候选版请求头，匿名请求须返回 401，400 不算就绪', async () => {
  const version = devSmokeEnvironment().PROBE_CLIENT_VERSION;
  const fetch = vi.fn(async (url) => ({ status: url.endsWith('/me') ? 401 : 200 }));
  vi.stubGlobal('fetch', fetch);
  try {
    await waitReady([], devSmokePorts, 0, version);
    const kind = process.platform === 'win32' ? 'windows' : 'macos';
    assert.deepEqual(
      fetch.mock.calls.map(([, options]) => options.headers),
      [{ 'X-DF-Client': `pressay-${kind}/${version}` }, undefined, undefined],
    );
    fetch.mockResolvedValueOnce({ status: 400 });
    await assert.rejects(waitReady([], devSmokePorts, -1, version), /server/);
    await assert.rejects(waitReady([], devSmokePorts, -1, '1.0.01'), /MAJOR.MINOR.PATCH/);
  } finally {
    vi.unstubAllGlobals();
  }
});
