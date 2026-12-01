import { signingInput } from './signing-inputs.mjs';
import { resolveAppleApiCredentials } from './apple-credentials.mjs';
import { createSign, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  appleDistributionIdentityHashes,
  appleProvisioningProfilesDirectory as profilesDirectory,
  appleSigningScratch,
  authorizeAppleSigningKeys,
  ensureAppleSigningKeychain,
} from './apple-signing-keychain.mjs';

const apiRoot = 'https://api.appstoreconnect.apple.com';

import { activeCertificates, ensureDistributionCertificate } from './apple-certificates.mjs';

function makeToken() {
  const credential = resolveAppleApiCredentials('app-store');
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'ES256', kid: credential.keyId, typ: 'JWT' })}.${encode({
    iss: credential.issuer,
    iat: now,
    exp: now + 600,
    aud: 'appstoreconnect-v1',
  })}`;
  const signer = createSign('SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer
    .sign({
      key: readFileSync(credential.keyPath),
      dsaEncoding: 'ieee-p1363',
    })
    .toString('base64url');
  return `${unsigned}.${signature}`;
}

async function appleRequest(resourcePath, options = {}) {
  const response = await fetch(`${apiRoot}${resourcePath}`, {
    ...options,
    headers: {
      authorization: `Bearer ${makeToken()}`,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok)
    throw new Error(
      `${options.method ?? 'GET'} ${resourcePath} 失败（${response.status}）：${JSON.stringify(body?.errors ?? body)}`,
    );
  return body;
}

export async function configureAppleSigning(targets, { request: suppliedRequest } = {}) {
  const signingKeychain = ensureAppleSigningKeychain();
  const request = suppliedRequest ?? appleRequest;

  async function issueDistributionCertificate() {
    const scratch = appleSigningScratch('distribution-');
    try {
      const privateKey = path.join(scratch, 'distribution-key.pem');
      const requestPath = path.join(scratch, 'distribution.csr');
      const certificatePath = path.join(scratch, 'distribution.cer');
      const certificatePem = path.join(scratch, 'distribution.pem');
      const bundlePath = path.join(scratch, 'distribution.p12');
      const bundlePassword = randomUUID();
      execFileSync('openssl', ['genrsa', '-out', privateKey, '2048']);
      execFileSync('openssl', [
        'req',
        '-new',
        '-key',
        privateKey,
        '-out',
        requestPath,
        '-subj',
        signingInput('DF_PRESSAY_APPLE_CSR_SUBJECT'),
      ]);
      const created = await request('/v1/certificates', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'certificates',
            attributes: {
              certificateType: 'DISTRIBUTION',
              csrContent: readFileSync(requestPath, 'utf8'),
            },
          },
        }),
      });
      writeFileSync(
        certificatePath,
        Buffer.from(created.data.attributes.certificateContent, 'base64'),
      );
      execFileSync('openssl', [
        'x509',
        '-inform',
        'DER',
        '-in',
        certificatePath,
        '-out',
        certificatePem,
      ]);
      // MacOS security still requires compatible PKCS#12 MAC/encryption algorithms; the default format of OpenSSL 3 may be falsely reported as a password error.
      execFileSync('openssl', [
        'pkcs12',
        '-export',
        '-legacy',
        '-inkey',
        privateKey,
        '-in',
        certificatePem,
        '-out',
        bundlePath,
        '-passout',
        `pass:${bundlePassword}`,
      ]);
      execFileSync('security', [
        'import',
        bundlePath,
        '-k',
        signingKeychain.keychainPath,
        '-P',
        bundlePassword,
        '-T',
        '/usr/bin/codesign',
        '-T',
        '/usr/bin/security',
      ]);
      authorizeAppleSigningKeys(signingKeychain.password);
      console.log(`已创建并导入 Apple Distribution 证书 ${created.data.id}`);
      return created.data;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  async function ensureCapabilities(target, bundleId) {
    for (const capabilityType of target.capabilities ?? []) {
      const response = await request(`/v1/bundleIds/${bundleId.id}/bundleIdCapabilities`);
      const exists = response.data.some(
        (item) => item.attributes.capabilityType === capabilityType,
      );
      if (exists) continue;
      await request('/v1/bundleIdCapabilities', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'bundleIdCapabilities',
            attributes: { capabilityType, settings: [] },
            relationships: { bundleId: { data: { type: 'bundleIds', id: bundleId.id } } },
          },
        }),
      });
      console.log(`已为 ${target.identifier} 启用 ${capabilityType}`);
    }
  }

  async function ensureBundleId(target) {
    // filter[identifier] is a prefix matching: querying com.deepflywheel.pressay will first return results.
    // com.deepflywheel.pressay.standby, the first line indicates that the description file will be created under another App ID.
    const bundleIds = await request(
      `/v1/bundleIds?filter[identifier]=${encodeURIComponent(target.identifier)}&limit=200`,
    );
    const existing = bundleIds.data.find(
      (item) => item.attributes.identifier === target.identifier,
    );
    if (existing) return existing;
    const created = await request('/v1/bundleIds', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'bundleIds',
          attributes: {
            identifier: target.identifier,
            name: target.bundleName,
            platform: 'IOS',
          },
        },
      }),
    });
    console.log(`已注册 Bundle ID ${target.identifier}`);
    return created.data;
  }

  function profileContainsRequiredEntitlements(profile, target) {
    const required = target.requiredEntitlements ?? [];
    if (required.length === 0) return true;
    const scratch = appleSigningScratch('profile-');
    try {
      const profilePath = path.join(scratch, 'profile.mobileprovision');
      writeFileSync(profilePath, Buffer.from(profile.attributes.profileContent ?? '', 'base64'));
      const decoded = execFileSync('security', ['cms', '-D', '-i', profilePath], {
        encoding: 'utf8',
      });
      return required.every((entitlement) => decoded.includes(entitlement));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  async function removeProfile(profile) {
    await request(`/v1/profiles/${profile.id}`, { method: 'DELETE' });
    if (profile.attributes.uuid) {
      rmSync(path.join(profilesDirectory, `${profile.attributes.uuid}.mobileprovision`), {
        force: true,
      });
    }
  }

  async function profileIncludesCertificate(profile, certificate) {
    const response = await request(`/v1/profiles/${profile.id}/certificates?limit=200`);
    return response.data.some((item) => item.id === certificate.id);
  }

  async function ensureProfile(target, certificate) {
    const bundleId = await ensureBundleId(target);
    await ensureCapabilities(target, bundleId);
    // filter[name] also uses prefix matching: The host app's name includes "… Keyboard", and only names matching the exact name are accepted.
    const profiles = await request(
      `/v1/profiles?filter[name]=${encodeURIComponent(target.profileName)}&limit=200&include=bundleId`,
    );
    const sameName = profiles.data.filter((item) => item.attributes.name === target.profileName);
    let profile = sameName.find((item) => item.attributes.profileState === 'ACTIVE');
    const removedProfileIds = new Set();
    if (profile) {
      const boundToTarget = profile.relationships?.bundleId?.data?.id === bundleId.id;
      const detail = await request(`/v1/profiles/${profile.id}`);
      profile = detail.data;
      const hasEntitlements = profileContainsRequiredEntitlements(profile, target);
      const hasCurrentCertificate = await profileIncludesCertificate(profile, certificate);
      if (!boundToTarget || !hasEntitlements || !hasCurrentCertificate) {
        await removeProfile(profile);
        removedProfileIds.add(profile.id);
        console.log(
          `已移除需要刷新的 ${target.profileName}（App ID=${boundToTarget ? '匹配' : '不匹配'}，能力=${hasEntitlements ? '完整' : '缺失'}，本机证书=${hasCurrentCertificate ? '已包含' : '未包含'}）`,
        );
        profile = null;
      }
    }
    if (!profile) {
      for (const stale of sameName) {
        if (removedProfileIds.has(stale.id)) continue;
        await removeProfile(stale);
        console.log(`已移除旧的 ${target.profileName}`);
      }
      const certificates = await request(
        '/v1/certificates?filter[certificateType]=DISTRIBUTION&limit=200',
      );
      const profileCertificates = activeCertificates(certificates.data);
      if (!profileCertificates.some((item) => item.id === certificate.id)) {
        throw new Error(`本机 Apple Distribution 证书 ${certificate.id} 未出现在团队有效证书中`);
      }
      const created = await request('/v1/profiles', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'profiles',
            attributes: { name: target.profileName, profileType: 'IOS_APP_STORE' },
            relationships: {
              bundleId: { data: { type: 'bundleIds', id: bundleId.id } },
              certificates: {
                data: profileCertificates.map((item) => ({ type: 'certificates', id: item.id })),
              },
            },
          },
        }),
      });
      profile = created.data;
      console.log(`已创建 ${target.profileName}`);
    } else {
      console.log(`复用 ${target.profileName}`);
    }
    if (!profileContainsRequiredEntitlements(profile, target)) {
      throw new Error(`${target.profileName} 缺少目标要求的 entitlement`);
    }
    mkdirSync(profilesDirectory, { recursive: true });
    writeFileSync(
      path.join(profilesDirectory, `${profile.attributes.uuid}.mobileprovision`),
      Buffer.from(profile.attributes.profileContent, 'base64'),
    );
    console.log(`已安装 ${target.profileName}`);
  }

  const certificate = await ensureDistributionCertificate({
    request,
    localHashes: appleDistributionIdentityHashes(signingKeychain.keychainPath),
    issueCertificate: issueDistributionCertificate,
  });
  for (const target of targets) await ensureProfile(target, certificate);
  return certificate;
}
