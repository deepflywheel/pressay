import assert from 'node:assert/strict';
import { protectNewPath } from '../private-path.mjs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { test, vi } from 'vitest';
import {
  assertHistoryFeedback,
  awaitAlignedDownloads,
  checkRegressions,
  defaultGateReusable,
  releaseProbeToken,
  rehearseOrigins,
  repinReleaseGates,
  runRelease,
  withoutReleasePlatforms,
} from './run.mjs';
import { fileDigest, releaseGateRan } from './state.mjs';

test('演练入口不得是正式域名，且必须同时给出 site 与 api 的 https origin', () => {
  assert.equal(rehearseOrigins({}), null);
  assert.deepEqual(
    rehearseOrigins({
      'rehearse-site': 'https://d1.cloudfront.net',
      'rehearse-api': 'https://api-next.pressay.ai',
    }),
    { site: 'https://d1.cloudfront.net', api: 'https://api-next.pressay.ai' },
  );
  assert.throws(
    () =>
      rehearseOrigins({
        'rehearse-site': 'https://pressay.ai',
        'rehearse-api': 'https://api-next.pressay.ai',
      }),
    /正式域名以外/,
  );
  assert.throws(
    () => rehearseOrigins({ 'rehearse-site': 'https://d1.cloudfront.net' }),
    /rehearse-api/,
  );
  assert.throws(
    () =>
      rehearseOrigins({
        'rehearse-site': 'http://d1.cloudfront.net',
        'rehearse-api': 'https://api-next.pressay.ai',
      }),
    /rehearse-site/,
  );
});

test('后端发布零中断：事务不开维护、不缩容、不停写备份，失败也不自动恢复数据库', () => {
  const source = readFileSync(new URL('./run.mjs', import.meta.url), 'utf8').replace(
    /^\s*\/\/.*$/gmu,
    '',
  );
  for (const forbidden of [
    /maintenance/u,
    /desiredCount:\s*0/u,
    /quiesce/u,
    /databaseCommand|bin\/database\.mjs/u,
    /restore-db/u,
  ]) {
    assert.doesNotMatch(source, forbidden);
  }
});

test('部署器打包前的 default 验收不继承发布平台变量，结束后原样恢复，任务抛错也恢复', () => {
  const env = { DF_PRESSAY_RELEASE_PLATFORMS: 'macos,windows', OTHER: '1' };
  const seen = withoutReleasePlatforms(() => ({ ...env }), env);
  assert.equal(seen.DF_PRESSAY_RELEASE_PLATFORMS, undefined);
  assert.equal(seen.OTHER, '1');
  assert.equal(env.DF_PRESSAY_RELEASE_PLATFORMS, 'macos,windows');
  assert.throws(
    () =>
      withoutReleasePlatforms(() => {
        throw new Error('verify failed');
      }, env),
    /verify failed/,
  );
  assert.equal(env.DF_PRESSAY_RELEASE_PLATFORMS, 'macos,windows');
  const unset = {};
  withoutReleasePlatforms(() => undefined, unset);
  assert.equal(Object.hasOwn(unset, 'DF_PRESSAY_RELEASE_PLATFORMS'), false);
});

test('官网翻转后在有界重试内等到三语下载页对齐；始终未对齐则失败', async () => {
  const versions = { macos: '1.2.1', windows: '1.2.1', android: null };
  const fresh = 'Pressay-1.2.1.dmg Pressay-1.2.1-windows.exe';
  const page = (body) => ({ ok: true, text: async () => body });
  const calls = [];
  let enAttempts = 0;
  const fetchPage = async (url) => {
    calls.push(url);
    if (url.endsWith('/en/download/') && ++enAttempts < 3)
      return page('Pressay-1.1.1.dmg Pressay-1.1.0-windows.exe');
    return page(fresh);
  };
  const sleeps = [];
  await awaitAlignedDownloads('https://pressay.ai', versions, {
    fetchPage,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    delayMs: 7,
  });
  assert.deepEqual(sleeps, [7, 7]);
  assert.deepEqual(
    calls.map((url) => new URL(url).pathname),
    ['/en/download/', '/en/download/', '/en/download/', '/zh-hans/download/', '/zh-hant/download/'],
  );
  await assert.rejects(
    awaitAlignedDownloads('https://pressay.ai', versions, {
      attempts: 3,
      fetchPage: async () => page('old'),
      sleep: async () => {},
    }),
    /官网 en 下载版本未对齐（重试 3 次）/,
  );
  await assert.rejects(
    awaitAlignedDownloads(
      'https://pressay.ai',
      { ...versions, android: '1.1.0' },
      { attempts: 1, fetchPage: async () => page(fresh), sleep: async () => {} },
    ),
    /未对齐/,
  );
});

const head = 'a'.repeat(40);
const gates = (overrides = {}) => ({
  head,
  status: 'passed',
  environment: { node: 'v26.14.0' },
  steps: [{ name: 'pressay/default', status: 'passed', exitCode: 0 }],
  ...overrides,
});

test('default 证据只认本 HEAD 实际通过的步骤，携带来的与别的 HEAD 不算', () => {
  assert.equal(releaseGateRan(gates(), head, 'default'), true);
  assert.equal(releaseGateRan(gates({ head: 'c'.repeat(40) }), head, 'default'), false);
  assert.equal(
    releaseGateRan(
      gates({
        steps: [{ name: 'pressay/default', status: 'passed', exitCode: 0, carriedFrom: 'x' }],
      }),
      head,
      'default',
    ),
    false,
  );
  assert.equal(
    releaseGateRan(
      gates({ steps: [{ name: 'pressay/default', status: 'failed', exitCode: 1 }] }),
      head,
      'default',
    ),
    false,
  );
  assert.equal(releaseGateRan(gates({ environment: { node: 'v22.0.0' } }), head, 'default'), false);
});

test('prepare 只在源码干净、证据未改动且本 HEAD 通过 default 时复用，否则照常重跑', () => {
  const m = { head, releaseGates: { path: fileURLToPath(import.meta.url), sha256: 'digest' } };
  const io = { digest: () => 'digest', read: () => gates() };
  assert.equal(defaultGateReusable(m, { dirty: '', ...io }), true);
  assert.equal(defaultGateReusable(m, { dirty: ' M x', ...io }), false);
  assert.equal(defaultGateReusable(m, { dirty: '', ...io, digest: () => 'changed' }), false);
  assert.equal(defaultGateReusable({ head }, { dirty: '', ...io }), false);
  assert.equal(
    defaultGateReusable(m, { dirty: '', ...io, read: () => gates({ head: 'c'.repeat(40) }) }),
    false,
  );
});

test('local_verified 接受实际产物验收对同 HEAD 完整门禁证据的重写并改钉，其他变化仍拒绝', () => {
  const pinned = () => ({
    head,
    state: 'local_verified',
    releaseGates: { path: '/evidence.json', sha256: 'init-digest' },
  });
  const rewritten = (overrides = {}) =>
    gates({ sourceUnchanged: true, frozenCandidateSha256: 'f'.repeat(64), ...overrides });
  const io = (evidence, digest = 'rewritten-digest') => ({
    digest: () => digest,
    read: () => evidence,
  });

  const m = pinned();
  assert.equal(repinReleaseGates(m, io(rewritten())), true);
  assert.deepEqual(m.releaseGates, { path: '/evidence.json', sha256: 'rewritten-digest' });
  assert.equal(repinReleaseGates(m, io(rewritten())), false, '改钉后同一摘要不再变化');
  assert.equal(repinReleaseGates(pinned(), io(null, 'init-digest')), false, '未改动不读证据');
  assert.equal(
    repinReleaseGates({ head, state: 'local_verified' }, io(null)),
    false,
    'init 时没有证据就不钉',
  );

  for (const evidence of [
    rewritten({ head: 'c'.repeat(40) }),
    rewritten({ status: 'failed' }),
    rewritten({ sourceUnchanged: false }),
    rewritten({ frozenCandidateSha256: undefined }),
    rewritten({ frozenCandidateSha256: 'x' }),
    gates(),
  ]) {
    const rejected = pinned();
    assert.throws(() => repinReleaseGates(rejected, io(evidence)), /完整门禁证据已改变/u);
    assert.equal(rejected.releaseGates.sha256, 'init-digest');
  }
  assert.throws(
    () => repinReleaseGates({ ...pinned(), state: 'artifacts_ready' }, io(rewritten())),
    /完整门禁证据已改变/u,
    'artifacts_ready 之后任何变化都拒绝',
  );
});

test('暂存参数只允许用于准备，不能跳过部署或恢复的门禁', async () => {
  for (const action of ['init', 'run', 'resume', 'recover', 'status']) {
    await assert.rejects(
      runRelease([action, 'manifest.json', '--stage-only']),
      /--stage-only requires prepare/u,
    );
  }
});

test('重入逐项核对回归及逐例复核原始结果，进入发布前必须齐全', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'regression-'));
  try {
    const pin = (name, body) => {
      const file = path.join(dir, name);
      writeFileSync(file, body);
      return { path: file, sha256: fileDigest(file) };
    };
    const raw = pin('results.ndjson', 'original');
    const review = pin('assessment-summary.json', JSON.stringify({ resultsSha256: raw.sha256 }));
    const receipt = { ...pin('receipt', 'passed'), head: 'candidate', passedAt: 'now' };
    const m = {
      head: receipt.head,
      state: 'local_verified',
      scope: { backend: true },
      fullRegression: receipt,
    };
    checkRegressions(m);
    for (const scope of [
      { backend: false, web: true },
      { backend: false, windows: true, android: true, web: true },
    ]) {
      if (process.platform === 'win32') checkRegressions({ scope, state: 'artifacts_ready' });
      else
        assert.throws(
          () => checkRegressions({ scope, state: 'artifacts_ready' }),
          /fullRegression/u,
        );
      assert.throws(
        () => checkRegressions({ ...m, scope, fullRegression: { ...receipt, head: 'other' } }),
        /回执已改变/u,
      );
      assert.throws(
        () => checkRegressions({ scope: { ...scope, backend: true }, state: 'artifacts_ready' }),
        /fullRegression/u,
      );
    }
    assert.throws(() => checkRegressions(m, true), /contentRegression/u);
    m.contentRegression = { ...receipt, review };
    m.onboardingRegression = { ...receipt, review };
    vi.stubEnv('DF_PRESSAY_SEGMENTED_SPEECH', 'true');
    m.state = 'artifacts_ready';
    assert.throws(() => checkRegressions(m), /segmentedNameRegression/u);
    m.segmentedNameRegression = receipt;
    checkRegressions(m);
    for (const name of [
      'fullRegression',
      'contentRegression',
      'onboardingRegression',
      'segmentedNameRegression',
    ]) {
      assert.throws(
        () => checkRegressions({ ...m, [name]: { ...m[name], head: 'other' } }),
        /HEAD/u,
      );
    }
    assert.throws(() => checkRegressions({ ...m, onboardingRegression: receipt }), /逐例复核/u);
    writeFileSync(raw.path, 'changed');
    assert.throws(() => checkRegressions({ ...m, state: 'local_verified' }), /逐例复核/u);
    writeFileSync(raw.path, 'original');
    writeFileSync(review.path, 'changed');
    assert.throws(() => checkRegressions(m), /逐例复核/u);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('probe sessions must be private, pinned to one origin and separate from drills', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-'));
  try {
    const file = path.join(dir, 'session');
    const env = { DF_PRESSAY_PROBE_AUTH_PATH: file };
    const accessToken = 'x'.repeat(32);
    const m = { rehearse: { api: 'https://staging.example.org' } };
    assert.throws(() => releaseProbeToken({}, {}));
    writeFileSync(file, '', { mode: 0o600 });
    protectNewPath(file);
    writeFileSync(file, JSON.stringify({ origin: 'https://api.pressay.ai', accessToken }), {
      mode: 0o600,
    });
    assert.equal(releaseProbeToken({}, env), accessToken);
    assert.throws(() => releaseProbeToken(m, env));
    assert.throws(() => releaseProbeToken(m, { DF_PRESSAY_DRILL_AUTH_PATH: file }));
    if (process.platform === 'win32') {
      execFileSync('icacls.exe', [file, '/grant', '*S-1-1-0:R']);
    } else {
      chmodSync(file, 0o644);
    }
    assert.throws(() => releaseProbeToken({}, env));
    if (process.platform === 'win32') {
      execFileSync('icacls.exe', [file, '/remove:g', '*S-1-1-0']);
    } else {
      chmodSync(file, 0o600);
    }
    assert.equal(releaseProbeToken({}, env), accessToken);
    writeFileSync(file, '{}', { mode: 0o600 });
    assert.throws(() => releaseProbeToken({}, env));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test('production requires feedback for legacy clients and working attachment metadata', () => {
  const ok = { enabled: true, audio: true, maxAudioBytes: 4096 };
  assertHistoryFeedback({ feedbackCapabilities: ok });
  for (const feedbackCapabilities of [
    undefined,
    { ...ok, enabled: false },
    { ...ok, audio: false },
    { ...ok, maxAudioBytes: 0 },
  ])
    assert.throws(() => assertHistoryFeedback({ feedbackCapabilities }), /history feedback/);
});
