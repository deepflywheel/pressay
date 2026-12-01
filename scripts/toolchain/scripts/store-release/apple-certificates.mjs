import { X509Certificate } from 'node:crypto';

import { APPLE_RELEASE_NODES } from './apple-registry.mjs';
export { APPLE_RELEASE_NODES } from './apple-registry.mjs';
export const activeCertificates = (certificates) =>
  certificates.filter(
    (certificate) => new Date(certificate.attributes.expirationDate) > new Date(),
  );
export const certificateFingerprint = (certificate) =>
  new X509Certificate(Buffer.from(certificate.attributes.certificateContent, 'base64')).fingerprint
    .replaceAll(':', '')
    .toUpperCase();

function complete(response) {
  if (!Array.isArray(response?.data) || response.links?.next)
    throw new Error('Apple 影响清单未穷尽，停止操作');
  return response.data;
}

/** Product initialization is only reused or created; insufficient capacity prevents implicit revocation of team certificates. */
export async function ensureDistributionCertificate({
  request,
  localHashes,
  issueCertificate,
  fingerprint = certificateFingerprint,
}) {
  const certificates = activeCertificates(
    complete(await request('/v1/certificates?filter[certificateType]=DISTRIBUTION&limit=200')),
  );
  const local = certificates.find((certificate) => localHashes.has(fingerprint(certificate)));
  if (local) return local;
  if (certificates.length >= 3)
    throw new Error('Apple Distribution 容量已满；须先完成公司级影响核对与轮换');
  return issueCertificate();
}

/** Individual company-level rotations; this function is not called for product signature initialization. */
export async function rotateDistributionCertificate({
  request,
  approval,
  fingerprint = certificateFingerprint,
}) {
  const certificates = activeCertificates(
    complete(await request('/v1/certificates?filter[certificateType]=DISTRIBUTION&limit=200')),
  );
  const oldest = certificates.toSorted(
    (a, b) => new Date(a.attributes.expirationDate) - new Date(b.attributes.expirationDate),
  )[0];
  if (
    certificates.length < 3 ||
    !approval ||
    oldest?.id !== approval.certificateId ||
    oldest.attributes.certificateType !== 'DISTRIBUTION' ||
    fingerprint(oldest) !== approval.fingerprint
  ) {
    throw new Error('轮换目标或证书指纹不匹配');
  }
  const profiles = complete(await request('/v1/profiles?limit=200'));
  const affected = [];
  for (const profile of profiles) {
    const certificates = complete(
      await request(`/v1/profiles/${encodeURIComponent(profile.id)}/certificates?limit=200`),
    );
    if (certificates.some((certificate) => certificate.id === oldest.id)) affected.push(profile.id);
  }
  const sameSet = (a, b) =>
    Array.isArray(a) &&
    a.length === new Set(a).size &&
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (
    !sameSet(approval.profileIds, affected) ||
    !sameSet(approval.confirmedNodes, APPLE_RELEASE_NODES)
  ) {
    throw new Error('受影响 profiles 或发布节点确认不完整');
  }
  const current = (await request(`/v1/certificates/${encodeURIComponent(oldest.id)}`)).data;
  if (
    current?.id !== oldest.id ||
    current.attributes.certificateType !== 'DISTRIBUTION' ||
    fingerprint(current) !== approval.fingerprint
  )
    throw new Error('轮换前证书已变化');
  await request(`/v1/certificates/${encodeURIComponent(oldest.id)}`, { method: 'DELETE' });
  return { certificateId: oldest.id, profileIds: affected };
}
