import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { privateInput } from '../../../runtime/private-inputs.mjs';

/**
 * Named Machine Registration Form: Which machines have declared which platform execution environments as mandatory capabilities.
 *
 * Machine routing (the verification rules) only allows two outcomes: it must be used if there is a corresponding execution environment.
 * If not implemented, record as "not executed" or revert to the host. Only named machines registered here can be more stringent—failure occurs if the environment is missing.
 * For this machine, the term "missing" can only refer to environmental drift, not a situation where the component was not installed originally.
 * The facts of each named machine are documented in their own execution environment documents (the machine declarations). This table only records the names and capabilities.
 *
 * Use the system hostname on Windows and scutil LocalHostName on macOS.
 * Do not accept environment variable substitutions—identities that can be replaced by environment variables are not identities.
 */
export const PLATFORM_CAPABILITIES = Object.freeze([
  'df-macos-e2e',
  'df-macos-host',
  'ios-host',
  'android',
  'windows-host',
]);

const profile = privateInput('config/verification-machines.json');
export const NAMED_MACHINES = Object.freeze(
  profile ? JSON.parse(readFileSync(profile, 'utf8')) : {},
);

for (const [name, capabilities] of Object.entries(NAMED_MACHINES)) {
  for (const capability of capabilities) {
    if (!PLATFORM_CAPABILITIES.includes(capability)) {
      throw new Error(`具名机器 ${name} 登记了未知能力：${capability}`);
    }
  }
}

export function assertPlatformCapability(capability) {
  if (!PLATFORM_CAPABILITIES.includes(capability)) {
    throw new Error(`未知平台能力：${String(capability)}`);
  }
  return capability;
}

export function mandatoryCapabilities(localHostName) {
  return NAMED_MACHINES[localHostName] ?? Object.freeze([]);
}

export function isMandatoryCapability(localHostName, capability) {
  return mandatoryCapabilities(localHostName).includes(assertPlatformCapability(capability));
}

export function readLocalHostName(run = spawnSync) {
  if (process.platform === 'win32' && run === spawnSync) {
    const name = hostname().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(name)) throw new Error('Windows DNSHostName 无效');
    return name;
  }
  const result = run('/usr/sbin/scutil', ['--get', 'LocalHostName'], {
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `scutil --get LocalHostName 失败：${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  const value = result.stdout.trim();
  if (!value) throw new Error('LocalHostName 为空，无法裁决机器路由');
  return value;
}

/**
 * Unified adjudication of platform execution environment: Execute when available; if unavailable, force the named capability to throw an error (environment drift).
 * Other machines are marked as "not executed" and include the steps that are deemed to be missing.
 */
export function resolvePlatformRoute({ capability, localHostName, available, reason = '' }) {
  assertPlatformCapability(capability);
  const mandatory = isMandatoryCapability(localHostName, capability);
  if (available) {
    return Object.freeze({ capability, localHostName, mandatory, route: 'execute', reason: '' });
  }
  if (mandatory) {
    throw new Error(
      `${localHostName} 把 ${capability} 声明为强制能力；执行环境缺失属于机器环境漂移，禁止记未执行或回退：${reason}`,
    );
  }
  if (!reason) throw new Error(`${capability} 记未执行必须指明是哪一环判定为没有`);
  return Object.freeze({ capability, localHostName, mandatory, route: 'not-executed', reason });
}
