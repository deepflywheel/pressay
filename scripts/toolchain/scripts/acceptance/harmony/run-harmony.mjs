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
import { createPolicy } from '../mobile/policy.mjs';
import { runCases, selectCases, writeResults } from '../report.mjs';
import { CASES, createContext, sleep } from '../mobile/cases.mjs';
import { createHarmonyHost } from './harmony-host.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const { values } = parseArgs({
  options: {
    'policy-db': { type: 'string' },
    only: { type: 'string' },
    device: { type: 'string' },
    hdc: { type: 'string', default: 'hdc' },
    skip: { type: 'string' },
    account: { type: 'string', default: 'dev@df.test' },
    'second-account': { type: 'string' },
    'candidate-package': { type: 'string' },
    'previous-package': { type: 'string' },
    'delete-second-account': { type: 'boolean', default: false },
    'candidate-version': { type: 'string' },
    'backend-port': { type: 'string', default: '10040' },
    'other-app': { type: 'string' },
    'allow-lock': { type: 'boolean', default: false },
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
const selected = selectCases(CASES, {
  only: values.only,
  skip: values.skip,
  platform: 'harmony',
});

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
  accounts: {
    primary: values.account,
    secondary: values['second-account'] ?? undefined,
    deleteSecondary: values['delete-second-account'],
  },
  packages: {
    candidate: values['candidate-package'] ?? null,
    previous: values['previous-package'] ?? null,
    candidateVersion: values['candidate-version'] ?? null,
  },
  backendPort: Number(values['backend-port']),
  backendPorts: [Number(values['backend-port'])],
  other: values['other-app'],
  allowLock: values['allow-lock'],
  workDir: path.join(root, 'artifacts/acceptance/harmony/work'),
});
if (values['policy-db']) host.policy = createPolicy({ container: values['policy-db'] });
else host.limits.policy = '没有给出开发后端数据库容器（--policy-db），改不了版本策略';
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
