import assert from 'node:assert/strict';
import { test } from 'vitest';
import { activateBackendSites, activateWebsite, rollbackSites } from './site-pointers.mjs';

function fixture(initial = { web: 'old-web', admin: 'old-admin' }) {
  const values = new Map(Object.entries(initial));
  const store = {
    kvs: {
      usage() {},
      get: (key) => values.get(key) ?? null,
      deleteMany: (keys) => keys.forEach((key) => values.delete(key)),
    },
  };
  const m = { backend: { manifest: { releaseId: 'new' } }, web: { releaseId: 'final' } };
  const deployment = {
    activateSite: (site, target) => values.set(site, target),
    rollbackSite: (site, target) => values.set(site, target),
  };
  const records = [];
  const persist = () => records.push(structuredClone(m));
  return { m, values, deployment, store, records, persist };
}

test('管理站写入失败或成功后丢失响应，按落盘的双站原指针恢复并验证', () => {
  for (const wrote of [true, false]) {
    const { m, values, deployment, store, records, persist } = fixture();
    deployment.activateSite = (site, target) => {
      assert.deepEqual(records[0].site, { web: 'old-web', admin: 'old-admin' });
      if (site === 'web' || wrote) values.set(site, target);
      if (site === 'admin') throw new Error('超时');
    };
    assert.throws(() => activateBackendSites(m, deployment, store, persist), /超时/);
    assert.deepEqual(records.at(-1).siteSwitches, { web: 'new' });
    rollbackSites(records.at(-1), deployment, store);
    assert.deepEqual(Object.fromEntries(values), records[0].site);
    rollbackSites(records.at(-1), deployment, store);
    assert.deepEqual(Object.fromEntries(values), records[0].site);
  }
});

test('任一旧指针无效或落盘失败均不得写站点', () => {
  for (const admin of ['invalid/id', 'old']) {
    const { m, values, deployment, store } = fixture({ admin });
    assert.throws(() => activateBackendSites(m, deployment, store, () => assert.fail('无空间')));
    assert.deepEqual(Object.fromEntries(values), { admin });
  }
});

test('首次发布可精确还原无指针，最终官网重试保留原始回滚目标', () => {
  const { m, values, deployment, store, records, persist } = fixture({});
  activateBackendSites(m, deployment, store, persist);
  assert.deepEqual(records.at(-1).siteSwitches, { web: 'new', admin: 'new' });
  assert.equal(activateWebsite(m, deployment, store, persist), 'new');
  assert.equal(activateWebsite(records.at(-1), deployment, store, persist), 'new');
  assert.equal(values.get('web'), 'final');
  rollbackSites(m, deployment, store);
  assert.equal(values.size, 0);
});

test('切换和回滚均复读核验，外部更新不覆盖且仍会恢复另一站点', () => {
  const { m, values, deployment, store, persist } = fixture();
  const ignored = { activateSite() {}, rollbackSite() {} };
  assert.throws(() => activateBackendSites(m, ignored, store, persist), /切换后指针核验失败/);
  activateBackendSites(m, deployment, store, persist);
  assert.throws(() => rollbackSites(m, ignored, store), /回滚后指针核验失败/);
  values.set('web', 'external');
  assert.throws(() => rollbackSites(m, deployment, store), /拒绝覆盖/);
  assert.deepEqual(Object.fromEntries(values), { web: 'external', admin: 'old-admin' });
});
