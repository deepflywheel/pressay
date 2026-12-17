import { Worker, workerData, isMainThread, parentPort } from 'node:worker_threads';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { executeVerificationStep } from '../../toolchain/scripts/verification.mjs';
import { spawnWithResourceLocks } from '../../toolchain/scripts/agent-delivery/resource-locks.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const hosts = new Set(['web-e2e', 'ios-host', 'macos-host', 'windows-helper', 'e2e']);
const apps = new Set([
  'admin:verify',
  'desktop:verify',
  'docs:verify',
  'mobile:verify',
  'server:verify',
  'web:verify',
]);

// Never cross preparation, package build, regression or unknown barriers.
export function batches(commands) {
  const groups = [];
  let previous;
  for (const step of commands) {
    const kind = hosts.has(step.gateId) ? hosts : apps.has(step.gateId) ? apps : null;
    if (!kind || previous !== kind) groups.push([]);
    groups.at(-1).push(step);
    previous = kind;
  }
  return groups;
}

// The parent owns the worktree and platform locks for the lifetime of the batch.
// Preserve platform exclusions inside the batch as well as across invocations.
export async function schedule(commands, run, limit) {
  const pending = commands.map((step, index) => ({
    step,
    index,
    resources: [
      ...step.resources.filter((r) => r !== 'worktree'),
      // Web coverage rebuilds the same Astro documentation output.
      ...(['docs:verify', 'web:verify'].includes(step.gateId) ? ['docs-build'] : []),
    ],
  }));
  // Start the native builds early, while the other lane drains shorter apps.
  pending.sort(
    (a, b) => Number(b.step.gateId === 'mobile:verify') - Number(a.step.gateId === 'mobile:verify'),
  );
  const active = new Set(),
    results = [];
  let failed = false;
  async function execute({ step, index, resources }) {
    resources.forEach((r) => active.add(r));
    const startedAt = new Date().toISOString(),
      start = performance.now();
    let result;
    try {
      result = await run(step);
    } catch (error) {
      result = { status: 'failed', exitCode: 1, error: error.message };
    }
    if (result.status !== 'not-executed' && (result.status !== 'passed' || result.exitCode !== 0))
      failed = true;
    results[index] = {
      name: '验证 pressay/' + step.gateId,
      ...result,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - start),
    };
    resources.forEach((r) => active.delete(r));
  }
  // Parallels uses the interactive clipboard and can lose RPC connectivity
  // during simultaneous simulator builds and virtual machine startup.
  const windows = pending.findIndex((item) => item.step.gateId === 'windows-helper');
  if (windows >= 0) await execute(pending.splice(windows, 1)[0]);
  async function lane() {
    while (!failed) {
      const next = pending.findIndex((item) => item.resources.every((r) => !active.has(r)));
      if (next < 0) return;
      await execute(pending.splice(next, 1)[0]);
    }
  }
  await Promise.all(Array.from({ length: limit }, lane));
  return results.filter(Boolean);
}

function worker(step) {
  return new Promise((resolve, reject) => {
    const child = new Worker(new URL(import.meta.url), { workerData: { prStep: step } });
    let result;
    child.once('message', (message) => (result = message));
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 && result
        ? resolve(result)
        : reject(new Error('Verification worker exited: ' + code)),
    );
  });
}

if (!isMainThread && workerData?.prStep) {
  try {
    parentPort.postMessage(executeVerificationStep({ ...workerData.prStep, resources: [] }));
  } catch (error) {
    parentPort.postMessage({ status: 'failed', exitCode: 1, error: error.message });
  }
} else if (import.meta.main) {
  const [file, json] = process.argv.slice(2);
  const commands = JSON.parse(json);
  schedule(commands, worker, hosts.has(commands[0].gateId) ? 3 : 2).then((results) => {
    writeFileSync(file, JSON.stringify(results), { flag: 'wx' });
  });
}

export function parallelBatch(commands) {
  const directory = mkdtempSync(path.join(root, 'artifacts/pr-batch-'));
  const file = path.join(directory, 'results.json');
  try {
    const result = spawnWithResourceLocks(
      process.execPath,
      [fileURLToPath(import.meta.url), file, JSON.stringify(commands)],
      {
        cwd: root,
        env: process.env,
        resources: commands.flatMap((step) => step.resources),
        measureLock: true,
      },
    );
    if (result.error || result.status !== 0)
      throw result.error ?? new Error('Verification batch failed');
    const records = JSON.parse(readFileSync(file, 'utf8'));
    for (const record of records) record.lockWaitMs = result.lockWaitMs;
    return records;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
