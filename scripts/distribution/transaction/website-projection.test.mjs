import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { digest, fileDigest, releaseScope } from './state.mjs';
import { activateBackendSites, activateWebsite } from './site-pointers.mjs';
import { downloadsAligned, websiteVersionEnv } from './run.mjs';
import { resolveBuildEnvironment } from '../../toolchain/scripts/deployment/build-environment.mjs';
import { registration } from './io.mjs';
import {
  __setReleaseStoreForTests,
  activateClients,
  clientTargets,
  assertWebsiteProjection,
  projectedClientVersions,
  readActivatedVersions,
  reusePreparedClients,
} from '../publish-release.mjs';

afterEach(() => __setReleaseStoreForTests(null));

function fixture() {
  const feeds = new Map();
  const key = (p) => `${clientTargets[p].storeRoot}/${clientTargets[p].feed}`;
  const set = (p, version) =>
    version ? feeds.set(key(p), `version: ${version}\n`) : feeds.delete(key(p));
  __setReleaseStoreForTests({ read: (name) => feeds.get(name) ?? null });
  set('macos', '1.3.0');
  set('windows', '1.3.0');
  set('android', '1.4.0');
  const m = {
    head: 'a'.repeat(40),
    version: '1.6.0',
    scope: releaseScope('backend,macos,windows'),
    deploymentFingerprint: 'expected',
    state: 'artifacts_ready',
    releaseAcceptance: { sha256: 'original' },
    backend: {
      sha256: 'original',
      websiteVersions: readActivatedVersions(),
      manifest: { releaseId: 'intermediate' },
    },
  };
  for (const p of ['macos', 'windows']) {
    m[p] = { preparedAt: 'then', head: m.head, previousFeedSha256: digest(feeds.get(key(p))) };
  }
  m.web = { versions: projectedClientVersions(m), releaseId: 'original' };
  return { m, set };
}

test('持锁复读范围外的 Android，切换或激活开始前拦截旧官网，实际激活后再核对三平台', () => {
  const { m, set } = fixture();
  assertWebsiteProjection(m);
  set('android', '1.5.0');
  for (const state of ['artifacts_ready', 'production_verified', 'activation_started']) {
    m.state = state;
    assert.throws(() => assertWebsiteProjection(m), /1.5.0.*1.4.0.*已过期/);
  }
  m.state = 'production_verified';
  assert.throws(() => activateClients('unused', m), /1.5.0.*1.4.0.*已过期/);
  assert.equal(m.state, 'production_verified');
  m.web.versions = projectedClientVersions(m);
  m.state = 'clients_activated';
  set('macos', m.version);
  assert.throws(() => assertWebsiteProjection(m), /1.3.0.*1.6.0/);
  set('windows', m.version);
  assertWebsiteProjection(m);
});

test('同一候选的新事务只沿用未激活的签名包，必须重新生成和验收官网', () => {
  const { m, set } = fixture();
  const prior = structuredClone(m);
  const next = () => ({
    head: m.head,
    version: m.version,
    scope: m.scope,
    deploymentFingerprint: m.deploymentFingerprint,
  });
  assert.throws(() => reusePreparedClients(next(), m), /未过期/);
  set('android', '1.5.0');
  for (const change of [
    { state: 'activation_started' },
    { ecs: {} },
    { site: {} },
    { production_verified_at: 'now' },
    { head: 'different' },
    { version: '1.8.0' },
    { scope: releaseScope('backend') },
    { deploymentFingerprint: 'other' },
    { rehearse: {} },
    { windows: { ...m.windows, activatedAt: 'now' } },
  ]) {
    assert.throws(() => reusePreparedClients(next(), { ...m, ...change }));
  }
  const fresh = next();
  reusePreparedClients(fresh, m);
  assert.deepEqual(fresh, { ...next(), macos: m.macos, windows: m.windows });
  assert.deepEqual(projectedClientVersions(fresh), {
    macos: '1.6.0',
    windows: '1.6.0',
    android: '1.5.0',
  });
  assert.deepEqual(m, prior);
  set('windows', '1.3.1');
  assert.throws(() => assertWebsiteProjection(m), /feed 已偏离/);
  assert.throws(() => reusePreparedClients(next(), m), /feed 已偏离/);
});

test('Android 首发才允许缺少版本，已存在但损坏的 feed 不得回退', () => {
  const { m, set } = fixture();
  set('android', null);
  assert.equal(projectedClientVersions(m).android, null);
  set('android', 'unexpected');
  assert.throws(() => projectedClientVersions(m), /无法读取/);
  set('android', null);
  set('macos', null);
  assert.throws(() => projectedClientVersions(m), /无法读取/);
});

test('刷新时不继承本轮豁免，回归与复核摘要变化均阻止根据信息不全的旧事务继续', () => {
  const { m, set } = fixture();
  set('android', '1.5.0');
  const fresh = () => ({
    head: m.head,
    version: m.version,
    scope: m.scope,
    deploymentFingerprint: m.deploymentFingerprint,
  });
  const path = import.meta.filename;
  const input = { path, sha256: fileDigest(path) };
  m.fullRegression = { ...input, head: m.head, waived: { authorization: 'then' } };
  m.contentRegression = { ...input, head: m.head, passedAt: 'then', review: { ...input } };
  const next = fresh();
  reusePreparedClients(next, m);
  assert.equal(next.fullRegression, undefined);
  assert.deepEqual(next.contentRegression, m.contentRegression);
  for (const name of ['contentRegression', 'review']) {
    const changed = structuredClone(m);
    (name === 'review' ? changed.contentRegression.review : changed.contentRegression).sha256 =
      'changed';
    assert.throws(() => reusePreparedClients(fresh(), changed), /回执已改变/);
  }
});

test('切换聚合官网先沿用 Android 1.4.0，客户端激活后最终官网才允许显示新版，首发前隐藏 APK', () => {
  const { m, set } = fixture();
  m.scope = releaseScope('backend,android');
  m.android = { previousFeedSha256: digest('version: 1.4.0\n') };
  m.web.versions = projectedClientVersions(m, m.backend.websiteVersions);
  const live = websiteVersionEnv(m.backend.websiteVersions);
  const final = websiteVersionEnv(m.web.versions);
  assert.equal(live.PRESSAY_ANDROID_RELEASE_VERSION, '1.4.0');
  assert.equal(final.PRESSAY_ANDROID_RELEASE_VERSION, '1.6.0');
  assert.deepEqual(
    resolveBuildEnvironment(registration, {
      readFeed: (url) =>
        url.endsWith('android/latest-android.yml') ? 'version: 1.4.0' : 'version: 1.3.0',
    }),
    live,
  );
  const html = (version) =>
    'Pressay-1.3.0.dmg Pressay-1.3.0-windows.exe' +
    (version ? ` /releases/android/${version}/Pressay-${version}.apk` : '');
  const pages = {
    intermediate: html(live.PRESSAY_ANDROID_RELEASE_VERSION),
    original: html(final.PRESSAY_ANDROID_RELEASE_VERSION),
  };
  const values = { web: 'previous', admin: 'previous' };
  const store = { kvs: { usage() {}, get: (site) => values[site] } };
  const deployment = {
    activateSite: (site, target) => {
      values[site] = target;
    },
  };
  assertWebsiteProjection(m);
  activateBackendSites(m, deployment, store, () => {});
  assert.ok(downloadsAligned(pages[values.web], readActivatedVersions()));
  assert.ok(!downloadsAligned(html('1.7.0'), readActivatedVersions()));
  set('android', m.version);
  m.state = 'clients_activated';
  assertWebsiteProjection(m);
  activateWebsite(m, deployment, store, () => {});
  assert.ok(downloadsAligned(pages[values.web], readActivatedVersions()));
  assert.ok(!downloadsAligned(pages[values.web] + html('1.7.0'), readActivatedVersions()));
  set('android', null);
  assert.equal(websiteVersionEnv(readActivatedVersions()).PRESSAY_ANDROID_RELEASE_VERSION, '');
  assert.ok(downloadsAligned(html(null), readActivatedVersions()));
  assert.ok(!downloadsAligned(html('1.7.0'), readActivatedVersions()));
});

test('即使最终官网匹配，聚合官网错误的 APK 也在切换前被拦截', () => {
  const { m } = fixture();
  m.backend.websiteVersions.android = '1.7.0';
  assert.throws(() => assertWebsiteProjection(m), /1.4.0.*1.7.0.*已过期/);
});
