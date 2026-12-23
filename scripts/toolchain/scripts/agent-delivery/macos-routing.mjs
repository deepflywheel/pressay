import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMandatoryCapability, readLocalHostName } from './machine-capabilities.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * The entry for the macOS desktop E2E guest channel is located within the repository (the verification rules).
 * "Does this machine have a passenger aircraft?" Only check Tart and the base image; no need to check if there are scripts in the PATH.
 */
export const E2E_CHANNEL_PATH = path.resolve(scriptDir, '..', 'e2e-vm', 'df-macos-e2e');

/**
 * Execution location of macOS desktop access control: Only guests with a guest machine can enter; otherwise, it returns to the host.
 * The named machine fails when declaring the passenger aircraft as a mandatory capability (machine-capabilities.mjs).
 */
export function selectMacosRoute({ channel, guestAvailable, localHostName }) {
  if (guestAvailable) return 'guest';
  if (isMandatoryCapability(localHostName, channel)) {
    throw new Error(
      `${localHostName} 强制使用 ${channel} 客机；Tart 或基础镜像缺失属于机器环境漂移，禁止回退宿主`,
    );
  }
  return 'host';
}

export function dfE2EGuestAvailableFromDoctor(output) {
  if (output.includes('⚠')) {
    throw new Error(`df-macos-e2e doctor 发现机器状态漂移：\n${output}`);
  }
  return /^base\s*:\s*存在$/mu.test(output);
}

export function tartVmNames(output) {
  let inventory;
  try {
    inventory = JSON.parse(output);
  } catch (error) {
    throw new Error('tart list 没有返回有效 JSON', { cause: error });
  }
  if (!Array.isArray(inventory)) throw new Error('tart list 返回值不是 VM 清单');
  return new Set(
    inventory
      .filter((candidate) => (candidate?.Source ?? candidate?.source) !== 'oci')
      .map((candidate) => candidate?.Name ?? candidate?.name)
      .filter(Boolean),
  );
}

export function resolveE2ERoute(run = spawnSync) {
  const localHostName = readLocalHostName(run);
  if (!commandAvailable('tart', run)) {
    return routeResult({
      channel: 'df-macos-e2e',
      guestAvailable: false,
      localHostName,
    });
  }
  const doctor = run(E2E_CHANNEL_PATH, ['doctor'], { encoding: 'utf8' });
  assertSucceeded(doctor, 'df-macos-e2e doctor');
  return routeResult({
    channel: 'df-macos-e2e',
    guestAvailable: dfE2EGuestAvailableFromDoctor(doctor.stdout),
    localHostName,
  });
}

export function resolveHostVmRoute(run = spawnSync) {
  const localHostName = readLocalHostName(run);
  if (!commandAvailable('tart', run)) {
    return routeResult({
      channel: 'df-macos-host',
      guestAvailable: false,
      localHostName,
    });
  }
  const listed = run('tart', ['list', '--format', 'json'], { encoding: 'utf8' });
  assertSucceeded(listed, 'tart list --format json');
  return routeResult({
    channel: 'df-macos-host',
    guestAvailable: tartVmNames(listed.stdout).has('df-macos-host-base'),
    localHostName,
  });
}

function routeResult({ channel, guestAvailable, localHostName }) {
  return Object.freeze({
    channel,
    guestAvailable,
    localHostName,
    route: selectMacosRoute({ channel, guestAvailable, localHostName }),
  });
}

function commandAvailable(command, run) {
  const result = run('/usr/bin/which', [command], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result.status === 0;
}

function assertSucceeded(result, label) {
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${label} 失败（exit=${String(result.status)}）：${(result.stderr || result.stdout || '').trim()}`,
    );
  }
}
