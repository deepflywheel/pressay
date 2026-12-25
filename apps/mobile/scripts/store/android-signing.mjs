import { existsSync, readFileSync, statSync } from 'node:fs';
import { isPrivatePath } from '../../../../scripts/distribution/private-path.mjs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Pressay Android release key.
 * The certificate fingerprint is a public fact used to verify the unique signer of each public APK; the private key and password are only known at the release node.
 */
export const PRESSAY_ANDROID_RELEASE_CERT_SHA256 =
  '7d5fff383703a7a062d3d44a6efc381659449f394ae011b83801240225f0060f';

const SIGNING_ENV = [
  'DF_ANDROID_KEYSTORE',
  'DF_ANDROID_KEYSTORE_PASSWORD',
  'DF_ANDROID_KEY_ALIAS',
  'DF_ANDROID_KEY_PASSWORD',
];
export const androidSigningDirectory = path.join(homedir(), '.config/deepflywheel/android-signing');

function privateFile(file) {
  if (!existsSync(file)) throw new Error(`缺少 Android 签名材料：${file}`);
  if (process.platform === 'win32' ? !isPrivatePath(file) : (statSync(file).mode & 0o077) !== 0)
    throw new Error(`Android 签名材料权限必须为 0600：${file}`);
  return file;
}

/**
 * Explicitly injected DF_ANDROID_* is preferred; otherwise, read the working copy registered at the release node (the operator signing configuration).
 * The key password for PKCS12 is the same as the keystore password. The return value is only used for the child process environment and should not be written to the log.
 */
export function resolveAndroidSigning({
  env = process.env,
  directory = androidSigningDirectory,
} = {}) {
  const injected = SIGNING_ENV.filter((name) => env[name]);
  if (injected.length === SIGNING_ENV.length)
    return Object.fromEntries(SIGNING_ENV.map((name) => [name, env[name]]));
  if (injected.length) throw new Error(`Android 签名变量只注入了一部分：${injected.join('、')}`);
  if (!existsSync(directory))
    throw new Error(`本机没有 Android release key 工作副本：${directory}`);
  if (
    process.platform === 'win32'
      ? !isPrivatePath(directory, true)
      : (statSync(directory).mode & 0o077) !== 0
  )
    throw new Error(`Android 签名目录权限必须为 0700：${directory}`);
  const password = readFileSync(
    privateFile(path.join(directory, 'keystore-password')),
    'utf8',
  ).trim();
  const alias = readFileSync(privateFile(path.join(directory, 'key-alias')), 'utf8').trim();
  if (!password || !alias) throw new Error('Android 签名密码或别名为空');
  return {
    DF_ANDROID_KEYSTORE: privateFile(path.join(directory, 'pressay-release.p12')),
    DF_ANDROID_KEYSTORE_PASSWORD: password,
    DF_ANDROID_KEY_ALIAS: alias,
    DF_ANDROID_KEY_PASSWORD: password,
  };
}
