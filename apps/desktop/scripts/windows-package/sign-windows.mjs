#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { resolveLocalSignTool } from './windows-signtool.mjs';

/**
 * Official Windows products only execute the native signature: electron-builder calls this once per PE.
 * The local signtool is signed with the company certificate in the SimplySign session. The host no longer needs to perform individual PE round-trip signatures.
 */
export async function sign(configuration, packager) {
  if (process.platform !== 'win32') {
    throw new Error('正式 Windows 产物只在 Windows 执行机本机签名；宿主入口是 package-windows.mjs');
  }
  const signTool = await resolveLocalSignTool(packager);
  const args = configuration.computeSignToolArgs(true);
  await signWithRetry(() => spawnSync(signTool, args, { stdio: 'inherit' }).status);
}

/*
 * Cloud HSM signature must be retried.
 *
 * Certum SimplySign requires a round-trip operation to the cloud for each file signature; electron-builder
 * Continuously signing dozens of DLLs may trigger session concurrency/frequency limits, resulting in random failures.
 * `SignerSign() failed (0x80090020 NTE_FAIL)`. The single-file probe will never detect this error.
 * It only occurs in batch intensive calls, so "probe passed" does not equal "the entire package can be signed".
 *
 * These failures are temporary: retrying after retreating will ensure success, without requiring the electron-builder to rerun the entire package.
 */
export async function signWithRetry(
  signOnce,
  { attempts = 5, backoffMs = 3_000, sleep = delay } = {},
) {
  let status = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    status = signOnce();
    if (status === 0) return;
    if (attempt < attempts) await sleep(attempt * backoffMs);
  }
  throw new Error(`signtool 失败：${String(status)}`);
}
