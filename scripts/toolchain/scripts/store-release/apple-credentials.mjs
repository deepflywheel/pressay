import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { appleReleaseRegistry } from './apple-registry.mjs';

function validateKeyFile(file, label = 'APPLE_API_KEY') {
  if (!path.isAbsolute(file) || !existsSync(file) || !statSync(file).isFile()) {
    throw new Error(`${label} 必须指向存在的绝对文件路径`);
  }
  if ((statSync(file).mode & 0o077) !== 0) throw new Error(`${label} 文件权限过宽；必须为 0600`);
}

export function resolveAppleApiCredentials(
  profile,
  {
    env = process.env,
    nodeId,
    platform = process.platform,
    run = execFileSync,
    registry = appleReleaseRegistry(env),
  } = {},
) {
  if (!['app-store', 'notarization'].includes(profile))
    throw new Error(`未知 Apple 发布档案：${profile}`);
  if (env.APPLE_KEYCHAIN_PROFILE || env.APPLE_KEYCHAIN)
    throw new Error('API Key 与 Keychain 档案不能同时注入');
  if (env.APPLE_ID || env.APPLE_APP_SPECIFIC_PASSWORD)
    throw new Error('Apple ID 认证须先存入专用 Keychain');
  const node = () => {
    if (nodeId === undefined)
      nodeId =
        platform === 'darwin'
          ? run('/usr/sbin/scutil', ['--get', 'LocalHostName'], {
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'ignore'],
            }).trim()
          : null;
    return nodeId;
  };
  const explicit = [env.APPLE_API_KEY, env.APPLE_API_KEY_ID, env.APPLE_API_ISSUER];
  if (explicit.some(Boolean) && !explicit.every(Boolean)) {
    throw new Error('APPLE_API_KEY / APPLE_API_KEY_ID / APPLE_API_ISSUER 必须同时提供');
  }
  if (!registry) {
    if (!explicit.every(Boolean)) throw new Error('请显式提供 Apple 发布凭据或配置发布档案');
    const [keyPath, keyId, issuer] = explicit;
    validateKeyFile(keyPath);
    return { keyPath, keyId, issuer, source: 'environment' };
  }
  let expected = registry.notarizationKey;
  if (profile === 'app-store') {
    expected = Object.hasOwn(registry.storeKeys, node()) ? registry.storeKeys[node()] : null;
    if (!expected) throw new Error(`当前机器（${node() ?? '非 macOS'}）未登记 app-store Key`);
  }
  let keyPath = env.APPLE_API_KEY;
  if (explicit.every(Boolean)) {
    if (env.APPLE_API_KEY_ID !== expected || env.APPLE_API_ISSUER !== registry.issuer) {
      throw new Error(`Apple 凭据与 ${profile} 发布档案不匹配`);
    }
  } else {
    if (platform !== 'darwin' || node() !== registry.discoveryNode) {
      throw new Error('当前机器未登记本地 Apple 凭据自动发现');
    }
    const filename = `AuthKey_${expected}.p8`;
    const output = run('/usr/bin/mdfind', [`kMDItemFSName == "${filename}"c`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const matches = [
      ...new Set(
        output
          .split('\n')
          .map((value) => value.trim())
          .filter((value) => path.basename(value) === filename && existsSync(value)),
      ),
    ];
    if (matches.length !== 1)
      throw new Error(`本机必须且只能发现一份 ${filename}；当前发现 ${matches.length} 份`);
    keyPath = matches[0];
  }
  validateKeyFile(keyPath);
  return {
    keyPath,
    keyId: expected,
    issuer: registry.issuer,
    source: explicit.every(Boolean) ? 'environment' : 'local-discovery',
  };
}

export function resolveAppleReleaseCredentials(profile, { env = process.env, ...options } = {}) {
  if (env.APPLE_ID || env.APPLE_APP_SPECIFIC_PASSWORD)
    throw new Error('Apple ID 公证认证必须先存入专用 Keychain');
  if (env.APPLE_KEYCHAIN_PROFILE) {
    if (profile !== 'notarization') throw new Error('Keychain 公证档案不能用于 App Store 操作');
    if ([env.APPLE_API_KEY, env.APPLE_API_KEY_ID, env.APPLE_API_ISSUER].some(Boolean))
      throw new Error('Keychain 档案与 API Key 不能同时注入');
    const keychain = env.APPLE_KEYCHAIN;
    if (!keychain || !/^[a-z0-9-]+-release\.keychain-db$/u.test(path.basename(keychain))) {
      throw new Error('APPLE_KEYCHAIN 必须指向专用 <product>-release.keychain-db 的绝对路径');
    }
    validateKeyFile(keychain, 'APPLE_KEYCHAIN');
    return {
      source: 'keychain-profile',
      env: { APPLE_KEYCHAIN_PROFILE: env.APPLE_KEYCHAIN_PROFILE, APPLE_KEYCHAIN: keychain },
      notaryArgs: ['--keychain-profile', env.APPLE_KEYCHAIN_PROFILE, '--keychain', keychain],
    };
  }
  const credential = resolveAppleApiCredentials(profile, { env, ...options });
  return {
    source: credential.source,
    env: {
      APPLE_API_KEY: credential.keyPath,
      APPLE_API_KEY_ID: credential.keyId,
      APPLE_API_ISSUER: credential.issuer,
    },
    notaryArgs: [
      '--key',
      credential.keyPath,
      '--key-id',
      credential.keyId,
      '--issuer',
      credential.issuer,
    ],
  };
}
