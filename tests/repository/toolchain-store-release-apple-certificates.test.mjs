import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APPLE_RELEASE_NODES,
  ensureDistributionCertificate,
  rotateDistributionCertificate,
} from '../../scripts/toolchain/scripts/store-release/apple-certificates.mjs';

const cert = (id, year) => ({
  id,
  attributes: {
    certificateType: 'DISTRIBUTION',
    expirationDate: `${year}-01-01`,
    certificateContent: id,
  },
});
const certificates = [cert('old', 2030), cert('middle', 2031), cert('new', 2032)];
const fingerprint = (c) => c.attributes.certificateContent;
const approval = {
  certificateId: 'old',
  fingerprint: 'old',
  profileIds: ['p1'],
  confirmedNodes: [...APPLE_RELEASE_NODES],
};
function api({ pagination = false, changed = false } = {}) {
  const writes = [];
  return {
    writes,
    request: async (url, options = {}) => {
      if (options.method) {
        writes.push([url, options.method]);
        return null;
      }
      if (url.startsWith('/v1/certificates?')) return { data: certificates };
      if (url.startsWith('/v1/profiles?'))
        return { data: [{ id: 'p1' }, { id: 'p2' }], links: { next: pagination ? 'next' : null } };
      if (url === '/v1/profiles/p1/certificates?limit=200') return { data: [certificates[0]] };
      if (url === '/v1/profiles/p2/certificates?limit=200') return { data: [certificates[2]] };
      if (url === '/v1/certificates/old')
        return {
          data: changed
            ? {
                ...certificates[0],
                attributes: { ...certificates[0].attributes, certificateContent: 'changed' },
              }
            : certificates[0],
        };
      throw new Error(url);
    },
  };
}
test('已有本机证书复用；容量满且无本机私钥时不调用签发或撤销', async () => {
  const { request, writes } = api();
  let issued = 0;
  const options = {
    request,
    fingerprint,
    issueCertificate: () => {
      issued++;
    },
  };
  assert.equal(
    (await ensureDistributionCertificate({ ...options, localHashes: new Set(['middle']) })).id,
    'middle',
  );
  await assert.rejects(
    ensureDistributionCertificate({ ...options, localHashes: new Set() }),
    /容量已满/u,
  );
  assert.equal(issued, 0);
  assert.deepEqual(writes, []);
});
test('容量充足只创建新证书，签发失败原样传播', async () => {
  const request = async () => ({ data: [] });
  const result = await ensureDistributionCertificate({
    request,
    localHashes: new Set(),
    issueCertificate: async () => certificates[0],
  });
  assert.equal(result.id, 'old');
  await assert.rejects(
    ensureDistributionCertificate({
      request,
      localHashes: new Set(),
      issueCertificate: async () => {
        throw new Error('import failed');
      },
    }),
    /import failed/u,
  );
});
test('完整影响核对后只撤销已确认的最旧 Distribution 证书', async () => {
  const { request, writes } = api();
  assert.deepEqual(await rotateDistributionCertificate({ request, approval, fingerprint }), {
    certificateId: 'old',
    profileIds: ['p1'],
  });
  assert.deepEqual(writes, [['/v1/certificates/old', 'DELETE']]);
});
test('缺少节点、profile 或指纹确认时没有任何写请求', async () => {
  for (const change of [
    { confirmedNodes: ['fixture-node'] },
    { profileIds: [] },
    { fingerprint: 'wrong' },
    { certificateId: 'new' },
  ]) {
    const { request, writes } = api();
    await assert.rejects(
      rotateDistributionCertificate({ request, approval: { ...approval, ...change }, fingerprint }),
    );
    assert.deepEqual(writes, []);
  }
});
test('影响清单未穷尽或撤销前证书变化时停止', async () => {
  for (const options of [{ pagination: true }, { changed: true }]) {
    const { request, writes } = api(options);
    await assert.rejects(rotateDistributionCertificate({ request, approval, fingerprint }));
    assert.deepEqual(writes, []);
  }
});
