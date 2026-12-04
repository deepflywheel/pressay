#!/usr/bin/env node
/**
 * Development host checks, split by operating system (the pattern of `flutter doctor` and
 * `react-native doctor`): one shared check interface, a module per host platform, selected by
 * `process.platform`. The dev commands themselves stay identical on every platform.
 *
 *   pnpm dev:doctor                report every check for this machine (pnpm doctor is pnpm's own)
 *   run-local --script dev:*       runs the checks for that script's apps first
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commonChecks, runCommand } from './checks.mjs';

const platformModules = {
  win32: () => import('./windows.mjs'),
  darwin: () => import('./macos.mjs'),
  linux: () => import('./linux.mjs'),
};

const allApps = ['server', 'web', 'admin', 'desktop'];
export const appsByScript = {
  dev: allApps,
  'dev:stream': allApps,
  'dev:server': ['server'],
  'dev:web': ['web'],
  'dev:admin': ['admin'],
  'dev:desktop': ['desktop'],
};

export async function hostChecks(platform = process.platform) {
  const load = platformModules[platform];
  return [...commonChecks, ...(load ? (await load()).checks : [])];
}

/** Run the checks that concern `apps`; a check that throws is reported as a warning. */
export async function runHostChecks({
  apps = allApps,
  platform = process.platform,
  environment = process.env,
  run = runCommand,
  exists = fs.existsSync,
  execute,
  checks,
} = {}) {
  const context = { apps, platform, environment, run, exists, execute };
  const results = [];
  for (const check of checks ?? (await hostChecks(platform))) {
    if (!check.appliesTo.some((app) => apps.includes(app))) continue;
    let result;
    try {
      result = await check.run(context);
    } catch (error) {
      result = { status: 'warn', detail: `检查出错：${error.message}` };
    }
    results.push({ id: check.id, label: check.label, ...result });
  }
  return results;
}

const marks = { ok: '✓', warn: '!', fail: '✗' };

export function formatResults(results, { verbose = false } = {}) {
  const lines = [];
  for (const result of results) {
    if (!verbose && result.status === 'ok') continue;
    lines.push(`[dev-host] ${marks[result.status]} ${result.label}`);
    if (result.detail) lines.push(`    ${result.detail}`);
    if (result.fix) lines.push(...result.fix.split('\n').map((line) => `    ${line}`));
  }
  return lines.join('\n');
}

/** Gate a dev script: print problems, and return false when a check failed. */
export async function preflightDevScript(script, options = {}) {
  const apps = appsByScript[script];
  if (!apps) return true;
  const results = await runHostChecks({ ...options, apps });
  const report = formatResults(results);
  if (report) (options.write ?? ((text) => process.stderr.write(`${text}\n`)))(report);
  return !results.some((result) => result.status === 'fail');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const results = await runHostChecks();
  process.stdout.write(`${formatResults(results, { verbose: true })}\n`);
  process.exitCode = results.some((result) => result.status === 'fail') ? 1 : 0;
}
