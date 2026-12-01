#!/usr/bin/env node
/**
 * Diagnostic event reconciliation: The stable events registered on the code side must actually exist in the implementation.
 *
 * Devlog's stable events are the public subset. Event names in the implementation can be arbitrary strings,
 * It is promised that no errors will occur if the committed events are renamed or deleted, hence it should be determined by the machine.
 * User device does not fall under production diagnostics. There is no ProdLog directory available here.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const pressayRoot = path.resolve(path.dirname(scriptPath), '../../..');
const STABLE_EVENTS = new URL('./diagnostics-events.json', import.meta.url);
const EMITTER_ROOTS = [
  path.join(pressayRoot, 'apps', 'desktop', 'src'),
  path.join(pressayRoot, 'apps', 'server', 'src'),
];

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(?:ts|tsx|mts)$/u.test(entry.name) ? [full] : [];
  });
}

/**
 * Event names and parameters that have appeared in the implementation.
 *
 * There are more than one form of emission (`eventName:`, various emit methods, first parameters of wrapper functions), so they are collected in literal form.
 * Instead of matching by call point: What is needed here is a existential lower bound of "the promised event still exists".
 * "Receiving wide will only skip renaming, while receiving narrow will falsely report blocking development every time a new packaging function is added."
 */
function emittedEvents() {
  const events = new Set();
  for (const root of EMITTER_ROOTS) {
    for (const file of sourceFiles(root)) {
      const source = readFileSync(file, 'utf8');
      for (const [, name] of source.matchAll(/'([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)'/gu)) {
        events.add(name);
      }
    }
  }
  return events;
}

function matchesPattern(pattern, name) {
  if (!pattern.includes('*')) return pattern === name;
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.]/gu, '\\.'))
    .join('[a-z0-9_]+');
  return new RegExp(`^${source}$`, 'u').test(name);
}

const failures = [];

const registered = JSON.parse(readFileSync(STABLE_EVENTS, 'utf8'));
if (
  !Array.isArray(registered) ||
  registered.some(
    (event) => typeof event !== 'string' || !/^[a-z][a-z0-9_]*(?:\.[a-z0-9_*]+)+$/u.test(event),
  )
) {
  throw new Error('稳定事件登记必须是合法事件名数组');
}
const stableEvents = new Set(registered);
const emitted = emittedEvents();
for (const pattern of stableEvents) {
  if (![...emitted].some((name) => matchesPattern(pattern, name))) {
    failures.push(`稳定事件 ${pattern} 已在代码侧登记，但实现中没有任何发出点`);
  }
}

if (stableEvents.size === 0 || emitted.size === 0) {
  failures.push('诊断事件对账采集到空集合，判据不可信');
}

if (failures.length > 0) {
  process.stderr.write(`诊断事件对账失败：\n${failures.map((line) => `  - ${line}`).join('\n')}\n`);
  process.exit(1);
}

process.stdout.write(`诊断事件对账通过：稳定事件 ${String(stableEvents.size)} 条。\n`);
