// Validate an explicitly configured development credential file before handing it to SOPS.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const AWS_ACCESS_KEYS = Object.freeze(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']);

function mode(file) {
  return statSync(file).mode & 0o777;
}

/**
 * Return the personal ciphertext path that can be given to `sops exec-env`; the directory does not exist or there is no ciphertext, so it is null (this member has no AWS requirements).
 * Must be present: Directory 700, File 600, Unique copy, SOPS age ciphertext, Key name consists of exactly two AWS standard credential chain variables.
 */
export function resolvePersonalAwsAccess({
  stage,
  platform = process.platform,
  environment = process.env,
} = {}) {
  if (stage !== 'dev') return null;
  const selected = environment.DF_PRESSAY_AWS_ACCESS_FILE?.trim();
  if (selected && !path.isAbsolute(selected))
    throw new Error('DF_PRESSAY_AWS_ACCESS_FILE 必须为绝对路径');
  const directory = selected
    ? path.dirname(selected)
    : environment.DF_PRESSAY_AWS_ACCESS_DIRECTORY?.trim();
  if (!directory) return null;
  if (!path.isAbsolute(directory))
    throw new Error('DF_PRESSAY_AWS_ACCESS_DIRECTORY must be an absolute path');
  if (!existsSync(directory)) {
    if (selected) throw new Error('DF_PRESSAY_AWS_ACCESS_FILE 指定的目录不存在');
    return null;
  }
  const checkMode = platform !== 'win32';
  if (checkMode && mode(directory) !== 0o700) {
    throw new Error(`${directory} 权限必须为 700`);
  }
  const files = selected
    ? [path.basename(selected)]
    : readdirSync(directory).filter((name) => name.endsWith('.env'));
  if (files.length === 0) return null;
  if (files.length > 1) {
    throw new Error(
      `${directory} 存在多份个人密文，请通过 DF_PRESSAY_AWS_ACCESS_FILE 显式指定身份`,
    );
  }
  const file = path.join(directory, files[0]);
  if (!existsSync(file)) throw new Error('DF_PRESSAY_AWS_ACCESS_FILE 指定的文件不存在');
  if (!statSync(file).isFile()) throw new Error('AWS 凭据密文必须是普通文件');
  if (checkMode && mode(file) !== 0o600) {
    throw new Error(`${file} 权限必须为 600`);
  }
  const source = readFileSync(file, 'utf8');
  if (!source.includes('sops_age__list_0__map_recipient=')) {
    throw new Error(`${file} 必须是 SOPS age 密文`);
  }
  const keys = [];
  for (const line of source.split(/\r?\n/u)) {
    if (!line || line.startsWith('#') || line.startsWith('sops_')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) throw new Error(`${file} 包含非法 dotenv 行`);
    const key = line.slice(0, separator);
    if (!line.slice(separator + 1).startsWith('ENC[AES256_GCM,')) {
      throw new Error(`${file} 包含未加密值：${key}`);
    }
    keys.push(key);
  }
  const unexpected = keys.filter((key) => !AWS_ACCESS_KEYS.includes(key));
  if (unexpected.length > 0) {
    throw new Error(`${file} 只允许 ${AWS_ACCESS_KEYS.join('、')}，多出：${unexpected.join(', ')}`);
  }
  const missing = AWS_ACCESS_KEYS.filter((key) => !keys.includes(key));
  if (missing.length > 0) {
    throw new Error(`${file} 缺少 ${missing.join('、')}`);
  }
  return file;
}

/** The product's Private ENV should no longer carry the long-term AWS Access Key; for details on debt registration, refer to the workload identity rules. */
export function awsAccessKeyNames(envSource) {
  return envSource
    .split(/\r?\n/u)
    .map((line) => line.slice(0, Math.max(line.indexOf('='), 0)))
    .filter((key) => AWS_ACCESS_KEYS.includes(key));
}
