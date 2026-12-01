#!/usr/bin/env node

/** Copy the configured Developer ID from the login keychain into the release keychain. */

import { macSigningIdentity } from './signing-inputs.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';

import {
  appleSigningKeychainPath,
  appleSigningScratch,
  ensureAppleSigningKeychain,
} from './apple-signing-keychain.mjs';

const LOGIN_KEYCHAIN = `${process.env.HOME}/Library/Keychains/login.keychain-db`;

function security(args, options = {}) {
  return execFileSync('security', args, {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
    ...options,
  });
}

const { password } = ensureAppleSigningKeychain();

const already = security(['find-identity', '-v', '-p', 'codesigning', appleSigningKeychainPath]);
if (already.includes('Developer ID Application')) {
  console.log('Developer ID 已在自动化钥匙串中，无需迁移。');
  process.exit(0);
}

console.log('即将从 login 钥匙串导出 Developer ID（系统会请求 login 钥匙串密码，仅此一次）…');
// Interactive unlocking: The password is collected by the system and never appears in the command line or this repository.
execFileSync('security', ['unlock-keychain', LOGIN_KEYCHAIN], { stdio: 'inherit' });

const workDirectory = appleSigningScratch('developer-id-transfer-');
const transferPath = path.join(workDirectory, 'transfer.p12');
const transferSecret = randomBytes(32).toString('base64url');
try {
  security([
    'export',
    '-k',
    LOGIN_KEYCHAIN,
    '-t',
    'identities',
    '-f',
    'pkcs12',
    '-P',
    transferSecret,
    '-o',
    transferPath,
  ]);
  security([
    'import',
    transferPath,
    '-k',
    appleSigningKeychainPath,
    '-P',
    transferSecret,
    '-T',
    '/usr/bin/codesign',
    '-T',
    '/usr/bin/security',
  ]);
} finally {
  rmSync(workDirectory, { recursive: true, force: true });
}

// Authorize codesign to use the newly imported private key without pop-ups.
security(
  [
    'set-key-partition-list',
    '-S',
    'apple-tool:,apple:',
    '-s',
    '-k',
    password,
    appleSigningKeychainPath,
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);

const identities = security(['find-identity', '-v', '-p', 'codesigning', appleSigningKeychainPath]);
if (!identities.includes('Developer ID Application')) {
  throw new Error('迁移后未在自动化钥匙串中找到 Developer ID 身份');
}
console.log(identities.trim());
console.log(`完成。此后 macOS 签名使用 ${appleSigningKeychainPath}，不再需要解锁 login 钥匙串。`);
console.log(
  `验证：codesign --sign "${macSigningIdentity()}" --force /tmp/df-codesign-probe 应当成功。`,
);
