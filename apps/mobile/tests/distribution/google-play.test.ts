import { generateKeyPairSync, verify } from 'node:crypto';
import { protectNewPath } from '../../../../scripts/distribution/private-path.mjs';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  googlePlayLocales,
  googlePlayTrackRelease,
  googleServiceAccountAssertion,
  readGooglePlayCredentials,
  readGooglePlayReleaseNotes,
} from '../../scripts/store/google-play.mjs';

const directories: string[] = [];
const tempDir = () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'google-play-'));
  directories.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const credentials = {
  type: 'service_account',
  client_email: 'publisher@example.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  token_uri: 'https://oauth2.googleapis.com/token',
};

describe('Google Play service account', () => {
  it('signs an RS256 assertion for the androidpublisher scope', () => {
    const assertion = googleServiceAccountAssertion(credentials, 1_800_000_000_000);
    const [header, claims, signature] = assertion.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      iss: credentials.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: credentials.token_uri,
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });

  it('rejects a key file readable by others', () => {
    const file = path.join(tempDir(), 'service-account.json');
    writeFileSync(file, JSON.stringify(credentials));
    chmodSync(file, 0o644);
    expect(() => readGooglePlayCredentials({ file })).toThrow('0600');
    writeFileSync(file, '');
    chmodSync(file, 0o600);
    protectNewPath(file);
    writeFileSync(file, JSON.stringify(credentials));
    expect(readGooglePlayCredentials({ file }).client_email).toBe(credentials.client_email);
  });

  it('rejects JSON that is not a service account', () => {
    const file = path.join(tempDir(), 'service-account.json');
    writeFileSync(file, '');
    chmodSync(file, 0o600);
    protectNewPath(file);
    writeFileSync(file, JSON.stringify({ type: 'authorized_user' }));
    expect(() => readGooglePlayCredentials({ file })).toThrow('服务账号');
  });
});

describe('Google Play release', () => {
  it('requires release notes for every store locale within the Play limit', () => {
    const file = path.join(tempDir(), 'notes.json');
    writeFileSync(file, JSON.stringify({ 'en-US': 'Fixes', 'zh-CN': '修复' }));
    expect(() => readGooglePlayReleaseNotes(file)).toThrow('zh-TW');
    writeFileSync(
      file,
      JSON.stringify({ 'en-US': 'x'.repeat(501), 'zh-CN': '修复', 'zh-TW': '修復' }),
    );
    expect(() => readGooglePlayReleaseNotes(file)).toThrow('500');
    writeFileSync(file, JSON.stringify({ 'en-US': 'Fixes', 'zh-CN': '修复', 'zh-TW': '修復' }));
    expect(readGooglePlayReleaseNotes(file).map(({ language }) => language)).toEqual(
      googlePlayLocales,
    );
  });

  it('builds a full or staged track release', () => {
    const releaseNotes = [{ language: 'en-US', text: 'Fixes' }];
    expect(
      googlePlayTrackRelease({
        track: 'production',
        versionName: '1.4.2',
        versionCode: 14,
        releaseNotes,
      }),
    ).toEqual({
      track: 'production',
      releases: [{ name: '1.4.2 (14)', versionCodes: ['14'], releaseNotes, status: 'completed' }],
    });
    expect(
      googlePlayTrackRelease({
        track: 'production',
        versionName: '1.4.2',
        versionCode: 14,
        releaseNotes,
        userFraction: 0.2,
      }).releases[0],
    ).toMatchObject({ status: 'inProgress', userFraction: 0.2 });
    expect(() =>
      googlePlayTrackRelease({
        track: 'production',
        versionName: '1.4.2',
        versionCode: 14,
        releaseNotes,
        userFraction: 1,
      }),
    ).toThrow('0 与 1');
  });
});
