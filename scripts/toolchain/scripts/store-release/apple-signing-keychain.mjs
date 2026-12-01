import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { signingInput } from './signing-inputs.mjs';

const productRoot = realpathSync(fileURLToPath(new URL('../../../../', import.meta.url)));
const signingDirectory = path.resolve(
  process.env.DF_APPLE_SIGNING_HOME?.trim() || path.join(productRoot, 'artifacts/apple-signing'),
);
export const appleSigningKeychainPath = path.join(signingDirectory, 'pressay-release.keychain-db');
const passwordPath = path.join(signingDirectory, 'pressay-release.keychain-password');
export const appleProvisioningProfilesDirectory = path.join(signingDirectory, 'profiles');

// When checking for paths of descendants that have not been created, also verify the most recently existing ancestors. Prohibit escaping the product through directory links.
function assertOwnedState(target) {
  const withinProduct = (value) => value.startsWith(productRoot + path.sep);
  if (!withinProduct(target))
    throw new Error(`Apple 签名状态必须位于当前 Pressay 产品目录：${target}`);
  let ancestor = target;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = path.dirname(ancestor);
  if (lstatSync(ancestor).isSymbolicLink() && !existsSync(ancestor)) {
    throw new Error(`Apple 签名状态不允许悬空链接：${target}`);
  }
  if (ancestor !== productRoot && !withinProduct(realpathSync(ancestor))) {
    throw new Error(`Apple 签名状态链接越出当前 Pressay 产品目录：${target}`);
  }
}

for (const target of [
  signingDirectory,
  appleSigningKeychainPath,
  passwordPath,
  appleProvisioningProfilesDirectory,
])
  assertOwnedState(target);

function security(args, options = {}) {
  return execFileSync('security', args, { encoding: 'utf8', ...options });
}

function userSearchList() {
  return security(['list-keychains', '-d', 'user'])
    .split('\n')
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

export function appleSigningScratch(prefix) {
  assertOwnedState(signingDirectory);
  mkdirSync(signingDirectory, { recursive: true, mode: 0o700 });
  return mkdtempSync(path.join(signingDirectory, prefix));
}

// Xcode 27's xcodebuild rejects command-line user defaults such as -DVTProvisioningProfileSearchPath due to invalid options.
// Only the internal keychain of the product is provided here; the description file is obtained by the caller via -allowProvisioningUpdates through App Store Connect.
export function appleSigningXcodeArguments() {
  return [`OTHER_CODE_SIGN_FLAGS=--keychain ${JSON.stringify(appleSigningKeychainPath)}`];
}

function keychainPassword() {
  for (const target of [signingDirectory, appleSigningKeychainPath, passwordPath])
    assertOwnedState(target);
  mkdirSync(signingDirectory, { recursive: true, mode: 0o700 });
  chmodSync(signingDirectory, 0o700);
  if (!existsSync(passwordPath)) {
    if (existsSync(appleSigningKeychainPath)) {
      throw new Error(`自动签名钥匙串存在但密码文件缺失：${appleSigningKeychainPath}`);
    }
    writeFileSync(passwordPath, `${randomBytes(32).toString('base64url')}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
  }
  chmodSync(passwordPath, 0o600);
  const password = readFileSync(passwordPath, 'utf8').trim();
  if (password.length < 32) throw new Error(`自动签名钥匙串密码无效：${passwordPath}`);
  return password;
}

export function appleDistributionIdentityHashes(keychainPath = appleSigningKeychainPath) {
  if (!existsSync(keychainPath)) return new Set();
  const identities = security(['find-identity', '-v', '-p', 'codesigning', keychainPath]);
  return new Set(
    [
      ...identities.matchAll(
        /^\s*\d+\)\s+([A-F0-9]{40})\s+"Apple Distribution:.*\(([A-Z0-9]+)\)"/gm,
      ),
    ]
      .filter((match) => match[2] === signingInput('APPLE_TEAM_ID'))
      .map((match) => match[1]),
  );
}

function appleDistributionIdentities(keychainPath = appleSigningKeychainPath) {
  const validHashes = appleDistributionIdentityHashes(keychainPath);
  if (validHashes.size === 0) return [];
  const certificates = security(['find-certificate', '-a', '-p', keychainPath]);
  return [...certificates.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)]
    .map((match) => new X509Certificate(match[0]))
    .map((certificate) => ({
      hash: certificate.fingerprint.replaceAll(':', '').toUpperCase(),
      expiresAt: new Date(certificate.validTo),
    }))
    .filter((identity) => validHashes.has(identity.hash))
    .sort((left, right) => right.expiresAt.getTime() - left.expiresAt.getTime());
}

function developerIdApplicationIdentities(keychainPath = appleSigningKeychainPath) {
  if (!existsSync(keychainPath)) return [];
  const identities = security(['find-identity', '-v', '-p', 'codesigning', keychainPath]);
  return [
    ...identities.matchAll(
      /^\s*\d+\)\s+([A-F0-9]{40})\s+"(Developer ID Application:.*\(([A-Z0-9]+)\))"/gm,
    ),
  ]
    .filter((match) => match[3] === signingInput('APPLE_TEAM_ID'))
    .map((match) => ({ hash: match[1], name: match[2] }));
}

export function authorizeAppleSigningKeys(password) {
  if (appleDistributionIdentityHashes().size === 0) return;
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
}

export function ensureAppleSigningKeychain() {
  const password = keychainPassword();
  if (!existsSync(appleSigningKeychainPath)) {
    const previous = userSearchList();
    try {
      security(['create-keychain', '-p', password, appleSigningKeychainPath]);
      chmodSync(appleSigningKeychainPath, 0o600);
    } finally {
      // Security will automatically register search items; only the newly added items in this round will be removed, while the newly added items of other processes will be retained.
      if (!previous.some((item) => path.resolve(item) === appleSigningKeychainPath)) {
        const current = userSearchList();
        const retained = current.filter((item) => path.resolve(item) !== appleSigningKeychainPath);
        if (retained.length !== current.length)
          security(['list-keychains', '-d', 'user', '-s', ...retained]);
      }
    }
  }
  // You must unlock the keychain first before making any changes to its settings. Performing SecKeychainSetSettings on a locked keychain will trigger an interface pop-up.
  // System Password Box - It's the wrong thing that shouldn't appear in an unattended release (Released on 2026-08-08 for desktop use).
  // Unlocking with a password file requires no interaction; the 6-hour automatic lock and sleep lock remain unchanged.
  security(['unlock-keychain', '-p', password, appleSigningKeychainPath]);
  security(['set-keychain-settings', '-lut', '21600', appleSigningKeychainPath]);
  authorizeAppleSigningKeys(password);
  return { keychainPath: appleSigningKeychainPath, password };
}

export function requireAppleDistributionIdentity() {
  ensureAppleSigningKeychain();
  const identity = appleDistributionIdentities()[0];
  if (!identity) throw new Error('自动签名钥匙串没有有效的 Apple Distribution 身份');
  return { identity: identity.hash, keychainPath: appleSigningKeychainPath };
}

export function requireDeveloperIdApplicationIdentity() {
  ensureAppleSigningKeychain();
  const identities = developerIdApplicationIdentities();
  if (identities.length !== 1) {
    throw new Error(
      `自动签名钥匙串必须且只能包含一个 Developer ID Application 身份，当前为 ${identities.length} 个`,
    );
  }
  return { ...identities[0], keychainPath: appleSigningKeychainPath };
}

export function verifyDeveloperIdSigning() {
  const identity = requireDeveloperIdApplicationIdentity();
  const scratch = appleSigningScratch('codesign-probe-');
  const probe = path.join(scratch, 'probe');
  try {
    copyFileSync('/usr/bin/true', probe);
    execFileSync(
      '/usr/bin/codesign',
      ['--keychain', identity.keychainPath, '--sign', identity.hash, '--force', probe],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', probe], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    return identity;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
