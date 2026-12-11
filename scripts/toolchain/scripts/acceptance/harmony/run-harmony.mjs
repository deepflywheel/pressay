#!/usr/bin/env node
/**
 * Runs the scripted mobile acceptance cases against a debug build on a connected HarmonyOS device.
 *
 *   node scripts/toolchain/scripts/acceptance/harmony/run-harmony.mjs --device <hdc target> [--only D2,D7] [--list]
 *
 * Preconditions: the debuggable app (it contains the acceptance microphone file substitute) is
 * installed and signed in, the Pressay keyboard is the current input method in its voice mode, and
 * the development stack the app talks to is reachable from the device. The target application is
 * the system Notes app. The phone must stay unlocked. Exit code: 0 all criteria passed,
 * 3 none failed but some were not judged, 1 a failure.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runCases, writeResults } from '../report.mjs';
import { CASES, createContext, sleep } from '../mobile/cases.mjs';
import { createHarmonyHost } from './harmony-host.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    device: { type: 'string' },
    hdc: { type: 'string', default: 'hdc' },
    bundle: { type: 'string', default: 'com.deepflywheel.pressay' },
    voice: {
      type: 'string',
      default: process.platform === 'darwin' ? 'Tingting' : 'Microsoft Huihui Desktop',
    },
    out: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});
if (values.list) {
  for (const item of CASES) console.log(`${item.id}\t${item.title}`);
  process.exit(0);
}
if (!values.device) throw new Error('--device <hdc target> is required');
const selected = values.only
  ? values.only.split(',').map((id) => {
      const found = CASES.find((item) => item.id === id.trim());
      if (!found) throw new Error(`unknown case ${id}; use --list`);
      return found;
    })
  : CASES;

const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 15);
const out = path.resolve(
  values.out ?? path.join(root, 'artifacts/acceptance/harmony', `${head}-${stamp}`),
);
mkdirSync(out, { recursive: true });
const host = createHarmonyHost({
  hdc: values.hdc,
  device: values.device,
  bundle: values.bundle,
  voice: values.voice,
  workDir: path.join(root, 'artifacts/acceptance/harmony/work'),
});
if (!host.ready()) {
  console.error(`hdc does not list target ${values.device}.`);
  process.exit(2);
}

const results = await runCases({
  cases: selected,
  out,
  makeContext: (directory) => createContext(host, directory),
  afterCase: () => sleep(1500),
});
process.exit(
  writeResults({
    out,
    title: `鸿蒙验收脚本结果（${head}）`,
    notes: ['语料通路：文件替换麦克风样本（不外放）。「未判」的判据不计为通过。'],
    summary: {
      platform: 'harmony',
      device: values.device,
      head,
      microphone: 'file',
      startedAt: stamp,
    },
    results,
  }),
);
