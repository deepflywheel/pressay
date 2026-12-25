#!/usr/bin/env node
import { createHash, sign } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isPrivatePath } from '../../../../scripts/distribution/private-path.mjs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  androidBundleName,
  androidPackageName,
  androidPlayDir,
  readAndroidVersion,
} from './release-android.mjs';
import { assertStoreListing } from './check-store-listing.mjs';

/**
 * Google Play upload through the Android Publisher API (v3) with a service account.
 * One edit uploads the AAB built by `release-android.mjs bundle`, sets the release on a track, validates, and commits.
 * Without GOOGLE_PLAY_RELEASE_APPROVED=1 the edit is validated and then deleted, so nothing reaches Play.
 */
export const googlePlayCredentialFile = path.join(
  homedir(),
  '.config/deepflywheel/google-play/service-account.json',
);
export const googlePlayLocales = ['en-US', 'zh-CN', 'zh-TW'];
export const googlePlayReleaseNotesLimit = 500;
const scope = 'https://www.googleapis.com/auth/androidpublisher';
const api = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${androidPackageName}`;
const uploadApi = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${androidPackageName}`;

const base64url = (value) => Buffer.from(value).toString('base64url');

/**
 * Explicit DF_GOOGLE_PLAY_SERVICE_ACCOUNT wins; otherwise the release node's working copy. The key file must be 0600.
 * @param {{ env?: NodeJS.ProcessEnv, file?: string }} [options]
 */
export function readGooglePlayCredentials({ env = process.env, file } = {}) {
  const credentialFile = file ?? env.DF_GOOGLE_PLAY_SERVICE_ACCOUNT ?? googlePlayCredentialFile;
  if (!existsSync(credentialFile))
    throw new Error(`缺少 Google Play 服务账号密钥：${credentialFile}`);
  if (
    process.platform === 'win32'
      ? !isPrivatePath(credentialFile)
      : (statSync(credentialFile).mode & 0o077) !== 0
  )
    throw new Error(`Google Play 服务账号密钥权限必须为 0600：${credentialFile}`);
  const credentials = JSON.parse(readFileSync(credentialFile, 'utf8'));
  if (
    credentials.type !== 'service_account' ||
    !credentials.client_email ||
    !credentials.private_key
  )
    throw new Error('Google Play 密钥不是有效的服务账号 JSON');
  return credentials;
}

/** Signed RS256 assertion for the OAuth 2.0 JWT bearer grant. */
export function googleServiceAccountAssertion(credentials, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: credentials.client_email,
      scope,
      aud: credentials.token_uri ?? 'https://oauth2.googleapis.com/token',
      iat: issuedAt,
      exp: issuedAt + 3600,
    }),
  );
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${claims}`), credentials.private_key);
  return `${header}.${claims}.${signature.toString('base64url')}`;
}

/** Release notes come from a JSON file keyed by Play locale; every locale needs text within the Play limit. */
export function readGooglePlayReleaseNotes(file) {
  const notes = JSON.parse(readFileSync(file, 'utf8'));
  return googlePlayLocales.map((language) => {
    const text = notes[language]?.trim();
    if (!text) throw new Error(`Google Play 版本说明缺少 ${language}`);
    if ([...text].length > googlePlayReleaseNotesLimit)
      throw new Error(`Google Play 版本说明 ${language} 超过 ${googlePlayReleaseNotesLimit} 字`);
    return { language, text };
  });
}

/**
 * Track body for one release; a staged rollout needs inProgress with a fraction in (0, 1).
 * @param {{ track: string, versionName: string, versionCode: number, releaseNotes: { language: string, text: string }[], userFraction?: number }} options
 */
export function googlePlayTrackRelease({
  track,
  versionName,
  versionCode,
  releaseNotes,
  userFraction,
}) {
  const release = {
    name: `${versionName} (${versionCode})`,
    versionCodes: [String(versionCode)],
    releaseNotes,
    status: 'completed',
  };
  if (userFraction !== undefined) {
    if (!(userFraction > 0 && userFraction < 1))
      throw new Error('分阶段发布比例必须在 0 与 1 之间');
    release.status = 'inProgress';
    release.userFraction = userFraction;
  }
  return { track, releases: [release] };
}

async function request(url, { token, method = 'GET', body, contentType = 'application/json' }) {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': contentType }),
    },
    body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`Google Play API ${method} ${url} 失败（${response.status}）：${text}`);
  return text ? JSON.parse(text) : {};
}

async function accessToken(credentials) {
  const response = await fetch(credentials.token_uri ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: googleServiceAccountAssertion(credentials),
    }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.access_token)
    throw new Error(`Google Play 服务账号换取令牌失败：${JSON.stringify(payload)}`);
  return payload.access_token;
}

/** Read every track without changing anything; confirms the key, the API and the account's app access. */
export async function checkGooglePlay({ credentials = readGooglePlayCredentials() } = {}) {
  const token = await accessToken(credentials);
  const edit = await request(`${api}/edits`, { token, method: 'POST', body: {} });
  try {
    const { tracks = [] } = await request(`${api}/edits/${edit.id}/tracks`, { token });
    return tracks.map(({ track, releases = [] }) => ({
      track,
      releases: releases.map(({ name, status, versionCodes, userFraction }) => ({
        name,
        status,
        versionCodes,
        userFraction,
      })),
    }));
  } finally {
    await request(`${api}/edits/${edit.id}`, { token, method: 'DELETE' });
  }
}

export async function uploadGooglePlayBundle({
  track = 'production',
  notesFile,
  userFraction,
  approved = process.env.GOOGLE_PLAY_RELEASE_APPROVED === '1',
  credentials = readGooglePlayCredentials(),
} = {}) {
  if (!notesFile) throw new Error('缺少 --notes <版本说明 JSON>');
  const { versionName, versionCode } = readAndroidVersion();
  const bundleName = androidBundleName(versionName, versionCode);
  const bundlePath = path.join(androidPlayDir, bundleName);
  const bundle = readFileSync(bundlePath);
  const digest = createHash('sha256').update(bundle).digest('hex');
  const recorded = readFileSync(`${bundlePath}.sha256`, 'utf8').split(/\s+/u)[0];
  if (digest !== recorded) throw new Error(`${bundleName} 与 .sha256 记录不一致，重新构建`);
  const releaseNotes = readGooglePlayReleaseNotes(notesFile);

  const token = await accessToken(credentials);
  const edit = await request(`${api}/edits`, { token, method: 'POST', body: {} });
  let committed = false;
  try {
    const uploaded = await request(`${uploadApi}/edits/${edit.id}/bundles?uploadType=media`, {
      token,
      method: 'POST',
      body: bundle,
      contentType: 'application/octet-stream',
    });
    if (uploaded.versionCode !== versionCode || uploaded.sha256 !== digest)
      throw new Error(
        `Play 收到的 AAB 不符：versionCode ${uploaded.versionCode}，sha256 ${uploaded.sha256}`,
      );
    const body = googlePlayTrackRelease({
      track,
      versionName,
      versionCode,
      releaseNotes,
      userFraction,
    });
    await request(`${api}/edits/${edit.id}/tracks/${track}`, { token, method: 'PUT', body });
    await request(`${api}/edits/${edit.id}:validate`, { token, method: 'POST' });
    if (!approved) return { committed: false, track, versionName, versionCode, sha256: digest };
    await request(`${api}/edits/${edit.id}:commit`, { token, method: 'POST' });
    committed = true;
    return { committed: true, track, versionName, versionCode, sha256: digest };
  } finally {
    if (!committed) await request(`${api}/edits/${edit.id}`, { token, method: 'DELETE' });
  }
}

function option(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} 缺少取值`);
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'check') {
    process.stdout.write(`${JSON.stringify(await checkGooglePlay(), null, 2)}\n`);
  } else if (command === 'upload') {
    assertStoreListing();
    const fraction = option(args, '--rollout');
    const result = await uploadGooglePlayBundle({
      track: option(args, '--track') ?? 'production',
      notesFile: option(args, '--notes'),
      userFraction: fraction === undefined ? undefined : Number(fraction),
    });
    process.stdout.write(
      result.committed
        ? `已提交 Google Play ${result.track}：${result.versionName} / ${result.versionCode}（sha256 ${result.sha256}）；Play 审核通过后按轨道设置发布。\n`
        : `已上传并校验 ${result.versionName} / ${result.versionCode}，未设置 GOOGLE_PLAY_RELEASE_APPROVED=1，已丢弃本次编辑。\n`,
    );
  } else {
    throw new Error(
      '用法：google-play.mjs check | upload --notes <file> [--track production] [--rollout 0.2]',
    );
  }
}
