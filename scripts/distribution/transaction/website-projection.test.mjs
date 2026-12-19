import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { digest, fileDigest, releaseScope } from './state.mjs';
import {
  __setReleaseStoreForTests,
  activateClients,
  clientTargets,
  assertWebsiteProjection,
  projectedClientVersions,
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
    backend: { sha256: 'original' },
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
