const sites = ['web', 'admin'];

function pointer(kvs, site) {
  const value = kvs.get(site);
  if (value !== null && (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(value)))
    throw new Error(`${site} 站点指针无效`);
  return value;
}

function switchSite(site, previous, target, deployment, store) {
  const current = pointer(store.kvs, site);
  if (current === target) return;
  if (current !== previous) throw new Error(`${site} 站点指针已改变，拒绝覆盖`);
  deployment.activateSite(site, target, store);
  if (pointer(store.kvs, site) !== target) throw new Error(`${site} 站点切换后指针核验失败`);
}

export function activateBackendSites(m, deployment, store, persist) {
  // Pin the ETag before reading either pointer. Save both targets before the first remote write.
  store.kvs.usage();
  if (!m.site) {
    m.site = Object.fromEntries(sites.map((site) => [site, pointer(store.kvs, site)]));
    persist();
  }
  for (const site of sites) {
    const target = m.backend.manifest.releaseId;
    switchSite(site, m.site[site], target, deployment, store);
    (m.siteSwitches ??= {})[site] = target;
    persist();
  }
}

export function activateWebsite(m, deployment, store, persist) {
  store.kvs.usage();
  // A retry after the write must retain the original rollback and route retention target.
  if (!Object.hasOwn(m.web, 'previous')) {
    m.web.previous = pointer(store.kvs, 'web');
    persist();
  }
  switchSite('web', m.web.previous, m.web.releaseId, deployment, store);
  return m.web.previous;
}

export function rollbackSites(m, deployment, store) {
  if (!m.site) return;
  const failures = [];
  for (const site of sites) {
    try {
      // A failed call may have reached KVS before its acknowledgement was lost.
      store.kvs.usage();
      const current = pointer(store.kvs, site);
      const previous = m.site[site];
      if (current === previous) continue;
      if (
        current !== m.backend.manifest.releaseId &&
        !(site === 'web' && current === m.web?.releaseId)
      )
        throw new Error(`${site} 站点指针已改变，拒绝覆盖`);
      if (previous === null) store.kvs.deleteMany([site]);
      else deployment.rollbackSite(site, previous, store);
      if (pointer(store.kvs, site) !== previous) throw new Error(`${site} 站点回滚后指针核验失败`);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(failures, failures.map((error) => error.message).join('，'));
}
